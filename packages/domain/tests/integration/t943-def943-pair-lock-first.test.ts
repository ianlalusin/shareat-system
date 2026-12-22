import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * DEF-943 - every writer that posts 1250/2150 through `withInterStoreLegs` takes the store-pair lock BEFORE any draw / loan-row / agreement lock (lock order: pair, then the
 * rest - T-594, T-618), so a cross-store transfer or settlement that holds the pair and wants the same draw lock can never deadlock against it.
 *
 * One test per writer, each in a world where the writer really posts a cross-store pair: a plain taker holds the pair lock and nothing else (`pairFirst`); the writer must PARK on
 * it holding nothing; the taker commits; the writer finishes and its entry carries exactly one 1250/2150 pair and balances store by store.
 *
 *   Mutant: drop the lock from the writer           -> the writer never parks, the call throws
 *   Mutant: move the lock after the draw/loan lock  -> the writer parks already holding a row lock, the call throws
 *
 * DEF-1032 (second describe, below): the VOIDS of those writers reverse the same 1250/2150, so each takes the pair lock first too, and the two readers that name
 * their pairs from changeable rows (the approval's payments, a person's agreements) re-read after the lock and refuse to retry when the set grew.
 *
 * Writers here: recordPayment (AP), recordCollection (AR), payReimbursement, approveExpense, the verify-invoice cascade, disburseLoan, recordLoanPayment, recordStatutoryPayment,
 * recordSalaryAdvance, recordSalaryAdvanceRepayment (+ voidSalaryAdvance below). The payroll trio and the internal return live beside their own worlds (t597-payroll-draw, customer-returns).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { advisoryLocksRepo, closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import type { Actor } from '@shareat/auth';
import {
  approveExpense,
  createCustomer,
  createEmployment,
  createExpense,
  createLoan,
  createSupplier,
  disburseLoan,
  payReimbursement,
  recordCharge,
  recordCollection,
  recordExpenseForInvoice,
  recordInvoice,
  recordLoanPayment,
  recordPayment,
  recordSalaryAdvance,
  recordSalaryAdvanceRepayment,
  recordStatutoryPayment,
  reverseLoanEntry,
  seedCanonicalPositions,
  verifyInvoice,
  voidCollection,
  voidExpense,
  voidInvoice,
  voidPayment,
  voidSalaryAdvance,
  voidStatutoryPayment,
} from '@shareat/domain';
import { lockLendingPairs } from '../../src/payroll/deduction-agreements';
import { postEntry } from '../../src/ledger/post-entry';
import { pairFirst } from './_fixtures/pair-first';
import { mkWorld as mkStatutoryWorld } from './_fixtures/t193-s3-world';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const sql = postgres(url, { max: 10 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

interface Account { id: string }
async function foundation(storeId: string, instrument: string, custodian: string): Promise<Account> {
  const [row] = await sql<{ id: string }[]>`
    select id from money_accounts where store_id = ${storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`;
  if (!row) throw new Error(`fixture: no foundation ${custodian} ${instrument} account at store ${storeId}`);
  return { id: row.id };
}

/** Two stores (Lipa owes, Malvar's safe pays or receives), an admin on both, a manager on Lipa, funded cash and safes. */
async function fixture(hint: string) {
  const code = uid(`t943-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status)
            select ${orgId}::uuid, d::date, (d + interval '1 month' - interval '1 day')::date, 'open'
            from generate_series('2026-01-01'::date, '2027-01-01'::date, '1 month') d`;
  const [lipa] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('lipa')}, 'Lipa') returning id`;
  const [malvar] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('malvar')}, 'Malvar') returning id`;
  const lipaId = lipa!.id;
  const malvarId = malvar!.id;
  const mk = async (name: string, role: string, stores: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const managerId = await mk('Lipa Manager', 'manager', [lipaId]);
  const adminId = await mk('Admin', 'admin', [lipaId, malvarId]);
  const anaId = await mk('Ana Reyes', 'staff', [lipaId]);
  const lipaCash = await foundation(lipaId, 'cash', 'cashier');
  const lipaSafe = await foundation(lipaId, 'cash', 'office');
  const malvarSafe = await foundation(malvarId, 'cash', 'office');
  const [category] = await sql<{ id: string }[]>`select id from expense_categories where org_id = ${orgId} and category = 'Cost of Goods Sold — General'`;
  const gl = new Map([[lipaCash.id, '1110'], [lipaSafe.id, '1130'], [malvarSafe.id, '1130']]);
  for (const [storeId, acct] of [[lipaId, lipaCash], [lipaId, lipaSafe], [malvarId, malvarSafe]] as const) {
    await asOrg(orgId, (tx) =>
      postEntry(tx, {
        orgId, entryDate: '2026-01-01', sourceType: 'manual_journal', sourceId: uid('fund'), idempotencyKey: uid('fund'),
        memo: 'fixture funding', postedBy: adminId,
        lines: [{ accountCode: gl.get(acct.id)!, storeId, debit: '100000.00' }, { accountCode: '3900', storeId, credit: '100000.00' }],
      }),
    );
  }
  const manager = actor(orgId, managerId);
  const supplier = await asOrg(orgId, (tx) => createSupplier(tx, manager, { name: `${hint} Supplier`, creditTermsDays: 30 }));
  return { orgId, lipaId, malvarId, categoryId: category!.id, supplierId: supplier.id, manager, admin: actor(orgId, adminId), adminId, anaId, lipaCash, lipaSafe, malvarSafe };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** The entry holds exactly one 1250/2150 pair and every store's own lines net to zero: the cross-store posting really happened. */
async function expectOnePairBalanced(entryId: string, what: string) {
  const pair = await sql<{ code: string }[]>`
    select a.code from journal_lines jl join accounts a on a.id = jl.account_id where jl.entry_id = ${entryId} and a.code in ('1250', '2150')`;
  expect(pair.map((p) => p.code).sort(), `${what}: the entry should carry one 1250/2150 pair`).toEqual(['1250', '2150']);
  const unbalanced = await sql<{ store_id: string }[]>`
    select store_id from journal_lines where entry_id = ${entryId} group by store_id having sum(debit - credit) <> 0`;
  expect(unbalanced, `${what}: a store's own lines do not net to zero`).toEqual([]);
}

async function bill(f: Fixture, amount: string, by: Actor = f.admin): Promise<string> {
  const [file] = await sql<{ id: string }[]>`
    insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
    values (${f.orgId}, ${f.lipaId}, 'receipt_photo', ${`orgs/${f.orgId}/${uid('rf')}.jpg`}, 'image/jpeg', 10, ${uid('sum')}, ${f.adminId}) returning id`;
  const inv = await asOrg(f.orgId, (tx) =>
    recordInvoice(tx, by, { storeId: f.lipaId, supplierId: f.supplierId, invoiceDate: '2026-01-10', totalAmount: amount, receiptFileId: file!.id }),
  );
  return inv.id;
}
const verify = (f: Fixture, invoiceId: string) =>
  asOrg(f.orgId, (tx) => verifyInvoice(tx, f.manager, invoiceId, { supplier: true, invoice: true, items: true, price: true }));

/** Ana works at Lipa; the advance is paid out of Malvar's safe, so it posts a 1250/2150 pair. */
async function anaAtLipa(f: Fixture) {
  await asOrg(f.orgId, (tx) => seedCanonicalPositions(tx, f.orgId));
  await asOrg(f.orgId, (tx) => createEmployment(tx, f.admin, { storeId: f.lipaId, personId: f.anaId, employmentStatus: 'regular', startedOn: '2025-01-01' }));
}
const crossAdvance = (f: Fixture) =>
  (tx: Tx) => recordSalaryAdvance(tx, f.admin, { storeId: f.lipaId, personId: f.anaId, amount: '300.00', reason: 'Tuition for a child', moneyAccountId: f.malvarSafe.id, requestId: crypto.randomUUID() } as never);

describe('DEF-943 - the pair lock comes first in every inter-store writer', () => {
  it('payReimbursement (Lipa owes Ana, paid from Malvar\'s safe)', async () => {
    const f = await fixture('reimb');
    await asOrg(f.orgId, (tx) =>
      postEntry(tx, {
        orgId: f.orgId, entryDate: '2026-01-05', sourceType: 'manual_journal', sourceId: uid('owe'), idempotencyKey: uid('owe'), memo: 'fixture reimbursable', postedBy: f.adminId,
        lines: [
          { accountCode: '6200', storeId: f.lipaId, debit: '650.00' },
          { accountCode: '2130', storeId: f.lipaId, credit: '650.00', partyType: 'employee', partyId: f.anaId },
        ],
      }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      payReimbursement(tx, f.admin, { storeId: f.lipaId, employeeId: f.anaId, amount: '650.00', fromMoneyAccountId: f.malvarSafe.id, on: '2026-01-16', payoutId: crypto.randomUUID() }), { sql });
    await expectOnePairBalanced(r.entryId, 'payReimbursement');
  });

  it('recordPayment (AP: a Lipa bill paid from Malvar\'s safe)', async () => {
    const f = await fixture('ap');
    const invoiceId = await bill(f, '1000.00');
    await verify(f, invoiceId);
    const exp = await asOrg(f.orgId, (tx) =>
      recordExpenseForInvoice(tx, f.manager, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, categoryId: f.categoryId,
        particulars: 'Stock purchase', payments: [{ method: 'credit', amount: '1000.00' }],
      }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      recordPayment(tx, f.admin, {
        requestId: crypto.randomUUID(), storeId: f.lipaId, supplierId: f.supplierId, businessDate: '2026-01-15', amount: '1000.00', moneyAccountId: f.malvarSafe.id,
        allocations: [{ expenseId: exp.expenseId, amountApplied: '1000.00' }],
      }), { sql });
    await expectOnePairBalanced(r.entryId, 'recordPayment');
  });

  it('approveExpense (a Lipa expense, 400.00 of it paid from Malvar\'s safe)', async () => {
    const f = await fixture('approve');
    const invoiceId = await bill(f, '1000.00');
    await verify(f, invoiceId);
    const created = await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: 'Split-funded purchase',
        payments: [
          { method: 'cash', amount: '600.00', moneyAccountId: f.lipaCash.id },
          { method: 'cash', amount: '400.00', moneyAccountId: f.malvarSafe.id },
        ] as never,
      }),
    );
    // DEF-1032: the invoice row is locked before the pairs (one order everywhere), so this writer is judged on the next lock: Malvar's safe is not drawn yet when it parks on the pair.
    const notDrawnYet = async () => {
      await sql.begin(async (tx) => {
        await tx`select id from money_accounts where id = ${f.malvarSafe.id} for no key update nowait`;
      });
    };
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => approveExpense(tx, f.admin, created.id), { sql, probe: notDrawnYet });
    await expectOnePairBalanced(r.journalEntryId, 'approveExpense');
  });

  it('verifyInvoice (the cascade approves two drafts over two store pairs; BOTH pairs are locked before the first draft draws)', async () => {
    const f = await fixture('cascade');
    // a third store: draft 2 is paid from ITS safe, so the cascade needs two pairs, (Lipa, Malvar) and (Lipa, Rosario)
    const [rosario] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${uid('rosario')}, 'Rosario') returning id`;
    await sql`insert into person_store_scope (person_id, store_id) values (${f.adminId}, ${rosario!.id})`;
    const rosarioSafe = await foundation(rosario!.id, 'cash', 'office');
    await asOrg(f.orgId, (tx) =>
      postEntry(tx, {
        orgId: f.orgId, entryDate: '2026-01-01', sourceType: 'manual_journal', sourceId: uid('fund'), idempotencyKey: uid('fund'), memo: 'fixture funding', postedBy: f.adminId,
        lines: [{ accountCode: '1130', storeId: rosario!.id, debit: '100000.00' }, { accountCode: '3900', storeId: rosario!.id, credit: '100000.00' }],
      }),
    );
    const invoiceId = await bill(f, '1000.00', f.manager); // logged by the manager, verified by the admin (who holds transfer_funds at the other stores)
    for (const [account, amount] of [[f.malvarSafe, '600.00'], [rosarioSafe, '400.00']] as const) {
      // DRAFTS: the invoice is still pending, so the expenses wait for verification
      await asOrg(f.orgId, (tx) =>
        createExpense(tx, f.admin, {
          requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: `Cascade purchase ${amount}`,
          payments: [{ method: 'cash', amount, moneyAccountId: account.id }] as never,
        }),
      );
    }
    // The taker holds draft 2's pair. The writer must park without holding draft 1's draw lock (Malvar's safe): it takes every pair up front, so it never posted draft 1 first.
    const notDrawnYet = async () => {
      await sql.begin(async (tx) => {
        await tx`select id from money_accounts where id = ${f.malvarSafe.id} for no key update nowait`;
      });
    };
    await pairFirst(asOrg, f.orgId, [f.lipaId, rosario!.id], (tx) => verifyInvoice(tx, f.admin, invoiceId, { supplier: true, invoice: true, items: true, price: true }), { sql, probe: notDrawnYet });
    const posted = await sql<{ entry: string }[]>`select journal_entry_id as entry from expenses where supplier_invoice_id = ${invoiceId} and status = 'posted'`;
    expect(posted, 'the cascade did not post both drafts').toHaveLength(2);
    for (const p of posted) await expectOnePairBalanced(p.entry, 'verifyInvoice cascade');
  });

  it('recordCollection (a Lipa charge collected into Malvar\'s safe)', async () => {
    const f = await fixture('ar');
    const customer = await asOrg(f.orgId, (tx) => createCustomer(tx, f.admin, { name: `Resto ${uid('c')}` }));
    const ch = await asOrg(f.orgId, (tx) =>
      recordCharge(tx, f.manager, { storeId: f.lipaId, customerId: customer.id, chargeDate: '2026-01-10', dueDate: null, totalAmount: '2000.00', revenueAccountCode: '4150' }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      recordCollection(tx, f.admin, {
        storeId: f.lipaId, customerId: customer.id, collectionDate: '2026-01-16', amount: '2000.00', moneyAccountId: f.malvarSafe.id,
        allocations: [{ chargeId: ch.chargeId, amountApplied: '2000.00' }],
      }), { sql });
    await expectOnePairBalanced(r.entryId, 'recordCollection');
  });

  it('disburseLoan (a Lipa loan drawn into Malvar\'s safe) and recordLoanPayment (repaid from Malvar\'s safe)', async () => {
    const f = await fixture('loan');
    const loan = await asOrg(f.orgId, (tx) =>
      createLoan(tx, f.admin, {
        storeId: f.lipaId, lenderName: 'Grab', name: `Grab advance ${uid('l')}`, principalAmount: '200000.00', interestRate: '2', ratePeriod: 'month',
        interestMethod: 'straight', paymentFrequency: 'daily', termPeriods: 90, startDate: '2026-01-11',
      }),
    );
    const drawn = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      disburseLoan(tx, f.admin, { requestId: crypto.randomUUID(), loanId: loan.id, amount: '50000.00', intoMoneyAccountId: f.malvarSafe.id, on: '2026-01-11' }), { sql });
    await expectOnePairBalanced(drawn.entryId, 'disburseLoan');
    const paid = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      recordLoanPayment(tx, f.admin, { requestId: crypto.randomUUID(), loanId: loan.id, amount: '4800.00', fromMoneyAccountId: f.malvarSafe.id, on: '2026-01-12' }), { sql });
    await expectOnePairBalanced(paid.entryId, 'recordLoanPayment');
  });

  it('recordSalaryAdvance (Ana works at Lipa, the advance is paid from Malvar\'s safe)', async () => {
    const f = await fixture('adv-rec');
    await anaAtLipa(f);
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], crossAdvance(f), { sql });
    await expectOnePairBalanced(r.entryId, 'recordSalaryAdvance');
  });

  it('recordSalaryAdvanceRepayment (Ana owes Lipa an advance and repays in cash at Malvar)', async () => {
    const f = await fixture('advance');
    const [x] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Fifo Four') returning id`;
    const personId = x!.id;
    await asOrg(f.orgId, (tx) => seedCanonicalPositions(tx, f.orgId));
    for (const [storeId, since] of [[f.lipaId, '2025-01-01'], [f.malvarId, '2026-01-01']] as const) {
      await asOrg(f.orgId, (tx) => createEmployment(tx, f.admin, { storeId, personId, employmentStatus: 'regular', startedOn: since }));
    }
    await asOrg(f.orgId, (tx) =>
      recordSalaryAdvance(tx, f.admin, { storeId: f.lipaId, personId, amount: '300.00', reason: 'Tuition for a child', moneyAccountId: f.lipaCash.id, requestId: crypto.randomUUID() } as never),
    );
    // The person lock comes first (the order postPayRun uses), so this writer is judged on the agreement rows: not locked yet when it parks on the pair.
    const agreementsNotLocked = async () => {
      await sql.begin(async (tx) => {
        await tx`select id from staff_deduction_agreements where person_id = ${personId} for update nowait`;
      });
    };
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) =>
      recordSalaryAdvanceRepayment(tx, f.admin, { storeId: f.malvarId, personId, amount: '200.00', moneyAccountId: f.malvarSafe.id, requestId: crypto.randomUUID() }), { sql, probe: agreementsNotLocked });
    expect(r.replayed).toBe(false);
    await expectOnePairBalanced(r.entryId, 'recordSalaryAdvanceRepayment');
  });

  it('recordStatutoryPayment (Malvar\'s SSS month paid from Lipa\'s office safe)', async () => {
    const w = await mkStatutoryWorld(sql, 'p943');
    const r = await pairFirst(asOrg, w.orgId, [w.lipa, w.malvar], (tx) =>
      recordStatutoryPayment(tx, w.admin, {
        paymentId: crypto.randomUUID(), agency: 'sss', month: '2026-10-01', paidOn: '2026-11-10', moneyAccountId: w.lipaOffice, referenceNo: uid('PRN'),
        lines: [{ storeId: w.malvar, amount: '3180.00' }],
      } as never), { sql });
    await expectOnePairBalanced(r.entryId, 'recordStatutoryPayment');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// DEF-1032 - the voids. Each test posts the cross-store original with the pair lock FREE, then voids it beside a plain taker holding the pair.
//   Mutant: drop `lockPairsOfEntries` / the pair lock from a void           -> the void never parks, the call throws
//   Mutant: take it after the supplier-credit / customer / loan-row lock    -> the void parks already holding a lock, the call throws
describe('DEF-1032 - the voids of the inter-store writers take the pair lock first', () => {
  const REASON = 'DEF-1032 race test';

  it('voidPayment (a Lipa bill paid from Malvar\'s safe)', async () => {
    const f = await fixture('v-ap');
    const invoiceId = await bill(f, '1000.00');
    await verify(f, invoiceId);
    const exp = await asOrg(f.orgId, (tx) =>
      recordExpenseForInvoice(tx, f.manager, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, categoryId: f.categoryId,
        particulars: 'Stock purchase', payments: [{ method: 'credit', amount: '1000.00' }],
      }),
    );
    const paid = await asOrg(f.orgId, (tx) =>
      recordPayment(tx, f.admin, {
        requestId: crypto.randomUUID(), storeId: f.lipaId, supplierId: f.supplierId, businessDate: '2026-01-15', amount: '1000.00', moneyAccountId: f.malvarSafe.id,
        allocations: [{ expenseId: exp.expenseId, amountApplied: '1000.00' }],
      }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => voidPayment(tx, f.admin, { paymentId: paid.paymentId, reason: REASON }), { sql });
    await expectOnePairBalanced(r.entryId, 'voidPayment');
  });

  it('voidCollection (a Lipa charge collected into Malvar\'s safe)', async () => {
    const f = await fixture('v-ar');
    const customer = await asOrg(f.orgId, (tx) => createCustomer(tx, f.admin, { name: `Resto ${uid('c')}` }));
    const ch = await asOrg(f.orgId, (tx) =>
      recordCharge(tx, f.manager, { storeId: f.lipaId, customerId: customer.id, chargeDate: '2026-01-10', dueDate: null, totalAmount: '2000.00', revenueAccountCode: '4150' }),
    );
    const got = await asOrg(f.orgId, (tx) =>
      recordCollection(tx, f.admin, {
        storeId: f.lipaId, customerId: customer.id, collectionDate: '2026-01-16', amount: '2000.00', moneyAccountId: f.malvarSafe.id,
        allocations: [{ chargeId: ch.chargeId, amountApplied: '2000.00' }],
      }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => voidCollection(tx, f.admin, { collectionId: got.collectionId, reason: REASON }), { sql });
    await expectOnePairBalanced(r.entryId, 'voidCollection');
  });

  it('reverseLoanEntry (a Lipa loan drawn into Malvar\'s safe)', async () => {
    const f = await fixture('v-loan');
    const loan = await asOrg(f.orgId, (tx) =>
      createLoan(tx, f.admin, {
        storeId: f.lipaId, lenderName: 'Grab', name: `Grab advance ${uid('l')}`, principalAmount: '200000.00', interestRate: '2', ratePeriod: 'month',
        interestMethod: 'straight', paymentFrequency: 'daily', termPeriods: 90, startDate: '2026-01-11',
      }),
    );
    const drawn = await asOrg(f.orgId, (tx) =>
      disburseLoan(tx, f.admin, { requestId: crypto.randomUUID(), loanId: loan.id, amount: '50000.00', intoMoneyAccountId: f.malvarSafe.id, on: '2026-01-11' }),
    );
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => reverseLoanEntry(tx, f.admin, { loanId: loan.id, entryId: drawn.entryId, reason: REASON }), { sql });
    await expectOnePairBalanced(r.reversalEntryId, 'reverseLoanEntry');
  });

  /** A Lipa expense with 400.00 of it paid from Malvar's safe, posted (a pending invoice's draft, posted by the verify cascade). */
  async function postedSplitExpense(f: Fixture, hint: string, invoiceTotal = '1000.00'): Promise<{ invoiceId: string; expenseId: string }> {
    const invoiceId = await bill(f, invoiceTotal);
    const created = await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: `Split-funded ${hint}`,
        payments: [
          { method: 'cash', amount: '600.00', moneyAccountId: f.lipaCash.id },
          { method: 'cash', amount: '400.00', moneyAccountId: f.malvarSafe.id },
        ] as never,
      }),
    );
    await asOrg(f.orgId, (tx) => verifyInvoice(tx, f.admin, invoiceId, { supplier: true, invoice: true, items: true, price: true }));
    return { invoiceId, expenseId: created.id };
  }

  it('voidSalaryAdvance (a Lipa advance paid from Malvar\'s safe)', async () => {
    const f = await fixture('v-adv');
    await anaAtLipa(f);
    const paid = await asOrg(f.orgId, crossAdvance(f));
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => voidSalaryAdvance(tx, f.admin, { advanceId: paid.advanceId, reason: REASON }), { sql });
    await expectOnePairBalanced(r.reversalEntryId, 'voidSalaryAdvance');
  });

  it('voidExpense (a Lipa expense, 400.00 of it paid from Malvar\'s safe)', async () => {
    const f = await fixture('v-exp');
    const { expenseId } = await postedSplitExpense(f, 'void');
    const r = await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => voidExpense(tx, f.admin, expenseId, REASON), { sql });
    await expectOnePairBalanced(r.reversalEntryId, 'voidExpense');
  });

  it('voidInvoice (the cascade voids a posted cross-store expense; the pair is locked before its expense row lock)', async () => {
    const f = await fixture('v-inv');
    const { invoiceId, expenseId } = await postedSplitExpense(f, 'invoice void');
    // The invoice row is locked first (the order `verifyInvoice` took it in), so the probe judges the next lock: the expense row is not held yet.
    const expenseNotLocked = async () => {
      await sql.begin(async (tx) => {
        await tx`select id from expenses where id = ${expenseId} for update nowait`;
      });
    };
    await pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => voidInvoice(tx, f.admin, { invoiceId, reason: REASON }), { sql, probe: expenseNotLocked });
    const [row] = await sql<{ status: string; entry: string }[]>`select status, journal_entry_id as entry from expenses where id = ${expenseId}`;
    expect(row!.status).toBe('voided');
    const reversal = await sql<{ id: string }[]>`select id from journal_entries where reversal_of_entry_id = ${row!.entry}`;
    expect(reversal).toHaveLength(1);
    await expectOnePairBalanced(reversal[0]!.id, 'voidInvoice cascade');
  });

  /** Wait until backend `pid` is waiting on a lock of one of `kinds` (pg_stat_activity wait_event), or fail. */
  async function waitFor(pid: Promise<number>, kinds: string[], what: string): Promise<string> {
    const backend = await pid;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const [row] = await sql<{ wait_event: string | null }[]>`select wait_event from pg_stat_activity where pid = ${backend} and wait_event_type = 'Lock'`;
      if (row?.wait_event && kinds.includes(row.wait_event)) return row.wait_event;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`${what}: never waited on ${kinds.join(' / ')}`);
  }
  /** Run `fn` in its own org transaction and resolve its backend pid as soon as it starts. */
  function started<T>(orgId: string, fn: (tx: Tx) => Promise<T>): { pid: Promise<number>; done: Promise<T> } {
    const pid = Promise.withResolvers<number>();
    const done = asOrg(orgId, async (tx) => {
      const rows = (await tx.execute(dsql`select pg_backend_pid() as pid`)) as unknown as { pid: number }[];
      pid.resolve(Number(rows[0]?.pid));
      return fn(tx);
    });
    done.catch(() => pid.resolve(0));
    return { pid: pid.promise, done };
  }
  /** A plain taker holding the pair; `release()` lets it go. */
  function holdPair(orgId: string, a: string, b: string) {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const done = asOrg(orgId, async (tx) => {
      await advisoryLocksRepo.lockInterStorePair(tx, a, b);
      held.resolve();
      await release.promise;
    });
    done.catch(() => held.resolve());
    return { held: held.promise, release: () => release.resolve(), done };
  }
  /** A verified invoice carrying one POSTED cross-store expense and one cross-store DRAFT (400.00 from Malvar's safe each). */
  async function invoiceWithDraft(f: Fixture, hint: string) {
    const { invoiceId } = await postedSplitExpense(f, hint, '1400.00');
    const draft = await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: `Draft ${hint}`,
        payments: [{ method: 'cash', amount: '400.00', moneyAccountId: f.malvarSafe.id }] as never,
      }),
    );
    return { invoiceId, draftId: draft.id };
  }

  it('approveExpense parks on the invoice lock a voidInvoice holds, with NO pair lock taken (invoice, then pairs: one order)', async () => {
    const f = await fixture('v-order-a');
    const { invoiceId, draftId } = await invoiceWithDraft(f, 'order a');
    const taker = holdPair(f.orgId, f.lipaId, f.malvarId);
    await taker.held;
    // The void takes the invoice row, then parks on the pair the taker holds.
    const voiding = started(f.orgId, (tx) => voidInvoice(tx, f.admin, { invoiceId, reason: REASON }));
    expect(await waitFor(voiding.pid, ['advisory'], 'voidInvoice')).toBe('advisory');
    const approving = started(f.orgId, (tx) => approveExpense(tx, f.admin, draftId));
    // The approval must queue on the INVOICE ROW (not on the pair) and hold no advisory lock: it took the invoice first and nothing else.
    const approver = await approving.pid;
    const wait = await waitFor(approving.pid, ['transactionid', 'tuple'], 'approveExpense');
    expect(['transactionid', 'tuple']).toContain(wait);
    const advisory = await sql<{ locktype: string }[]>`select locktype from pg_locks where pid = ${approver} and granted and locktype = 'advisory'`;
    expect(advisory, 'the approval held a pair lock while waiting for the invoice').toEqual([]);
    taker.release();
    const settled = await Promise.allSettled([taker.done, voiding.done, approving.done]);
    expect(settled.map((x) => (x.status === 'rejected' ? pgMessageOf(x.reason) : 'ok'))).not.toContain('deadlock detected');
    // The void ran first and took the invoice; the approval then finds its draft voided with the invoice (a refusal), or approved before: either way no deadlock and one decided order.
    expect(settled[1]!.status, 'voidInvoice').toBe('fulfilled');
  });

  it('approveExpense and voidInvoice racing on one invoice never deadlock (approval waits on the pair, void on the invoice)', async () => {
    const f = await fixture('v-order-b');
    const { invoiceId, draftId } = await invoiceWithDraft(f, 'order b');
    const taker = holdPair(f.orgId, f.lipaId, f.malvarId);
    await taker.held;
    // The approval goes first: invoice row, then it waits on the pair the taker holds.
    const approving = started(f.orgId, (tx) => approveExpense(tx, f.admin, draftId));
    expect(await waitFor(approving.pid, ['advisory'], 'approveExpense')).toBe('advisory');
    // The void starts now: it must queue on the invoice row the approval holds, not take the pair ahead of it.
    const voiding = started(f.orgId, (tx) => voidInvoice(tx, f.admin, { invoiceId, reason: REASON }));
    await waitFor(voiding.pid, ['transactionid', 'tuple', 'advisory'], 'voidInvoice');
    taker.release();
    const settled = await Promise.allSettled([taker.done, approving.done, voiding.done]);
    expect(settled.map((x) => (x.status === 'rejected' ? pgMessageOf(x.reason) : 'ok')), 'no deadlock, no refusal').toEqual(['ok', 'ok', 'ok']);
    const rows = await sql<{ status: string }[]>`select status from expenses where supplier_invoice_id = ${invoiceId}`;
    expect(rows.map((r) => r.status), 'the approval landed first, then the void reversed both').toEqual(['voided', 'voided']);
  });

  it('voidStatutoryPayment (Malvar\'s SSS month paid from Lipa\'s office safe)', async () => {
    const w = await mkStatutoryWorld(sql, 'v1032');
    const paymentId = crypto.randomUUID();
    await asOrg(w.orgId, (tx) =>
      recordStatutoryPayment(tx, w.admin, {
        paymentId, agency: 'sss', month: '2026-10-01', paidOn: '2026-11-10', moneyAccountId: w.lipaOffice, referenceNo: uid('PRN'),
        lines: [{ storeId: w.malvar, amount: '3180.00' }],
      } as never),
    );
    const r = await pairFirst(asOrg, w.orgId, [w.lipa, w.malvar], (tx) => voidStatutoryPayment(tx, w.admin, { paymentId, reason: REASON }), { sql });
    await expectOnePairBalanced(r.reversalEntryId, 'voidStatutoryPayment');
  });
});

// DEF-1032 (AUDIT LOW) - the two readers that NAME their pairs from changeable rows read again after the lock. Option taken: REFUSE with a retry sentence (not "take the extra
// locks"): the pair locks already held may sit above the new pair's key, and taking it out of order can deadlock; nothing else is held yet, so the refusal costs nothing.
describe('DEF-1032 - a pair that appears while the pair lock waits is refused, not left unlocked', () => {
  const RETRY = { userMessage: expect.stringMatching(/Something changed while this was being saved\. Please try again\./) };

  it('approveExpense (a draft\'s payment moves to a third store\'s safe while the lock waits)', async () => {
    const f = await fixture('stable-approve');
    const [rosario] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${uid('rosario')}, 'Rosario') returning id`;
    await sql`insert into person_store_scope (person_id, store_id) values (${f.adminId}, ${rosario!.id})`;
    const rosarioSafe = await foundation(rosario!.id, 'cash', 'office');
    const invoiceId = await bill(f, '1000.00');
    await verify(f, invoiceId);
    const created = await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, {
        requireItemised: false, storeId: f.lipaId, supplierId: f.supplierId, supplierInvoiceId: invoiceId, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: 'Stable approve',
        payments: [{ method: 'cash', amount: '400.00', moneyAccountId: f.malvarSafe.id }] as never,
      }),
    );
    const moveToRosario = async () => {
      await sql`update expense_payments set money_account_id = ${rosarioSafe.id} where expense_id = ${created.id}`;
    };
    await expect(
      pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => approveExpense(tx, f.admin, created.id), { sql, probe: moveToRosario }),
    ).rejects.toMatchObject(RETRY);
    const [row] = await sql<{ status: string }[]>`select status from expenses where id = ${created.id}`;
    expect(row!.status, 'the refused approval must leave the draft a draft').toBe('draft');
  });

  it('lockLendingPairs (a charge lent by a third store is signed for while the lock waits)', async () => {
    const f = await fixture('stable-lending');
    const [rosario] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${uid('rosario')}, 'Rosario') returning id`;
    await sql`insert into person_store_scope (person_id, store_id) values (${f.adminId}, ${rosario!.id})`;
    const [x] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Fifo Five') returning id`;
    const personId = x!.id;
    await asOrg(f.orgId, (tx) => seedCanonicalPositions(tx, f.orgId));
    for (const [storeId, since] of [[f.lipaId, '2025-01-01'], [f.malvarId, '2026-01-01'], [rosario!.id, '2026-01-01']] as const) {
      await asOrg(f.orgId, (tx) => createEmployment(tx, f.admin, { storeId, personId, employmentStatus: 'regular', startedOn: since }));
    }
    await asOrg(f.orgId, (tx) =>
      recordSalaryAdvance(tx, f.admin, { storeId: f.lipaId, personId, amount: '300.00', reason: 'Tuition for a child', moneyAccountId: f.lipaCash.id, requestId: crypto.randomUUID() } as never),
    );
    const lentByRosario = async () => {
      await sql`update staff_deduction_agreements set store_id = ${rosario!.id} where person_id = ${personId}`;
    };
    // Malvar collects; the one agreement is Lipa's at the first read, Rosario's at the second.
    await expect(
      pairFirst(asOrg, f.orgId, [f.lipaId, f.malvarId], (tx) => lockLendingPairs(tx, f.orgId, f.malvarId, [personId], '2099-12-31'), { sql, probe: lentByRosario }),
    ).rejects.toMatchObject(RETRY);
  });
});
