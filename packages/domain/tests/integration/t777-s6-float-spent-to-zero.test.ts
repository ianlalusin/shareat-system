/**
 * T-777 S6 slice 1 (DEF-1100) - a float spent to the last centavo is no longer "out with the holder", though its status stays `released`.
 * docs/tasks/777-wo-27-replay-cash-requests.md. Real Postgres; every name and figure is made up.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { cashRequestsRepo, closeDb, findingsRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import type { Actor } from '@shareat/auth';
import {
  approveExpense,
  createExpense,
  createCashRequest,
  decideCashRequest,
  releaseCashRequest,
  settleCashRequest,
  createSupplier,
  voidExpense,
} from '@shareat/domain';
import { grantEverydayPositionAccess } from './_fixtures/staff-everyday-access';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 10 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

async function asPerson<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
const actorOf = (orgId: string, personId: string): Actor => ({ orgId, personId });

async function fundAccount(orgId: string, storeId: string, code: string, amount: string): Promise<void> {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, '2026-01-02', ${period!.id}, 'opening_balance', ${uid('open')}, 'draft') returning id`;
    const [target] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
    const [equity] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '3900'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit)
             values (${e!.id}, 1, ${target!.id}, ${storeId}, ${amount}, '0')`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit)
             values (${e!.id}, 2, ${equity!.id}, ${storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

interface Fixture {
  orgId: string;
  storeId: string;
  otherStoreId: string;
  staffId: string;
  managerId: string;
  staffFloatId: string;
  officeSafeId: string;
  otherOfficeSafeId: string;
  drawerId: string;
  categoryId: string;
  supplierId: string;
  supplier2Id: string;
  fileId: string;
  holder: string;
  manager: Actor;
}

async function setup(hint: string): Promise<Fixture> {
  const code = uid(`t777s6a-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const mkStore = async (name: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(name)}, ${`${name} ${hint}`}) returning id`)[0]!.id;
  const storeId = await mkStore('A');
  const otherStoreId = await mkStore('B');

  const person = async (name: string, role: 'staff' | 'manager') => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${otherStoreId})`;
    return p!.id;
  };
  const staffId = await person(`${hint} Ana`, 'staff');
  const managerId = await person(`${hint} Manager`, 'manager');
  const grant = async (sid: string) => {
    const [employment] = await sql<{ id: string }[]>`
      insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
      values (${orgId}, ${sid}, ${staffId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, 'regular', '2025-01-01') returning id`;
    await grantEverydayPositionAccess(sql, { orgId, storeId: sid, employmentId: employment!.id, personId: staffId, setBy: managerId });
  };
  await grant(storeId);
  await grant(otherStoreId);

  const account = async (sid: string, custodian: 'staff' | 'office' | 'cashier') => {
    const [row] = await sql<{ id: string }[]>`
      select id from money_accounts where org_id = ${orgId} and store_id = ${sid} and custodian = ${custodian} and instrument = 'cash' order by created_at limit 1`;
    return row!.id;
  };
  await fundAccount(orgId, storeId, '1130', '500000.00');
  await fundAccount(orgId, otherStoreId, '1130', '500000.00');

  const [category] = await sql<{ id: string }[]>`select id from expense_categories where org_id = ${orgId} and category = 'Cost of Goods Sold — General'`;
  const manager = actorOf(orgId, managerId);
  const supplier = await asPerson(orgId, (tx) => createSupplier(tx, manager, { name: `${hint} Supplier`, creditTermsDays: 30 }));
  const supplier2 = await asPerson(orgId, (tx) => createSupplier(tx, manager, { name: `${hint} Supplier Two`, creditTermsDays: 30 }));
  const [file] = await sql<{ id: string }[]>`
    insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
    values (${orgId}, ${storeId}, 'receipt_photo', ${`orgs/${orgId}/${hint}.jpg`}, 'image/jpeg', 1024, ${`sum-${code}`}, ${staffId}) returning id`;
  return {
    orgId, storeId, otherStoreId, staffId, managerId,
    staffFloatId: await account(storeId, 'staff'),
    officeSafeId: await account(storeId, 'office'),
    otherOfficeSafeId: await account(otherStoreId, 'office'),
    drawerId: await account(storeId, 'cashier'),
    categoryId: category!.id, supplierId: supplier.id, supplier2Id: supplier2.id, fileId: file!.id,
    holder: `${hint} Ana`, manager,
  };
}

/** Request -> approve -> release (from a safe) through the real domain functions. */
async function releasedFloat(f: Fixture, amount: string, storeId = f.storeId, fromSafe = f.officeSafeId, holderId = f.staffId): Promise<string> {
  const { id } = await asPerson(f.orgId, (tx) =>
    createCashRequest(tx, f.manager, { storeId, requestedFor: holderId, purpose: 'Market run', amount, on: '2026-01-05' }),
  );
  await asPerson(f.orgId, (tx) => decideCashRequest(tx, f.manager, { requestId: id, decision: 'approve', amount, on: '2026-01-05' }));
  await asPerson(f.orgId, (tx) => releaseCashRequest(tx, f.manager, { requestId: id, amount, fromMoneyAccountId: fromSafe, on: '2026-01-05' }));
  return id;
}

const settleBack = (f: Fixture, requestId: string, returnedAmount: string, toMoneyAccountId: string, on = '2026-01-08') =>
  asPerson(f.orgId, (tx) => settleCashRequest(tx, f.manager, { settleId: crypto.randomUUID(), requestId, returnedAmount, toMoneyAccountId, on }));
const outstandingOf = async (f: Fixture, id: string) =>
  (await asPerson(f.orgId, (tx) => cashRequestsRepo.floatPositionOf(tx, f.orgId, id))).outstanding;
const requestStatus = async (id: string) => (await sql<{ status: string }[]>`select status from cash_requests where id = ${id}`)[0]!.status;

// ---- expense drawing a float (T-414) ----
async function rawInvoice(f: Fixture): Promise<string> {
  const [inv] = await sql<{ id: string }[]>`
    insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, receipt_file_id, verified_by, verified_at, created_by,
      attested_supplier, attested_invoice, attested_items, attested_price)
    values (${f.orgId}, ${f.storeId}, ${f.supplierId}, '2026-01-05', '99999999.00', 'verified', ${f.fileId}, ${f.managerId}, now(), ${f.staffId}, true, true, true, true)
    returning id`;
  return inv!.id;
}
/** A DRAFT expense of `amount` drawing the named float through the store's staff cash account. */
async function floatExpenseDraft(f: Fixture, amount: string, cashRequestId: string): Promise<string> {
  const invoiceId = await rawInvoice(f);
  const { id } = await asPerson(f.orgId, (tx) =>
    createExpense(tx, actorOf(f.orgId, f.staffId), { requireItemised: false /* legacy fixture: lineless invoice */,
      storeId: f.storeId,
      businessDate: '2026-01-05',
      categoryId: f.categoryId,
      supplierId: f.supplierId,
      supplierInvoiceId: invoiceId,
      particulars: `T-777 draw ${uid('p')}`,
      payments: [{ method: 'cash' as const, amount, cashRequestId, moneyAccountId: f.staffFloatId }],
    }),
  );
  return id;
}

async function spend(f: Fixture, requestId: string, amount: string): Promise<string> {
  const id = await floatExpenseDraft(f, amount, requestId);
  await asPerson(f.orgId, (tx) => approveExpense(tx, f.manager, id));
  return id;
}
const reads = (f: Fixture, id: string) =>
  asPerson(f.orgId, async (tx) => ({
    open: (await cashRequestsRepo.openFloats(tx, f.orgId)).some((r) => r.id === id),
    listed: (await cashRequestsRepo.listOpenRequests(tx, f.orgId)).some((r) => r.id === id),
    mine: (await cashRequestsRepo.openOfCreator(tx, f.orgId, f.managerId)).some((r) => r.id === id),
    finding: (await findingsRepo.cashRequestFloatAgeing(tx, f.orgId)).some((x) => x.key.endsWith(id)),
  }));
const EVERYWHERE = { open: true, listed: true, mine: true, finding: true };
const NOWHERE = { open: false, listed: false, mine: false, finding: false };

describe('DEF-1100: a float spent to zero', () => {
  it('leaves every "money is out" read, keeps its status, and the person can be given a new one', async () => {
    const f = await setup('spent');
    const first = await releasedFloat(f, '500.00');
    expect(await reads(f, first)).toEqual(EVERYWHERE);
    await spend(f, first, '500.00');
    expect(await outstandingOf(f, first)).toBe('0.00');
    expect(await requestStatus(first)).toBe('released');
    expect(await reads(f, first)).toEqual(NOWHERE);
    await expect(releasedFloat(f, '200.00')).resolves.toBeTruthy();
  });

  it('is open again by itself when the expense is voided, and a new release is then refused', async () => {
    const f = await setup('voided');
    const first = await releasedFloat(f, '500.00');
    const expenseId = await spend(f, first, '500.00');
    await asPerson(f.orgId, (tx) => voidExpense(tx, f.manager, expenseId, 'Entered on the wrong float'));
    expect(await outstandingOf(f, first)).toBe('500.00');
    expect(await reads(f, first)).toEqual(EVERYWHERE);
    await expect(releasedFloat(f, '200.00')).rejects.toThrow(/already holds an unliquidated float/);
  });

  it('a float with one centavo left still counts', async () => {
    const f = await setup('centavo');
    const first = await releasedFloat(f, '500.00');
    await spend(f, first, '499.99');
    expect(await reads(f, first)).toEqual(EVERYWHERE);
    await expect(releasedFloat(f, '200.00')).rejects.toThrow(/already holds an unliquidated float/);
  });

  it('a float returned in full is liquidated and out of every read, as before', async () => {
    const f = await setup('returned');
    const first = await releasedFloat(f, '500.00');
    await settleBack(f, first, '500.00', f.officeSafeId);
    expect(await requestStatus(first)).toBe('liquidated');
    expect(await reads(f, first)).toEqual(NOWHERE);
  });
});
