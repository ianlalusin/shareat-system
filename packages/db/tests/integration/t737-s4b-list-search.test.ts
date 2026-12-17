import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * T-737 S4 batch 2 - users, transit discrepancies, a customer's charges and collections, the social inbox, the usage register and voucher batches
 * page in the database; the two aging reports name only the parties they list. Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 6).
 * Real PostgreSQL, never a mock. Per list: an old record outside the default month is found once the range widens; paging totals; org isolation.
 * EXPLAIN per new index of migration 0345 (owner and app role, 5,000 seeded rows).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { apRepo, arRepo, closeDb, customersRepo, lowStockRepo, personsRepo, socialRepo, stockUsageRepo, transaction, APP_ROLE, vouchersRepo, type Tx } from '@shareat/db';

const sql = postgres(url, { max: 5 });
let seq = 0;
const TOKEN = 'v1.' + 'x'.repeat(30);
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: PlanNode[] };
const flat = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(flat)];
// forceIndex: the planner's pick between the index and a seq scan is a near tie on a table this small (cost 222 vs 214), so a case that asks
// "can the index serve this?" turns the seq scan off for its own transaction instead of depending on the table statistics of the day.
async function planAsApp(orgId: string, statement: ReturnType<typeof dsql>, forceIndex = false): Promise<PlanNode[]> {
  const rows = (await asOrg(orgId, async (tx) => {
    if (forceIndex) await tx.execute(dsql`set local enable_seqscan = off`);
    return tx.execute(dsql`explain (format json) ${statement}`);
  })) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return flat(rows[0]!['QUERY PLAN'][0]!.Plan);
}
async function planAsOwner(statement: ReturnType<typeof dsql>, forceIndex = false): Promise<PlanNode[]> {
  const q = new PgDialect().sqlToQuery(statement);
  const rows = (await sql.begin(async (t) => {
    if (forceIndex) await t.unsafe('set local enable_seqscan = off');
    return t.unsafe('explain (format json) ' + q.sql, q.params as never[]);
  })) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return flat(rows[0]!['QUERY PLAN'][0]!.Plan);
}
const seqScans = (plan: PlanNode[], table: string) => plan.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === table);
const indexes = (plan: PlanNode[]) => plan.map((n) => n['Index Name']).filter(Boolean);

interface World {
  orgId: string;
  personId: string;
  storeId: string;
  commissaryId: string;
  customerId: string;
  itemId: string;
  locationId: string;
  moneyAccountId: string;
  channelId: string;
  menuItemId: string;
  orderId: string;
}

async function world(hint: string): Promise<World> {
  const code = uid(hint);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const personId = p!.id;
  const mkStore = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${name}) returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const commissaryId = await mkStore('Commissary');
  const [c] = await sql<{ id: string }[]>`insert into customers (org_id, name, created_by) values (${orgId}, 'Cust', ${personId}) returning id`;
  const [it] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${orgId}, ${'T' + String(++seq).padStart(3, '0') + '-001'}, 'Pork', 'raw_material', 'kg', ${personId}) returning id`;
  const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${orgId}, 'room', 'Room') returning id`;
  const [loc] = await sql<{ id: string }[]>`insert into stock_locations (org_id, store_id, code, name, type_id, role, created_by) values (${orgId}, ${storeId}, 'MAIN', 'Main room', ${lt!.id}, 'operating', ${personId}) returning id`;
  const [ma] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${orgId}, ${storeId}, 'Till', 'cash', '1110', 'staff') returning id`;
  const [ch] = await sql<{ id: string }[]>`insert into social_channels (org_id, store_id, platform, external_page_id, page_name, page_token_enc, app_secret_enc, verify_token_enc, created_by) values (${orgId}, ${storeId}, 'facebook', ${String(Date.now()) + String(++seq)}, 'Page', ${TOKEN}, ${TOKEN}, ${TOKEN}, ${personId}) returning id`;
  const [mc] = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, created_by) values (${orgId}, 'Mains', ${personId}) returning id`;
  const [mi] = await sql<{ id: string }[]>`insert into menu_items (org_id, category_id, name, item_type, sold_in_package_session, created_by) values (${orgId}, ${mc!.id}, 'Adobo', 'a_la_carte', true, ${personId}) returning id`;
  const [o] = await sql<{ id: string }[]>`insert into trade_orders (org_id, store_id, requested_by_store_id, customer_id, order_date, total_amount, created_by, status, voided_by, voided_at, void_reason) values (${orgId}, ${commissaryId}, ${storeId}, ${c!.id}, '2022-01-01', 10, ${personId}, 'void', ${personId}, now(), 'seed') returning id`;
  return { orgId, personId, storeId, commissaryId, customerId: c!.id, itemId: it!.id, locationId: loc!.id, moneyAccountId: ma!.id, channelId: ch!.id, menuItemId: mi!.id, orderId: o!.id };
}

let A: World;
let B: World;
const DEC = { from: '2026-12-01', to: '2026-12-31' };
const DEC_AT = { fromAt: new Date('2026-11-30T16:00:00Z'), toAt: new Date('2026-12-31T16:00:00Z') };

beforeAll(async () => {
  A = await world('t737s4ba');
  B = await world('t737s4bb');
  for (const w of [A, B]) {
    const n = w === A ? 5000 : 30;
    // PERSONS: n people named "Person 0001..", none with a role (the roleless count), plus the staff person.
    await sql`insert into persons (org_id, display_name) select ${w.orgId}, 'Person ' || lpad(g::text, 4, '0') from generate_series(1, ${n}) g`;
    // DISCREPANCIES: one order, n lines, n resolved discrepancies one a day from 2022-01-01, plus one OPEN old one.
    await sql`
      insert into trade_order_lines (org_id, order_id, item_id, quantity, unit, rate, line_total)
      select ${w.orgId}, ${w.orderId}, ${w.itemId}, 1, 'kg', 1, 1 from generate_series(1, ${n + 1})`;
    const lines = await sql<{ id: string }[]>`select id from trade_order_lines where order_id = ${w.orderId} order by id`;
    await sql`
      insert into trade_discrepancies (org_id, store_id, order_id, order_line_id, quantity, value, status, disposition, resolved_at, resolved_by, created_at)
      select ${w.orgId}, ${w.commissaryId}, ${w.orderId}, l.id, 1, 5, 'resolved', 'audit', now(), ${w.personId}, '2022-01-01'::timestamptz + (l.rn * interval '1 day')
      from (select id, row_number() over (order by id) rn from trade_order_lines where order_id = ${w.orderId}) l where l.rn <= ${n}`;
    await sql`insert into trade_discrepancies (org_id, store_id, order_id, order_line_id, quantity, value, created_at) values (${w.orgId}, ${w.commissaryId}, ${w.orderId}, ${lines[n]!.id}, 1, 5, '2022-01-01')`;
    // CHARGES and COLLECTIONS of one customer: one a day from 2022-01-01; one old POSTED unpaid charge (ref OLD-INV).
    await sql`
      insert into ar_charges (org_id, store_id, customer_id, charge_date, total_amount, revenue_account_code, created_by, reference_no, status)
      select ${w.orgId}, ${w.storeId}, ${w.customerId}, ('2022-01-01'::date + g), 10, '4010', ${w.personId}, 'INV-' || g, 'draft' from generate_series(1, ${n > 100 ? 200 : 30}) g`;
    await sql`insert into ar_charges (org_id, store_id, customer_id, charge_date, total_amount, revenue_account_code, created_by, reference_no, status) values (${w.orgId}, ${w.storeId}, ${w.customerId}, '2022-01-01', 99, '4010', ${w.personId}, 'OLD-INV', 'posted')`;
    await sql`
      insert into ar_collections (org_id, store_id, customer_id, collection_date, amount, money_account_id, created_by, reference_no, status)
      select ${w.orgId}, ${w.storeId}, ${w.customerId}, ('2022-01-01'::date + g), 10, ${w.moneyAccountId}, ${w.personId}, 'OR-' || g, 'draft' from generate_series(1, ${n > 100 ? 200 : 30}) g`;
    // INBOX: n done conversations, one a day (the newest in Dec 2026 for A: 31), plus one OPEN conversation from 2022.
    await sql`
      insert into social_conversations (org_id, channel_id, external_user_id, display_name, last_inbound_at, window_ends_at, status)
      select ${w.orgId}, ${w.channelId}, 'u' || g, 'Customer ' || lpad(g::text, 4, '0'), ('2022-01-01'::timestamptz + g * interval '1 day'), ('2022-01-01'::timestamptz + g * interval '1 day' + interval '24 hours'), 'done' from generate_series(1, ${n}) g`;
    await sql`insert into social_conversations (org_id, channel_id, external_user_id, display_name, last_inbound_at, window_ends_at, status) values (${w.orgId}, ${w.channelId}, 'uold', 'Old Open', '2022-01-01', '2022-01-02', 'open')`;
    // USAGE: n posted records one a day, plus one old DRAFT.
    await sql`
      insert into stock_usage_records (org_id, store_id, location_id, kind, used_on, created_by, status, voided_at, voided_by, void_reason)
      select ${w.orgId}, ${w.storeId}, ${w.locationId}, 'usage', ('2022-01-01'::date + g), ${w.personId}, 'void', now(), ${w.personId}, 'seed' from generate_series(1, ${n}) g`;
    await sql`insert into stock_usage_records (org_id, store_id, location_id, kind, used_on, created_by, status) values (${w.orgId}, ${w.storeId}, ${w.locationId}, 'usage', '2022-01-01', ${w.personId}, 'draft')`;
    // VOUCHER BATCHES: n/50 batches, one every 50 days; "Old promo" in 2022.
    await sql`
      insert into voucher_batches (org_id, reason, name, menu_item_id, expires_at, issued_by, created_at)
      select ${w.orgId}, 'promo', 'Batch ' || g, ${w.menuItemId}, '2030-01-01'::timestamptz, ${w.personId}, ('2022-01-01'::timestamptz + g * interval '1 hour') from generate_series(1, ${Math.floor(n / 50) + 1}) g`;
    await sql`insert into voucher_batches (org_id, reason, name, menu_item_id, expires_at, issued_by, created_at) values (${w.orgId}, 'promo', 'Old promo', ${w.menuItemId}, '2030-01-01', ${w.personId}, '2022-01-01')`;
    await sql`insert into voucher_batches (org_id, reason, name, menu_item_id, expires_at, issued_by, created_at) values (${w.orgId}, 'promo', 'December promo', ${w.menuItemId}, '2030-01-01', ${w.personId}, '2026-12-05')`;
  }
  for (const t of ['persons', 'trade_discrepancies', 'ar_charges', 'ar_collections', 'social_conversations', 'stock_usage_records', 'voucher_batches']) await sql.unsafe(`analyze ${t}`);
}, 240_000);

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

describe('Users roster (/admin/users)', () => {
  const page = (w: World, f: { q?: string; page?: number } = {}) => asOrg(w.orgId, (tx) => personsRepo.listWithAccessPage(tx, w.orgId, f));
  it('a person is found by name from any page; paging totals; the banner counts the whole org, not the page', async () => {
    const all = await page(A);
    expect(all.total).toBe(5001);
    expect(all.rows).toHaveLength(50);
    expect(all.rolelessTotal).toBe(5001);
    expect((await page(A, { q: 'person 4999' })).rows.map((r) => r.displayName)).toEqual(['Person 4999']);
    expect((await page(A, { page: 9999 })).page).toBe(101);
    const two = await page(A, { page: 2 });
    expect(two.rows.some((r) => all.rows.some((x) => x.id === r.id))).toBe(false);
  });
  it('org isolation', async () => {
    expect((await page(B)).total).toBe(31);
    expect((await page(B, { q: 'person 4999' })).total).toBe(0);
  });
});

describe('Transit discrepancies', () => {
  const list = (w: World, f: lowStockRepo.DiscrepancyListFilter = {}) => asOrg(w.orgId, (tx) => lowStockRepo.discrepancyList(tx, w.orgId, w.commissaryId, f));
  it('an open discrepancy always shows; a resolved one outside the default month is found when the range widens; the old 200 cap is gone', async () => {
    const dec = await list(A, { includeResolved: true, ...DEC_AT });
    expect(dec.open).toHaveLength(1);
    expect(dec.resolved.total).toBe(31);
    const jan22 = await list(A, { includeResolved: true, fromAt: new Date('2021-12-31T16:00:00Z'), toAt: new Date('2022-01-11T16:00:00Z') });
    expect(jan22.resolved.total).toBe(10);
    expect((await list(A, { includeResolved: true })).resolved.total).toBe(5000);
    expect((await list(A)).resolved.total).toBe(0); // resolved only when asked for
  });
  it('paging totals, newest first, stale page = last page', async () => {
    const one = await list(A, { includeResolved: true });
    expect(one.resolved.rows).toHaveLength(50);
    const two = await list(A, { includeResolved: true, page: 2 });
    expect(two.resolved.rows.some((r) => one.resolved.rows.some((x) => x.id === r.id))).toBe(false);
    expect((await list(A, { includeResolved: true, page: 9999 })).resolved.page).toBe(100);
  });
  it('org isolation', async () => {
    expect((await asOrg(B.orgId, (tx) => lowStockRepo.discrepancyList(tx, B.orgId, A.commissaryId, { includeResolved: true }))).resolved.total).toBe(0);
    expect((await list(B, { includeResolved: true })).resolved.total).toBe(30);
  });
});

describe("A customer's charges and collections", () => {
  const charges = (w: World, f: Omit<arRepo.ArRegisterFilter, 'limit' | 'offset'> & { page?: number } = {}) => asOrg(w.orgId, (tx) => arRepo.listChargesPage(tx, w.orgId, w.customerId, f));
  const collections = (w: World, f: Omit<arRepo.ArRegisterFilter, 'limit' | 'offset'> & { page?: number } = {}) => asOrg(w.orgId, (tx) => arRepo.listCollectionsPage(tx, w.orgId, w.customerId, f));
  it('an old charge outside the default month is found when the range widens, or by its reference; an unpaid one never hides', async () => {
    expect((await charges(A, { ...DEC })).total).toBe(0);
    expect((await charges(A, { from: '2022-01-01', to: '2022-01-31' })).total).toBe(31 + 0 - 0); // 30 voided + OLD-INV on 2022-01-01
    expect((await charges(A, { ...DEC, alsoOpen: true })).rows.map((r) => r.referenceNo)).toContain('OLD-INV');
    expect((await charges(A, { ...DEC })).rows.map((r) => r.referenceNo)).not.toContain('OLD-INV');
    expect((await charges(A, { q: 'inv-17' })).rows.every((r) => /^INV-17/.test(r.referenceNo ?? ''))).toBe(true);
    expect((await charges(A, { q: 'old-inv' })).total).toBe(1);
  });
  it('an old collection is found when the range widens, or by its reference', async () => {
    expect((await collections(A, { ...DEC })).total).toBe(0);
    expect((await collections(A, { from: '2022-01-01', to: '2022-01-31' })).total).toBe(30);
    expect((await collections(A, { q: 'or-5' })).total).toBeGreaterThan(0);
  });
  it('paging totals and org isolation', async () => {
    const all = await charges(A, {});
    expect(all.total).toBe(201);
    expect(all.rows).toHaveLength(50);
    expect((await collections(A, {})).total).toBe(200);
    expect((await charges(A, { page: 9999 })).page).toBe(5);
    expect((await charges(B, {})).total).toBe(31);
    expect((await asOrg(B.orgId, (tx) => arRepo.listChargesPage(tx, B.orgId, A.customerId, {}))).total).toBe(0);
    expect((await asOrg(B.orgId, (tx) => arRepo.listCollectionsPage(tx, B.orgId, A.customerId, {}))).total).toBe(0);
    expect((await charges(A, { storeIds: [] })).total).toBe(0);
  });
});

describe('Social inbox', () => {
  const list = (w: World, f: socialRepo.ConversationsFilter) => asOrg(w.orgId, (tx) => socialRepo.listConversations(tx, w.orgId, null, f));
  it('an open conversation always shows; a finished one outside the default month is found when the range widens, or by customer name', async () => {
    expect((await list(A, { status: 'open', ...DEC_AT })).rows.map((r) => r.displayName)).toEqual(['Old Open']);
    expect((await list(A, { status: 'done', ...DEC_AT })).total).toBe(31);
    expect((await list(A, { status: 'done', fromAt: new Date('2021-12-31T16:00:00Z'), toAt: new Date('2022-01-11T16:00:00Z') })).total).toBe(10);
    expect((await list(A, { status: 'done', q: 'customer 0042' })).total).toBe(1);
    expect((await list(A, { status: 'all', ...DEC_AT })).total).toBe(32); // 31 finished in range + the open one
  });
  it('paging totals and org isolation; the old 200 cap is gone', async () => {
    const all = await list(A, { status: 'all' });
    expect(all.total).toBe(5001);
    expect(all.rows).toHaveLength(50);
    expect((await list(A, { status: 'all', page: 9999 })).page).toBe(101);
    expect((await list(B, { status: 'all' })).total).toBe(31);
    expect((await asOrg(B.orgId, (tx) => socialRepo.listConversations(tx, B.orgId, [A.storeId], { status: 'all' }))).total).toBe(0);
    expect((await asOrg(A.orgId, (tx) => socialRepo.listConversations(tx, A.orgId, [], { status: 'all' }))).total).toBe(0);
  });
});

describe('Usage register', () => {
  const page = (w: World, f: stockUsageRepo.UsageRecordsFilter = {}) => asOrg(w.orgId, (tx) => stockUsageRepo.listUsageRecordsPage(tx, w.storeId, f));
  it('a draft always shows; an old posted/void record is found when the range widens; tab counts', async () => {
    const dec = await page(A, { ...DEC });
    expect(dec.total).toBe(32); // 31 in December + the old draft
    expect(dec.counts).toMatchObject({ all: 32, draft: 1, posted: 0, void: 31 });
    expect((await page(A, { ...DEC, status: 'draft' })).total).toBe(1);
    expect((await page(A, { from: '2022-01-01', to: '2022-01-31' })).total).toBe(31);
    expect((await page(A, { ...DEC, status: 'void' })).total).toBe(31);
  });
  it('paging totals and org isolation; newest first', async () => {
    const all = await page(A, {});
    expect(all.total).toBe(5001);
    expect(all.rows).toHaveLength(50);
    expect(all.rows[0]!.usedOn >= all.rows[49]!.usedOn).toBe(true);
    expect((await page(A, { page: 9999 })).page).toBe(101);
    expect((await asOrg(B.orgId, (tx) => stockUsageRepo.listUsageRecordsPage(tx, A.storeId, {}))).total).toBe(0);
    expect((await page(B, {})).total).toBe(31);
  });
});

describe('Voucher batches', () => {
  const page = (w: World, f: vouchersRepo.BatchesFilter = {}) => asOrg(w.orgId, (tx) => vouchersRepo.listBatches(tx, w.orgId, f));
  it('an old batch outside the default month is found when the range widens, or by its name', async () => {
    expect((await page(A, { ...DEC_AT })).rows.map((r) => r.name)).toEqual(['December promo']);
    expect((await page(A, { fromAt: new Date('2021-12-31T16:00:00Z'), toAt: new Date('2022-12-31T16:00:00Z') })).total).toBe(102);
    expect((await page(A, { q: 'old promo' })).total).toBe(1);
  });
  it('paging totals, one batch by id, org isolation', async () => {
    const all = await page(A, {});
    expect(all.total).toBe(102 + 1); // 101 numbered + old + december
    expect(all.rows).toHaveLength(50);
    expect((await page(A, { page: 9999 })).page).toBe(3);
    const one = await page(A, { id: all.rows[0]!.id });
    expect(one.rows).toHaveLength(1);
    expect((await page(B, {})).total).toBe(1 + 1 + 1);
    expect((await asOrg(B.orgId, (tx) => vouchersRepo.listBatches(tx, B.orgId, { id: all.rows[0]!.id }))).total).toBe(0);
  });
});

describe('Aging reports name only the parties they list', () => {
  it('customerNames / supplierNames return just the asked ids and never another org', async () => {
    const extra = (await sql<{ id: string }[]>`insert into customers (org_id, name, created_by) values (${A.orgId}, 'Other', ${A.personId}) returning id`)[0]!.id;
    const names = await asOrg(A.orgId, (tx) => customersRepo.customerNames(tx, A.orgId, [A.customerId]));
    expect([...names.entries()]).toEqual([[A.customerId, 'Cust']]);
    expect(names.has(extra)).toBe(false);
    expect((await asOrg(B.orgId, (tx) => customersRepo.customerNames(tx, B.orgId, [A.customerId]))).size).toBe(0);
    expect((await asOrg(A.orgId, (tx) => customersRepo.customerNames(tx, A.orgId, []))).size).toBe(0);
    const [s] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${A.orgId}, 'Sup', ${A.personId}) returning id`;
    expect([...(await asOrg(A.orgId, (tx) => apRepo.supplierNames(tx, A.orgId, [s!.id]))).values()]).toEqual(['Sup']);
    expect((await asOrg(B.orgId, (tx) => apRepo.supplierNames(tx, B.orgId, [s!.id]))).size).toBe(0);
  });
});

describe('EXPLAIN: every index of 0345 serves its query, for the owner and the app role (ruling 6)', () => {
  const cases: { index: string; table: string; stmt: (w: World) => ReturnType<typeof dsql>; forceIndex?: true }[] = [
    {
      index: 'trade_discrepancies_store_created_idx',
      table: 'trade_discrepancies',
      stmt: (w) => dsql`select id from trade_discrepancies d where d.org_id = ${w.orgId} and d.store_id = ${w.commissaryId} and d.status = 'resolved' and d.created_at >= '2026-11-30T16:00:00Z'::timestamptz and d.created_at < '2026-12-31T16:00:00Z'::timestamptz order by d.created_at desc, d.id desc limit 50`,
    },
    {
      index: 'stock_usage_store_used_idx',
      table: 'stock_usage_records',
      stmt: (w) => dsql`select id from stock_usage_records where store_id = ${w.storeId} and (status = 'draft' or (used_on >= '2026-12-01' and used_on <= '2026-12-31')) order by used_on desc, created_at desc, id desc limit 50`,
    },
    // The COUNT queries carry the same OR (an open row never hides, or the range): the page query alone does not prove them.
    {
      index: 'stock_usage_store_used_idx',
      table: 'stock_usage_records',
      stmt: (w) => dsql`select status, count(*)::int from stock_usage_records where store_id = ${w.storeId} and (status = 'draft' or (used_on >= '2026-12-01' and used_on <= '2026-12-31')) group by status`,
    },
    {
      index: 'social_conversations_org_status_idx',
      table: 'social_conversations',
      stmt: (w) => dsql`select count(*)::int from social_conversations c join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id where c.org_id = ${w.orgId} and c.status = 'done' and c.last_inbound_at >= '2026-11-30T16:00:00Z'::timestamptz and c.last_inbound_at < '2026-12-31T16:00:00Z'::timestamptz`,
    },
    {
      index: 'social_conversations_org_status_idx',
      table: 'social_conversations',
      forceIndex: true,
      stmt: (w) => dsql`select count(*)::int from social_conversations c join social_channels ch on ch.id = c.channel_id and ch.org_id = c.org_id where c.org_id = ${w.orgId} and (c.status = 'open' or c.last_inbound_at >= '2026-11-30T16:00:00Z'::timestamptz) and (c.status = 'open' or c.last_inbound_at < '2026-12-31T16:00:00Z'::timestamptz)`,
    },
  ];
  for (const c of cases) {
    it(`${c.index}: owner uses it, app role reads one org without a full-table scan`, async () => {
      const owner = await planAsOwner(c.stmt(A), c.forceIndex);
      expect(seqScans(owner, c.table), 'owner Seq Scan').toHaveLength(0);
      expect(indexes(owner)).toContain(c.index);
      const app = await planAsApp(B.orgId, c.stmt(B), c.forceIndex);
      expect(seqScans(app, c.table), 'app role Seq Scan').toHaveLength(0);
    });
  }
});
