/** T-777 WO-28: real v1 shapes (made-up values) land against real Postgres. */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { livePorts, loadMatch, loadPreflight, replayRun, type V1Doc, type V1PhotoReader } from '../../src/replay';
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
  return {
    list: async () => [] as V1Doc[],
    sampleFieldType: async (path: string, field: string) => {
      const types = new Set(under(path).map((d) => (typeof d.data[field] === 'number' ? 'timestamp' : 'string')));
      return types.size === 0 ? ('empty' as const) : types.size === 1 ? ([...types][0] as 'timestamp' | 'string') : ('other' as const);
    },
    listByField: async (path: string, field: string, from: string, to: string) => under(path).filter((d) => String(d.data[field]) >= from && String(d.data[field]) <= to),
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
