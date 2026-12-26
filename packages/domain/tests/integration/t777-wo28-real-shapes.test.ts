/** T-777 WO-28: real v1 shapes (made-up values) land against real Postgres. */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { livePorts, loadMatch, loadPreflight, replayRun, setVerifyOldBills, type V1Doc, type V1PhotoReader } from '../../src/replay';
import { runFieldCheck } from '../../../../scripts/lib/replay-field-check';
import { REPLAY_KINDS } from '../../src/replay/kinds';
import type { ReplayKind } from '../../src/replay/types';
import { v1TimeRange } from '../../src/pos/v1-erp-feed';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

// A real (tiny) JPEG so the photo copies through the broker.
const JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64'));
const photoReader: V1PhotoReader = { read: async () => ({ ok: true, bytes: JPEG }) };

async function fund(orgId: string, storeId: string, code: string, amount: string, moneyAccountId: string | null) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${orgId}, '2026-12-01', ${period!.id}, 'opening_balance', ${uid('open')}, 'draft') returning id`;
    const [target] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
    const [equity] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '3900'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e!.id}, 1, ${target!.id}, ${storeId}, ${amount}, '0', ${moneyAccountId ? 'money_account' : null}, ${moneyAccountId})`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${equity!.id}, ${storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

async function world() {
  const code = uid('t777w');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Alice Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${storeId}, 'manual')`;
  const [m] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Mia Manager') returning id`;
  const managerId = m!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${managerId}, ${orgId}, 'manager')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${managerId}, ${storeId}, 'manual')`;
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by) values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  // Money: the foundation cashier cash (1110), an office safe (1130), a wallet (1140); all funded.
  const [wallet] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${orgId}, ${storeId}, 'GCash', 'ewallet', '1140', 'cashier') returning id`;
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and gl_account_code = '1110' and is_foundation`;
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and gl_account_code = '1130' and is_foundation`;
  await fund(orgId, storeId, '1110', '500000.00', null);
  await fund(orgId, storeId, '1130', '500000.00', null);
  await fund(orgId, storeId, '1140', '500000.00', wallet!.id);
  const link = (entity: string, v1Id: string, v2Id: string) => sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, ${entity}, '', ${v1Id}, ${v2Id}, ${adminId})`;
  const supplier = async (name: string, terms: number | null = null) => {
    const [r] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, status, credit_terms_days, created_by) values (${orgId}, ${name}, 'active', ${terms}, ${adminId}) returning id`;
    return r!.id;
  };
  const supA = await supplier('Meat Co', 30);
  await link('supplier', 'SUP-A', supA);
  const supB = await supplier('Other Co');
  await link('supplier', 'SUP-B', supB);
  await link('money_account', 'WALLET-1', wallet!.id);
  return { orgId, storeId, adminId, managerId, link, supplier, supA, supB, walletId: wallet!.id, tillId: till!.id, safeId: safe!.id };
}
type World = Awaited<ReturnType<typeof world>>;

const at = (iso: string) => Date.parse(iso);
/** Real v1 shapes, made-up values. */
const receipt = (id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/receipts/${id}`,
  data: {
    supplierId: 'SUP-A', supplierNameSnapshot: 'Made Up Meats', receiptNo: `INV-${id}`, receiptDate: at('2026-12-05T18:00:00+08:00'), totalAmount: 1000, status: 'pending',
    proofPath: `stores/V1LIPA/receiptProofs/${id}.jpg`, proofUrl: `https://firebasestorage.googleapis.com/v0/b/made-up/o/${id}.jpg?alt=media&token=made-up-token`, proofHash: 'h', aiCheck: { verdict: 'ok' },
    localActorId: 'u1', localActorName: 'Nobody', localActorPosition: 'cashier', submittedAt: 1, submittedByUid: 'u1', reviewedAt: 2, reviewedByUid: 'u2', expenseCount: 1, salaryAdvanceCount: 1, ...over,
  },
});

type Lister = ReturnType<typeof lister>;
function lister(docs: V1Doc[]) {
  const under = (path: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && !d.path.slice(path.length + 1).includes('/'));
  // v1's paymentsIndex is a summary of every supplier's payments.
  const rowsOf = (path: string): V1Doc[] =>
    path.endsWith('/paymentsIndex')
      ? docs.filter((d) => d.path.includes('/payments/')).map((d) => ({ path: `${path}/${d.path.split('/').pop()}`, data: { supplierId: d.path.split('/')[3], dayKey: d.data['dayKey'] } }))
      : under(path);
  return {
    list: async () => [] as V1Doc[],
    sampleFieldType: async (path: string, field: string) => {
      const types = new Set(under(path).map((d) => (typeof d.data[field] === 'number' ? 'timestamp' : 'string')));
      return types.size === 0 ? ('empty' as const) : types.size === 1 ? ([...types][0] as 'timestamp' | 'string') : ('other' as const);
    },
    listByField: async (path: string, field: string, from: string, to: string) => rowsOf(path).filter((d) => String(d.data[field]) >= from && String(d.data[field]) <= to),
    listByTime: async (path: string, field: string, from: string, to: string) => {
      const range = v1TimeRange(from, to);
      return under(path).filter((d) => Number(d.data[field]) >= range.start.getTime() && Number(d.data[field]) < range.end.getTime());
    },
  };
}
const input = (w: World, kinds: string[]) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-12-01', to: '2026-12-31' });
const run = (w: World, kinds: string[], docs: V1Doc[], photos?: V1PhotoReader) => replayRun(input(w, kinds), livePorts({ lister: lister(docs), lastDay: async () => null, ctx: photos ? { photos } : {} }));
const admin = (w: World) => ({ orgId: w.orgId, personId: w.adminId });
const linkOf = async (w: World, kind: string, path: string) =>
  (await sql<{ state: string; reason: string | null; v2_id: string | null; v1_checks: Record<string, unknown> | null; business_date: string }[]>`select state, reason, v2_id, v1_checks, business_date::text from v1_replay_links where org_id = ${w.orgId} and kind = ${kind} and v1_path = ${`stores/V1LIPA/${path}`}`)[0]!;

describe('WO-28 slice 2 - a real supplier invoice lands', () => {
  it('on its Manila day, with the proofPath photo, and no download token anywhere', async () => {
    const w = await world();
    const read: string[] = [];
    const photos: V1PhotoReader = { read: async (ref) => (read.push(ref), { ok: true, bytes: JPEG }) };
    const r = await run(w, ['supplier_invoice'], [receipt('R1'), receipt('R2', { receiptDate: at('2027-01-01T00:30:00+08:00') })], photos);
    expect(r.counts).toMatchObject({ seen: 1, landed: 1, refused: 0, errors: 0 });
    expect(read).toEqual(['stores/V1LIPA/receiptProofs/R1.jpg']);
    const link = await linkOf(w, 'supplier_invoice', 'receipts/R1');
    expect(link).toMatchObject({ state: 'landed', business_date: '2026-12-05' });
    const [inv] = await sql<{ invoice_date: string; due_date: string | null; receipt_file_id: string | null }[]>`select invoice_date::text, due_date::text, receipt_file_id from supplier_invoices where id = ${link.v2_id}`;
    expect(inv).toMatchObject({ invoice_date: '2026-12-05' });
    expect(inv!.receipt_file_id).not.toBeNull();
    const audit = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${w.orgId}`;
    expect(JSON.stringify([audit, link.v1_checks])).not.toMatch(/made-up-token|aiCheck|proofUrl/);
  });

  it('a due date that is a timestamp is its Manila day, and an unlinked supplier is named from supplierNameSnapshot', async () => {
    const w = await world();
    await run(w, ['supplier_invoice'], [receipt('D1', { dueDate: at('2026-12-20T15:00:00+08:00') }), receipt('U1', { supplierId: 'SUP-NONE' })]);
    const [inv] = await sql<{ due_date: string }[]>`select due_date::text from supplier_invoices where id = ${(await linkOf(w, 'supplier_invoice', 'receipts/D1')).v2_id}`;
    expect(inv!.due_date).toBe('2026-12-20');
    expect((await linkOf(w, 'supplier_invoice', 'receipts/U1')).reason).toBe('supplier Made Up Meats is not linked to a v2 supplier');
  });

  it('preflight: a timestamp is green, a mix is red', async () => {
    const w = await world();
    const item = async (docs: V1Doc[]) => (await withOrgPrincipal(w.orgId, (tx) => loadPreflight(tx, admin(w), { from: '2026-12-01', to: '2026-12-31', photosReadable: false, lister: lister(docs) }))).find((i) => i.key === 'receiptDate')!;
    await sql`update pos_v1_store_links set v1_erp_store_id = 'V1LIPA' where org_id = ${w.orgId}`;
    expect(await item([receipt('R1')])).toMatchObject({ state: 'green' });
    expect(await item([receipt('R1'), receipt('R2', { receiptDate: '2026-12-05' })])).toMatchObject({ state: 'red' });
  });
});

/** A real expense: one account field and one referenceNo per payment, the v1 bookkeeping fields on the document. */
const expense = (id: string, payments: Record<string, unknown>[], over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/expenses/${id}`,
  data: {
    dayKey: '2026-12-05', totalAmount: payments.reduce((a, p) => a + Number(p['amount']), 0), receiptId: 'R1', supplierId: 'SUP-A', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'Made-up meat',
    status: 'posted', apStatus: 'closed', paidAmount: 1, outstandingAmount: 0, paidAt: 5, createdVia: 'form', projectionState: 'applied', budgetId: 'B1', vatType: 'non_vat', payments, ...over,
  },
});
const cash = (amount: number, over: Record<string, unknown> = {}) => ({ method: 'cash', amount, ...over });
const request = (id: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/cashRequests/${id}`,
  data: { dayKey: '2026-12-05', status: 'open', releasedAmount: 500, requestedAmount: 500, releaseSource: 'cashier', requesterUid: 'loginAsker', requesterName: 'Made Up Asker', purpose: 'Market', ...over },
});
const EXPENSE_KINDS = ['supplier_invoice', 'cash_request', 'expense'];
const openWorld = async () => {
  const w = await world();
  await w.link('person', 'loginAsker', w.managerId);
  return w;
};
const paidFrom = async (w: World, id: string) => {
  const link = await linkOf(w, 'expense', `expenses/${id}`);
  expect(link.reason).toBeNull();
  return sql<{ money_account_id: string; cash_request_id: string | null }[]>`select p.money_account_id, p.cash_request_id from expense_payments p where p.expense_id = ${link.v2_id} order by p.amount`;
};
const floatAccount = async (w: World) => (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and instrument = 'cash' and custodian = 'staff'`)[0]!.id;

describe('WO-28 slice 3 - which cash request, which account', () => {
  it('staff + a request is the float, cashier and nothing are the till, office is the office cash', async () => {
    const w = await openWorld();
    const r = await run(w, EXPENSE_KINDS, [
      receipt('R1'), request('CR1'),
      expense('F1', [cash(10, { accountId: 'staff', cashRequestId: 'CR1' })], { cashRequestId: 'CR1', cashRequestIds: ['CR1'] }),
      expense('C1', [cash(20, { accountId: 'cashier', account: 'Cashier', referenceNo: 'R-9' })]),
      expense('N1', [cash(30)]),
      expense('O1', [cash(40, { accountId: 'office' })]),
    ]);
    expect(r.counts).toMatchObject({ refused: 0, errors: 0 });
    expect(await paidFrom(w, 'F1')).toMatchObject([{ money_account_id: await floatAccount(w) }]);
    expect((await paidFrom(w, 'F1'))[0]!.cash_request_id).not.toBeNull();
    expect(await paidFrom(w, 'C1')).toMatchObject([{ money_account_id: w.tillId, cash_request_id: null }]);
    expect(await paidFrom(w, 'N1')).toMatchObject([{ money_account_id: w.tillId }]);
    expect(await paidFrom(w, 'O1')).toMatchObject([{ money_account_id: w.safeId }]);
    const [audit] = await sql<{ after: { v1PaymentNotes?: unknown } }[]>`select after from audit_log where org_id = ${w.orgId} and action = 'replay.expense_landed' and after->>'v1Path' = 'stores/V1LIPA/expenses/C1'`;
    expect(audit!.after.v1PaymentNotes).toEqual([{ i: 0, reference: 'R-9', accountName: 'Cashier' }]);
  });

  it('a float payment that names no request, and an account v2 does not know, are refused by name, not taken from the till', async () => {
    const w = await openWorld();
    await run(w, EXPENSE_KINDS, [receipt('R1'), expense('S1', [cash(10, { accountId: 'staff' })]), expense('S2', [cash(10, { accountId: 'some-other-drawer' })])]);
    expect((await linkOf(w, 'expense', 'expenses/S1')).reason).toBe('paid from a cash request float but names no request');
    expect((await linkOf(w, 'expense', 'expenses/S2')).reason).toBe('money account not linked: v1 account some-other-drawer has no v2 money account');
  });

  it('two payments that each name the request on the document land; one payment with the document naming it twice is one request', async () => {
    const w = await openWorld();
    await run(w, EXPENSE_KINDS, [
      receipt('R1'), request('CR1'),
      expense('T1', [cash(10, { accountId: 'staff', cashRequestId: 'CR1' }), cash(15, { accountId: 'staff', cashRequestId: 'CR1' })], { cashRequestId: 'CR1', cashRequestIds: ['CR1'] }),
      expense('T2', [cash(25, { accountId: 'staff' })], { cashRequestId: 'CR1', cashRequestIds: ['CR1'] }),
    ]);
    expect(await paidFrom(w, 'T1')).toHaveLength(2);
    expect((await paidFrom(w, 'T2'))[0]!.cash_request_id).not.toBeNull();
  });

  it('a request on the document that no payment names, with two payments, is refused as ambiguous (not a wait)', async () => {
    const w = await openWorld();
    await run(w, EXPENSE_KINDS, [receipt('R1'), request('CR1'), expense('A1', [cash(10, { accountId: 'staff', cashRequestId: 'CR1' }), cash(15)], { cashRequestIds: ['CR1', 'CR2'] })]);
    expect((await linkOf(w, 'expense', 'expenses/A1')).reason).toBe('v1 names a cash request on this expense but not which payment used it');
  });

  it('empty particulars never refuse a real spend', async () => {
    const w = await openWorld();
    await run(w, EXPENSE_KINDS, [receipt('R1'), expense('P1', [cash(10)], { particulars: '' })]);
    const link = await linkOf(w, 'expense', 'expenses/P1');
    const [e] = await sql<{ particulars: string }[]>`select particulars from expenses where id = ${link.v2_id}`;
    expect(e!.particulars).toBe('No particulars (old system)');
  });

  it('a real channel fee and refund stay the grey channel-settlement refusal', async () => {
    const w = await openWorld();
    const [c] = await sql<{ id: string }[]>`insert into customers (org_id, name, status, created_by) values (${w.orgId}, 'Made Up Platform', 'active', ${w.adminId}) returning id`;
    await w.link('customer', 'channel_X', c!.id);
    const fee = (id: string, createdVia: string) => expense(id, [{ method: 'ar_collection', amount: 12 }], { receiptId: '', supplierId: 'channel_X', createdVia, platform: 'made-up', refundOf: id === 'G2' ? 'ref-1' : '', expenseEntryGroup: 'OPEX' });
    await run(w, ['expense'], [fee('G1', 'channel_settlement'), fee('G2', 'channel_adjustment')]);
    for (const id of ['G1', 'G2']) expect((await linkOf(w, 'expense', `expenses/${id}`)).reason).toMatch(/^belongs to the channel settlement/);
  });
});

/** A real payment: no `method`, the source and method code, an allocatedAmount, and each allocation's id. */
const payment = (id: string, amount: number, apId: string, over: Record<string, unknown> = {}): V1Doc => ({
  path: `stores/V1LIPA/suppliers/SUP-A/payments/${id}`,
  data: {
    supplierId: 'SUP-A', dayKey: '2026-12-06', amount, allocatedAmount: amount, paymentSource: 'cashier', paymentMethodCode: 'cash', accountLabel: 'Till', appliedAt: 1, appliedBy: 'u1', paymentDate: 2, isVoided: false,
    allocations: [{ id: apId, apId, amountApplied: amount }], ...over,
  },
});
const owed = (id: string, amount: number) => expense(id, [{ method: 'credit', amount }]);
const paymentRun = async (w: World, docs: V1Doc[]) => {
  await withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, admin(w), true));
  return run(w, ['supplier_invoice', 'expense', 'supplier_payment'], [receipt('R1', { status: 'verified', totalAmount: 100000 }), ...docs], { read: async () => ({ ok: true, bytes: JPEG }) });
};
const accountOf = async (w: World, id: string) => {
  const link = await linkOf(w, 'supplier_payment', `suppliers/SUP-A/payments/${id}`);
  expect(link.reason).toBeNull();
  return (await sql<{ money_account_id: string }[]>`select money_account_id from ap_payments where id = ${link.v2_id}`)[0]!.money_account_id;
};
const reasonOfPayment = async (w: World, id: string) => (await linkOf(w, 'supplier_payment', `suppliers/SUP-A/payments/${id}`)).reason;

describe('WO-28 slice 4 - where a real payment left', () => {
  it('cashier is the till, office is the office cash (never the till), online is the linked account', async () => {
    const w = await openWorld();
    const r = await paymentRun(w, [
      owed('E1', 100), owed('E2', 200), owed('E3', 300),
      payment('PC', 100, 'E1', { accountId: 'cashier' }),
      payment('PF', 200, 'E2', { paymentSource: 'office', accountId: 'some-office-id' }),
      payment('PW', 300, 'E3', { paymentSource: 'online', paymentMethodCode: 'e_wallet', accountId: 'WALLET-1' }),
    ]);
    expect(r.counts).toMatchObject({ refused: 0, errors: 0 });
    expect(await accountOf(w, 'PC')).toBe(w.tillId);
    expect(await accountOf(w, 'PF')).toBe(w.safeId);
    expect(await accountOf(w, 'PW')).toBe(w.walletId);
  });

  it('a payment from a cash request float, which carries no method, leaves the float', async () => {
    const w = await openWorld();
    await withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, admin(w), true));
    await run(
      w,
      ['supplier_invoice', 'cash_request', 'expense', 'supplier_payment'],
      [receipt('R1', { status: 'verified', totalAmount: 100000 }), request('CR1'), owed('E1', 25), payment('PR', 25, 'E1', { paymentSource: 'staff', accountId: null, cashRequestId: 'CR1' }), owed('E2', 30), payment('PX', 30, 'E2', { cashRequestId: 'CR1' })],
      { read: async () => ({ ok: true, bytes: JPEG }) },
    );
    expect(await accountOf(w, 'PR')).toBe(await floatAccount(w));
    expect(await reasonOfPayment(w, 'PX')).toBe('v1 names a cash request on this payment but says it left the cashier');
  });

  it('refuses by name: a method code that disagrees, an unknown source, online with no account, an allocatedAmount that differs, no allocations', async () => {
    const w = await openWorld();
    await paymentRun(w, [
      owed('E1', 100), owed('E2', 100), owed('E3', 100), owed('E4', 100), owed('E5', 100),
      payment('M1', 100, 'E1', { paymentSource: 'online', accountId: 'WALLET-1' }),
      payment('M2', 100, 'E2', { paymentSource: 'office', paymentMethodCode: 'e_wallet' }),
      payment('US', 100, 'E3', { paymentSource: 'piggy-bank' }),
      payment('NA', 100, 'E4', { paymentSource: 'online', paymentMethodCode: 'e_wallet' }),
      payment('AL', 100, 'E5', { allocatedAmount: 90 }),
      payment('NONE', 100, 'E5', { allocations: [], allocatedAmount: 0 }),
    ]);
    expect(await reasonOfPayment(w, 'M1')).toBe('v1 says paymentSource online and paymentMethodCode cash, which do not go together');
    expect(await reasonOfPayment(w, 'M2')).toBe('v1 says paymentSource office and paymentMethodCode e_wallet, which do not go together');
    expect(await reasonOfPayment(w, 'US')).toBe('unknown v1 paymentSource "piggy-bank"');
    expect(await reasonOfPayment(w, 'NA')).toBe('an online supplier payment names no account in v1, and v2 needs the wallet it left');
    expect(await reasonOfPayment(w, 'AL')).toBe('v1 says ₱90.00 of this payment is allocated, but its allocations add up to ₱100.00');
    expect(await reasonOfPayment(w, 'NONE')).toMatch(/allocated this payment to no expense/);
    expect(Number((await sql<{ n: string }[]>`select count(*)::text as n from ap_payments where org_id = ${w.orgId}`)[0]!.n)).toBe(0);
  });
});

describe('WO-28 slice 5 - the field check writes nothing', () => {
  it('reads the store and v1, and leaves no link, no run row and no v2 record', async () => {
    const w = await openWorld();
    const results = await runFieldCheck(w.orgId, w.storeId, lister([receipt('R1'), payment('P1', 100, 'E1')]), '2026-12-01', '2026-12-31');
    expect(results!.find((r) => r.kind === 'supplier_invoice')).toMatchObject({ listed: 1, passing: 1, refusal: null });
    expect(results!.find((r) => r.kind === 'supplier_payment')).toMatchObject({ listed: 1, passing: 1 });
    for (const table of ['v1_replay_links', 'v1_replay_runs', 'supplier_invoices', 'ap_payments']) {
      expect(Number((await sql.unsafe<{ n: string }[]>(`select count(*)::text as n from ${table} where org_id = '${w.orgId}'`))[0]!.n), table).toBe(0);
    }
    expect(await runFieldCheck(w.orgId, crypto.randomUUID(), lister([]), '2026-12-01', '2026-12-31')).toBeNull();
  });
});

describe('WO-28 - what left a wallet is in each kind totals', () => {
  it('a release, a supplier payment and an advance paid from the wallet give online.<account>', async () => {
    const w = await openWorld();
    await w.link('person', 'V1STAFF', w.managerId);
    await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by) values (${w.orgId}, ${w.managerId}, ${w.storeId}, ${`SE-${Date.now()}`}, '2025-01-01', 'regular', ${w.adminId})`;
    const advance: V1Doc = {
      path: 'stores/V1LIPA/salaryAdvances/SA1',
      data: { id: 'SA1', staffId: 'V1STAFF', staffName: 'Made Up', txType: 'salary_advance', dayKey: '2026-12-05', totalAmount: 30, payments: [{ method: 'online', amount: 30, accountId: 'WALLET-1' }], reason: 'Made-up medicine' },
    };
    await withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, admin(w), true));
    const r = await run(
      w,
      ['supplier_invoice', 'cash_request', 'expense', 'supplier_payment', 'advance'],
      [
        receipt('R1', { status: 'verified', totalAmount: 100000 }),
        request('CR1', { releaseSource: 'online', releaseAccountId: 'WALLET-1', releasedAmount: 70, requestedAmount: 70 }),
        owed('E1', 80),
        payment('PW', 80, 'E1', { paymentSource: 'online', paymentMethodCode: 'e_wallet', accountId: 'WALLET-1' }),
        advance,
      ],
      { read: async () => ({ ok: true, bytes: JPEG }) },
    );
    expect(r.counts).toMatchObject({ refused: 0, errors: 0 });
    const of = async (kind: string) => (await withOrgPrincipal(w.orgId, (tx) => (REPLAY_KINDS[kind] as ReplayKind).v2Totals(tx, w.orgId, { from: '2026-12-01', to: '2026-12-31' })))[0]!.extra![`online.${w.walletId}`];
    expect(await of('cash_request')).toBe('70.00');
    expect(await of('supplier_payment')).toBe('80.00');
    expect(await of('advance')).toBe('30.00');
  });
});
