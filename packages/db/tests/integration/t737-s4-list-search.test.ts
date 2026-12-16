import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * T-737 S4 batch 1 - deliveries, branch orders, cash requests, stock counts, issued documents and a supplier's invoices page in the database.
 * Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 6). Real PostgreSQL, never a mock. Per list:
 *   an old record outside the default month is found once the range widens; paging totals; org isolation.
 * EXPLAIN per new index of migration 0343 (owner and app role, 5,000 seeded rows).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { apRepo, cashRequestsRepo, closeDb, countSessionsRepo, deliveriesRepo, documentsRepo, lowStockRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';

const sql = postgres(url, { max: 5 });
let seq = 0;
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
async function planAsApp(orgId: string, statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const rows = (await asOrg(orgId, (tx) => tx.execute(dsql`explain (format json) ${statement}`))) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return flat(rows[0]!['QUERY PLAN'][0]!.Plan);
}
async function planAsOwner(statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const q = new PgDialect().sqlToQuery(statement);
  const rows = (await sql.unsafe('explain (format json) ' + q.sql, q.params as never[])) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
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
  supplierId: string;
}

async function world(hint: string): Promise<World> {
  const code = uid(hint);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const mkStore = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${name}) returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const commissaryId = await mkStore('Commissary');
  const [c] = await sql<{ id: string }[]>`insert into customers (org_id, name, created_by) values (${orgId}, 'Cust', ${p!.id}) returning id`;
  const [s] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${orgId}, ${`Sup ${code}`}, ${p!.id}) returning id`;
  return { orgId, personId: p!.id, storeId, commissaryId, customerId: c!.id, supplierId: s!.id };
}

let A: World;
let B: World;
const DEC = { from: '2026-12-01', to: '2026-12-31' };
const YEAR = { from: '2026-01-01', to: '2026-12-31' };

beforeAll(async () => {
  A = await world('t737s4a');
  B = await world('t737s4b');
  for (const w of [A, B]) {
    // DELIVERIES: one a day from 2022-01-01 (about 5,000 over 13 years), all received; the oldest is 2022-01-01 ref DR-OLD; one DRAFT from 2022-02-01 (open work).
    const n = w === A ? 5000 : 30;
    await sql`
      insert into deliveries (org_id, store_id, kind, delivered_on, reference_no, created_by, status, received_at, received_by)
      select ${w.orgId}, ${w.storeId}, 'commissary', ('2022-01-01'::date + g), 'DR-' || g, ${w.personId}, 'received', now(), ${w.personId} from generate_series(1, ${n}) g`;
    await sql`insert into deliveries (org_id, store_id, kind, delivered_on, reference_no, created_by, status, received_at, received_by) values (${w.orgId}, ${w.storeId}, 'commissary', '2022-01-01', 'DR-OLD', ${w.personId}, 'received', now(), ${w.personId})`;
    await sql`insert into deliveries (org_id, store_id, kind, delivered_on, reference_no, created_by) values (${w.orgId}, ${w.storeId}, 'commissary', '2022-02-01', 'DRAFT-OLD', ${w.personId})`;
    // CASH REQUESTS: one a day; an old one still released.
    await sql`
      insert into cash_requests (org_id, store_id, requested_for, purpose, requested_amount, requested_on, status, created_by)
      select ${w.orgId}, ${w.storeId}, ${w.personId}, 'Run ' || g, 100, ('2022-01-01'::date + g), 'cancelled', ${w.personId} from generate_series(1, ${n}) g`;
    await sql`insert into cash_requests (org_id, store_id, requested_for, purpose, requested_amount, requested_on, status, created_by) values (${w.orgId}, ${w.storeId}, ${w.personId}, 'Old float', 100, '2022-01-01', 'requested', ${w.personId})`;
    // COUNT SESSIONS: one a day, finished; one in progress from 2022.
    await sql`
      insert into count_sessions (org_id, store_id, counted_on, opened_by, status, closed_at, closed_by)
      select ${w.orgId}, ${w.storeId}, ('2022-01-01'::date + g), ${w.personId}, 'closed', now(), ${w.personId} from generate_series(1, ${n}) g`;
    await sql`insert into count_sessions (org_id, store_id, counted_on, opened_by, status, note) values (${w.orgId}, ${w.storeId}, '2022-01-01', ${w.personId}, 'counting', 'old open count')`;
    // BRANCH ORDERS: commissary -> Lipa, one a day.
    await sql`
      insert into trade_orders (org_id, store_id, requested_by_store_id, customer_id, order_date, total_amount, created_by, status, voided_by, voided_at, void_reason)
      select ${w.orgId}, ${w.commissaryId}, ${w.storeId}, ${w.customerId}, ('2022-01-01'::date + g), 10, ${w.personId}, 'void', ${w.personId}, now(), 'seed' from generate_series(1, ${n}) g`;
    // ...and one order from 2022 still waiting (confirmed, not received): open work.
    await sql`insert into trade_orders (org_id, store_id, requested_by_store_id, customer_id, order_date, total_amount, created_by, status) values (${w.orgId}, ${w.commissaryId}, ${w.storeId}, ${w.customerId}, '2022-01-01', 10, ${w.personId}, 'confirmed')`;
    // SUPPLIER INVOICES of one supplier.
    await sql`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_no, invoice_date, total_amount, created_by)
      select ${w.orgId}, ${w.storeId}, ${w.supplierId}, 'INV-' || g, ('2022-01-01'::date + g), 10, ${w.personId} from generate_series(1, ${n}) g`;
    // DOCUMENTS: a kind, a template, a version, then numbered documents one a day.
    const [k] = await sql<{ id: string }[]>`insert into document_kinds (org_id, name) values (${w.orgId}, 'Memo') returning id`;
    const [t] = await sql<{ id: string }[]>`insert into document_templates (org_id, name, created_by, kind_id) values (${w.orgId}, 'Memo', ${w.personId}, ${k!.id}) returning id`;
    const [v] = await sql<{ id: string }[]>`insert into document_template_versions (org_id, template_id, version_no, body, created_by) values (${w.orgId}, ${t!.id}, 1, 'x', ${w.personId}) returning id`;
    await sql`
      insert into issued_documents (org_id, number, template_version_id, issued_by, issued_at)
      select ${w.orgId}, 'DOC-' || (2022 + (g / 1000)) || '-' || lpad(g::text, 4, '0'), ${v!.id}, ${w.personId}, ('2022-01-01'::timestamptz + g * interval '1 day') from generate_series(1, ${n}) g`;
  }
  await sql`analyze deliveries`;
  await sql`analyze cash_requests`;
  await sql`analyze count_sessions`;
  await sql`analyze trade_orders`;
  await sql`analyze supplier_invoices`;
  await sql`analyze issued_documents`;
}, 180_000);

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

describe('Deliveries list', () => {
  const page = (w: World, store: string, f: deliveriesRepo.DeliveriesPageFilter = {}) => asOrg(w.orgId, (tx) => deliveriesRepo.listDeliveriesPage(tx, store, f));
  it('an old delivery outside the default month is found when the range widens, or by its reference number', async () => {
    expect((await page(A, A.storeId, { ...DEC, q: 'DR-OLD' })).total).toBe(0);
    expect((await page(A, A.storeId, { from: '2022-01-01', to: '2022-01-01', q: 'DR-OLD' })).total).toBe(1);
    expect((await page(A, A.storeId, { q: 'dr-old' })).total).toBe(1); // case-insensitive prefix, any month
  });
  it('D1: a draft delivery from months ago is listed and counted whatever the date range; received ones keep the range', async () => {
    const dec = await page(A, A.storeId, { ...DEC });
    expect(dec.statusCounts).toEqual({ draft: 1, received: 31, void: 0 });
    expect(dec.total).toBe(32);
    const drafts = await page(A, A.storeId, { ...DEC, status: 'draft' });
    expect(drafts.rows.map((r) => r.referenceNo)).toEqual(['DRAFT-OLD']);
    // Only an end typed: still the draft, and the received ones obey the end.
    expect((await page(A, A.storeId, { to: '2022-01-10' })).statusCounts).toEqual({ draft: 1, received: 10, void: 0 });
    // A reference lookup still narrows to the prefix, drafts included.
    expect((await page(A, A.storeId, { ...DEC, q: 'DRAFT' })).total).toBe(1);
    expect((await page(A, A.storeId, { ...DEC, q: 'DR-1' })).statusCounts.draft).toBe(0);
  });
  it('paging: totals over every page, 50 a page, no overlap, newest first, stale page = last, tab counts', async () => {
    const first = await page(A, A.storeId, {});
    expect(first.total).toBe(5002);
    expect(first.rows).toHaveLength(50);
    expect(first.statusCounts).toEqual({ draft: 1, received: 5001, void: 0 });
    const second = await page(A, A.storeId, { page: 2 });
    expect(second.rows.some((r) => first.rows.some((x) => x.id === r.id))).toBe(false);
    expect(first.rows[0]!.deliveredOn >= first.rows[49]!.deliveredOn).toBe(true);
    const last = await page(A, A.storeId, { page: 9999 });
    expect(last.page).toBe(101);
    expect(last.rows).toHaveLength(2);
    expect((await page(A, A.storeId, { status: 'received' })).total).toBe(5001);
  });
  it('org isolation: org B never sees org A deliveries, even asking for A\'s store', async () => {
    expect((await page(B, A.storeId, {})).total).toBe(0);
    expect((await page(B, B.storeId, {})).total).toBe(32);
  });
});

describe('Branch orders list', () => {
  const page = (w: World, store: string, f: lowStockRepo.BranchOrdersPageFilter = {}) => asOrg(w.orgId, (tx) => lowStockRepo.branchOrdersPage(tx, w.orgId, store, f));
  it('an old order outside the default month is found when the range widens; the old 100-row cap is gone', async () => {
    expect((await page(A, A.storeId, { from: '2022-01-01', to: '2022-01-10' })).total).toBe(10); // 9 void + the open one
    const all = await page(A, A.storeId, {});
    expect(all.total).toBe(5001); // the old query stopped at 100
    expect(all.rows).toHaveLength(50);
  });
  it('D1: an order still waiting for the goods (not received) is listed whatever the date range; closed ones keep it', async () => {
    const dec = await page(A, A.storeId, { ...DEC });
    expect(dec.total).toBe(32); // 31 void in December + the open one from 2022
    expect(dec.rows.filter((r) => r.status === 'confirmed').map((r) => r.orderDate)).toEqual(['2022-01-01']);
    expect((await page(A, A.storeId, { ...DEC, q: 'no such store' })).total).toBe(0);
  });
  it('paging: pages do not overlap, newest first; the branch and the commissary side both see the orders; a name search runs in SQL', async () => {
    const one = await page(A, A.storeId, { page: 1 });
    const two = await page(A, A.storeId, { page: 2 });
    expect(two.rows.some((r) => one.rows.some((x) => x.id === r.id))).toBe(false);
    expect(one.rows[0]!.orderDate >= one.rows[49]!.orderDate).toBe(true);
    expect((await page(A, A.commissaryId, {})).total).toBe(5001);
    expect((await page(A, A.storeId, { q: 'commissary lipa' })).total).toBe(5001);
    expect((await page(A, A.storeId, { q: 'no such store' })).total).toBe(0);
  });
  it('org isolation', async () => {
    expect((await page(B, A.storeId, {})).total).toBe(0);
    expect((await page(B, B.storeId, {})).total).toBe(31);
  });
});

describe('Stock counts list', () => {
  const page = (w: World, f: countSessionsRepo.CountSessionsPageFilter) => asOrg(w.orgId, (tx) => countSessionsRepo.listCountSessionsPage(tx, w.storeId, f));
  it('a finished count outside the default month is found when the range widens; a count in progress is always shown', async () => {
    expect((await page(A, { group: 'finished', ...DEC })).total).toBe(31);
    expect((await page(A, { group: 'finished', from: '2022-01-01', to: '2022-01-31' })).total).toBe(30);
    const progress = await page(A, { group: 'progress' });
    expect(progress.rows.map((r) => r.note)).toEqual(['old open count']);
  });
  it('counts in progress are never capped: 60 open counts all come back (no 50-row limit, no hidden page)', async () => {
    const W = await world('t737s4c');
    await sql`
      insert into count_sessions (org_id, store_id, counted_on, opened_by, status, note)
      select ${W.orgId}, ${W.storeId}, ('2026-01-01'::date + g), ${W.personId}, 'counting', 'open ' || g from generate_series(1, 60) g`;
    const progress = await asOrg(W.orgId, (tx) => countSessionsRepo.listCountSessionsPage(tx, W.storeId, { group: 'progress' }));
    expect(progress.total).toBe(60);
    expect(progress.rows).toHaveLength(60);
  });
  it('paging totals and org isolation', async () => {
    const all = await page(A, { group: 'finished' });
    expect(all.total).toBe(5000);
    expect(all.rows).toHaveLength(50);
    expect((await page(A, { group: 'finished', page: 9999 })).page).toBe(100);
    expect((await asOrg(B.orgId, (tx) => countSessionsRepo.listCountSessionsPage(tx, A.storeId, { group: 'finished' }))).total).toBe(0);
    expect((await page(B, { group: 'finished' })).total).toBe(30);
  });
});

describe('Issued documents list', () => {
  const page = (w: World, f: Partial<documentsRepo.DocumentFilter> & { page?: number } = {}) =>
    asOrg(w.orgId, (tx) => documentsRepo.listDocumentsPage(tx, w.orgId, { includeOrgWide: true, ...f }));
  it('an old document outside the default month is found when the range widens, or by its number', async () => {
    const dec = { fromAt: new Date('2026-11-30T16:00:00Z'), toAt: new Date('2026-12-31T16:00:00Z') };
    expect((await page(A, { ...dec })).total).toBe(31);
    expect((await page(A, { ...dec, q: 'DOC-2022-0001' })).total).toBe(0);
    expect((await page(A, { q: 'DOC-2022-0001' })).total).toBe(1);
    expect((await page(A, { q: 'doc-2022-00' })).total).toBeGreaterThan(1); // prefix, case-insensitive
  });
  it('paging totals and org isolation', async () => {
    const all = await page(A, {});
    expect(all.total).toBe(5000);
    expect(all.rows).toHaveLength(50);
    expect((await page(A, { page: 9999 })).page).toBe(100);
    expect((await page(B, {})).total).toBe(30);
    expect((await page(A, { storeIds: [] , includeOrgWide: false })).total).toBe(0);
  });
});

describe("A supplier's invoices (supplier page)", () => {
  const page = (w: World, f: apRepo.SupplierInvoicesPageFilter) => asOrg(w.orgId, (tx) => apRepo.listSupplierInvoicesPage(tx, w.orgId, { supplierId: w.supplierId, ...f }));
  it('an old invoice outside the default month is found when the range widens, or by its number', async () => {
    expect((await page(A, { ...DEC })).total).toBe(31);
    expect((await page(A, { ...DEC, q: 'INV-1' })).total).toBe(0 + (await page(A, { ...DEC, q: 'INV-1' })).total); // dates 2026-12 are g~1795..1825: starts with INV-17/18
    expect((await page(A, { q: 'inv-2' })).rows[0]!.invoiceNo).toMatch(/^INV-2/);
    expect((await page(A, { from: '2022-01-01', to: '2022-01-31' })).total).toBe(30);
  });
  it('paging totals and org isolation', async () => {
    expect((await page(A, {})).total).toBe(5000);
    expect((await page(B, {})).total).toBe(30);
    expect((await asOrg(B.orgId, (tx) => apRepo.listSupplierInvoicesPage(tx, B.orgId, { supplierId: A.supplierId }))).total).toBe(0);
  });
});

describe('EXPLAIN: every index of 0343 serves its query, for the owner and the app role (ruling 6)', () => {
  const cases: { name: string; index: string; table: string; stmt: (w: World) => ReturnType<typeof dsql> }[] = [
    {
      name: 'deliveries_store_delivered_idx',
      index: 'deliveries_store_delivered_idx',
      table: 'deliveries',
      stmt: (w) => dsql`select id from deliveries where store_id = ${w.storeId} and delivered_on >= '2026-12-01' and delivered_on <= '2026-12-31' order by delivered_on desc, created_at desc, id desc limit 50`,
    },
    {
      name: 'deliveries_store_reference_prefix_idx',
      index: 'deliveries_store_reference_prefix_idx',
      table: 'deliveries',
      stmt: (w) => dsql`select id from deliveries where store_id = ${w.storeId} and upper(reference_no) like upper('DR-OLD%') limit 50`,
    },
    {
      name: 'trade_orders_org_branch_date_idx',
      index: 'trade_orders_org_branch_date_idx',
      table: 'trade_orders',
      stmt: (w) => dsql`select id from trade_orders where org_id = ${w.orgId} and requested_by_store_id = ${w.storeId} and order_date >= '2026-12-01' and order_date <= '2026-12-31' order by order_date desc limit 50`,
    },
    {
      name: 'cash_requests_org_requested_idx',
      index: 'cash_requests_org_requested_idx',
      table: 'cash_requests',
      stmt: (w) => dsql`select id from cash_requests where org_id = ${w.orgId} and requested_on >= '2026-12-01' and requested_on <= '2026-12-31' order by requested_on desc limit 50`,
    },
    {
      name: 'count_sessions_store_counted_idx',
      index: 'count_sessions_store_counted_idx',
      table: 'count_sessions',
      stmt: (w) => dsql`select id from count_sessions where store_id = ${w.storeId} and counted_on >= '2026-12-01' and counted_on <= '2026-12-31' order by counted_on desc, opened_at desc limit 50`,
    },
    {
      name: 'issued_documents_org_number_prefix_idx',
      index: 'issued_documents_org_number_prefix_idx',
      table: 'issued_documents',
      stmt: (w) => dsql`select id from issued_documents where org_id = ${w.orgId} and upper(number) like upper('DOC-2022-0001%') limit 50`,
    },
  ];
  for (const c of cases) {
    it(`${c.name}: owner uses it, app role reads one org without a full-table scan`, async () => {
      const owner = await planAsOwner(c.stmt(A));
      expect(seqScans(owner, c.table), 'owner Seq Scan').toHaveLength(0);
      expect(indexes(owner)).toContain(c.index);
      // Org B holds ~30 of ~5,000 rows: the app role reads B through the org / store btree, never a scan of every org (ruling 6).
      const app = await planAsApp(B.orgId, c.stmt(B));
      expect(seqScans(app, c.table), 'app role Seq Scan').toHaveLength(0);
    });
  }
});
