import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { seedChartOfAccounts } from '../../seed/chart-of-accounts';

/**
 * T-737 S2 - customers, suppliers, hire search, supplier invoices, payments, expenses and the "Variation of" picker page and search in the
 * database, and every search is served by the index built for it. Spec: docs/tasks/737-server-side-list-search.md. Real PostgreSQL, never a mock.
 *
 *   FINDS OLD    - a dated list opens on the current month; the same record outside it is found once the range is widened (and never hidden by a cap).
 *   LOOKUPS      - invoice-no / payment-reference prefix (any case, % and _ literal), name / contact / TIN, particulars text.
 *   PAGING       - totals right, pages do not overlap, a page past the end is the last page.
 *   TENANCY      - org A never sees org B.
 *   EXPLAIN      - per new index, per role (spec ruling 6, no LEAKPROOF): the TABLE OWNER uses the named index with no Seq Scan on a 6,000-row org; the
 *                  APP ROLE under RLS reads the small org through an index, with no Seq Scan across the other org's rows.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import {
  apRepo,
  closeDb,
  customersRepo,
  expensesRepo,
  itemsRepo,
  personsRepo,
  transaction,
  APP_ROLE,
  type Tx,
} from '@shareat/db';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;
const BULK = 6000;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

interface World {
  orgId: string;
  personId: string;
  storeId: string;
  storeId2: string;
  supplierId: string;
  moneyAccountId: string;
  categoryId: string;
}

async function world(hint: string): Promise<World> {
  const code = uid(hint);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const mk = async (name: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${name}) returning id`;
    return s!.id;
  };
  const storeId = await mk('Lipa Branch');
  const storeId2 = await mk('Malvar Branch');
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${orgId}, 'Base Supplier', ${p!.id}) returning id`;
  const [ma] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian, is_active)
    values (${orgId}, ${storeId}, 'Office safe', 'cash', '1110', 'office', true) returning id`;
  const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category) values (${orgId}, 'OPEX', 'Utilities') returning id`;
  return { orgId, personId: p!.id, storeId, storeId2, supplierId: sup!.id, moneyAccountId: ma!.id, categoryId: cat!.id };
}

/** A pg EXPLAIN (FORMAT JSON) plan flattened to its nodes. */
type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: PlanNode[] };
const nodes = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(nodes)];
/** The plan as the app role under RLS (what production runs). */
async function planAsApp(orgId: string, statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const rows = (await asOrg(orgId, (tx) => tx.execute(dsql`explain (format json) ${statement}`))) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return nodes(rows[0]!['QUERY PLAN'][0]!.Plan);
}
/** The plan as the table owner (RLS bypassed): what the index definitions and the query shape can achieve. */
async function planAsOwner(statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const q = new PgDialect().sqlToQuery(statement);
  const rows = (await sql.unsafe('explain (format json) ' + q.sql, q.params as never[])) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return nodes(rows[0]!['QUERY PLAN'][0]!.Plan);
}
const shape = (ns: PlanNode[]) => JSON.stringify(ns.map((n) => `${n['Node Type']}:${n['Index Name'] ?? n['Relation Name'] ?? ''}`));
const usesIndex = (ns: PlanNode[], index: string) => ns.some((n) => n['Index Name'] === index);
const usesAnyIndex = (ns: PlanNode[]) => ns.some((n) => n['Index Name'] !== undefined);
const seqScansOf = (ns: PlanNode[], table: string) => ns.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === table);

let A: World; // the small org: the data the behaviour tests read, and the org the app role is planned for
let B: World; // the bulk org: 6,000 rows per table, so an index is worth using

beforeAll(async () => {
  A = await world('t737s2a');
  B = await world('t737s2b');
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

const registerOf = (w: World, filter: customersRepo.RegisterFilter, storeIds: readonly string[] = [w.storeId]) =>
  asOrg(w.orgId, (tx) => customersRepo.listRegisterPage(tx, w.orgId, storeIds, filter));

// =================================================================================================
// CUSTOMERS
// =================================================================================================
describe('customers register: search, status, sort and paging in SQL', () => {
  let heavy: string;
  let light: string;

  beforeAll(async () => {
    for (const [w, n] of [[A, 300], [B, BULK]] as const) {
      await sql`
        insert into customers (org_id, name, contact_no, created_by)
        select ${w.orgId}, 'Customer ' || lpad(g::text, 5, '0') || ' ' || md5(g::text), '0917' || lpad(g::text, 7, '0'), ${w.personId}
        from generate_series(1, ${n}) g`;
      await sql`
        insert into customers (org_id, name, contact_no, created_by) values
          (${w.orgId}, 'Reyes Trading', '0917-123-4567', ${w.personId}),
          (${w.orgId}, 'Old Customer % Co', null, ${w.personId}),
          (${w.orgId}, 'Zzneedle Foods', '0999000111', ${w.personId})`;
    }
    // five retired, and orders for two customers (the sort needs something to sort on)
    await sql`update customers set status = 'inactive' where org_id = ${A.orgId} and name like 'Customer 0000%' and name < 'Customer 00006'`;
    const [h] = await sql<{ id: string }[]>`select id from customers where org_id = ${A.orgId} and name = 'Reyes Trading'`;
    const [l] = await sql<{ id: string }[]>`select id from customers where org_id = ${A.orgId} and name = 'Zzneedle Foods'`;
    heavy = h!.id;
    light = l!.id;
    await sql`
      insert into trade_orders (org_id, store_id, customer_id, order_date, total_amount, created_by)
      select ${A.orgId}, ${A.storeId}, ${heavy}, date '2026-12-01' - g, 100, ${A.personId} from generate_series(1, 3) g`;
    await sql`insert into trade_orders (org_id, store_id, customer_id, order_date, total_amount, created_by) values (${A.orgId}, ${A.storeId}, ${light}, '2026-01-05', 50, ${A.personId})`;
    await sql`vacuum analyze customers`;
  });

  it('counts the status chips whatever the search says, and the status chip narrows the page', async () => {
    const all = await registerOf(A, { status: 'all' });
    expect(all.counts).toEqual({ active: 298, retired: 5, all: 303 });
    expect((await registerOf(A, { status: 'retired' })).total).toBe(5);
    const active = await registerOf(A, { q: 'reyes' });
    expect(active.total).toBe(1);
    expect(active.counts.all).toBe(303);
  });

  it('searches name and contact number, every word in any order; the contact number is typed as printed', async () => {
    expect((await registerOf(A, { q: 'trading reyes' })).rows.map((r) => r.name)).toEqual(['Reyes Trading']);
    expect((await registerOf(A, { q: '0917-123' })).rows.map((r) => r.name)).toEqual(['Reyes Trading']);
    expect((await registerOf(A, { q: 'reyes nonesuch' })).total).toBe(0);
  });

  it('a LIKE wildcard typed in the box is literal text', async () => {
    expect((await registerOf(A, { q: '%' })).rows.map((r) => r.name)).toEqual(['Old Customer % Co']);
    expect((await registerOf(A, { q: 'Customer_0' })).total).toBe(0);
  });

  it('pages 50 at a time with no overlap; a page past the end is the last page', async () => {
    const seen = new Set<string>();
    for (let page = 1; page <= 6; page++) {
      const r = await registerOf(A, { page });
      expect(r.total).toBe(298);
      expect(r.pageSize).toBe(50);
      expect(r.rows.length).toBe(page < 6 ? 50 : 48);
      for (const row of r.rows) seen.add(row.id);
    }
    expect(seen.size).toBe(298);
    expect((await registerOf(A, { page: 99 })).page).toBe(6);
  });

  it('sorts by orders and by last order across the whole register, not just the page shown', async () => {
    const byOrders = await registerOf(A, { sort: 'orders' });
    expect(byOrders.rows.slice(0, 2).map((r) => [r.name, r.orderCount])).toEqual([['Reyes Trading', 3], ['Zzneedle Foods', 1]]);
    const byLast = await registerOf(A, { sort: 'last_order' });
    expect(byLast.rows.slice(0, 2).map((r) => [r.name, r.lastOrderDate])).toEqual([['Reyes Trading', '2026-11-30'], ['Zzneedle Foods', '2026-01-05']]);
    // a customer with no order is last; page 6 holds only customers with no order
    expect((await registerOf(A, { sort: 'last_order', page: 6 })).rows.every((r) => r.lastOrderDate === null)).toBe(true);
    const byName = (await registerOf(A, { sort: 'name' })).rows.map((r) => r.name.toLowerCase());
    expect(byName).toEqual([...byName].sort());
    expect((await registerOf(A, { sort: 'newest' })).rows.length).toBe(50);
    expect((await registerOf(A, { sort: 'owed' })).rows.length).toBe(50); // the order itself is proved with real balances in the owed-sort block below
  });

  it('only the stores the viewer holds count: orders at another store do not', async () => {
    const other = await registerOf(A, { sort: 'orders' }, [A.storeId2]);
    expect(other.rows[0]!.orderCount).toBe(0);
  });

  it('org A never sees org B', async () => {
    const a = await registerOf(A, { q: 'zzneedle' });
    const b = await registerOf(B, { q: 'zzneedle' });
    expect([a.total, b.total]).toEqual([1, 1]);
    expect(a.rows[0]!.orgId).toBe(A.orgId);
    expect(b.rows[0]!.orgId).toBe(B.orgId);
    expect((await registerOf(B, {})).total).toBe(BULK + 3);
  });

  it('EXPLAIN (owner, bulk org): name AND contact searches use their trigram indexes, no Seq Scan', async () => {
    const ns = await planAsOwner(dsql`select c.id from customers c where c.org_id = ${B.orgId} and ${customersRepo.registerMatched({ q: 'zzneedle', status: 'all' })}`);
    expect(usesIndex(ns, 'customers_name_trgm_idx'), shape(ns)).toBe(true);
    expect(usesIndex(ns, 'customers_contact_trgm_idx'), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'customers'), shape(ns)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): reads the org through an index, no Seq Scan on customers', async () => {
    const ns = await planAsApp(A.orgId, dsql`select c.id from customers c where c.org_id = ${A.orgId} and ${customersRepo.registerMatched({ q: 'zzneedle', status: 'all' })}`);
    expect(usesAnyIndex(ns), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'customers'), shape(ns)).toEqual([]);
  });
});

describe('customers register: the owed sort puts the biggest balance first', () => {
  let C: World;
  const names = ['Owed Big', 'Owed Mid', 'Owed Small', 'Owed Other Store', 'Owed Settled', 'Owed Nothing', 'Owed Credit']; // added in this order

  /** One posted entry: debit the customer's receivable (1210) at `storeId`, credit cash; `credit` > 0 adds a collection leg that reduces it. */
  async function owe(customerId: string, storeId: string, debit: string, credit = '0') {
    const [ar] = await sql<{ id: string }[]>`select id from accounts where org_id = ${C.orgId} and code = '1210'`;
    const [cash] = await sql<{ id: string }[]>`select id from accounts where org_id = ${C.orgId} and code = '1110'`;
    const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${C.orgId}`;
    await sql.begin(async (trx) => {
      const [e] = await trx<{ id: string }[]>`
        insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status, posted_at)
        values (${C.orgId}, '2026-12-02', ${period!.id}, 'test', ${uid('owed')}, 'draft', null) returning id`;
      await trx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
                values (${e!.id}, 1, ${ar!.id}, ${storeId}, ${debit}, 0, 'customer', ${customerId}),
                       (${e!.id}, 2, ${cash!.id}, ${storeId}, 0, ${debit}, null, null)`;
      await trx`update journal_entries set status = 'posted', posted_at = now() where id = ${e!.id}`;
      if (credit !== '0') {
        const [c] = await trx<{ id: string }[]>`
          insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status, posted_at)
          values (${C.orgId}, '2026-12-03', ${period!.id}, 'test', ${uid('paid')}, 'draft', null) returning id`;
        await trx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
                  values (${c!.id}, 1, ${cash!.id}, ${storeId}, ${credit}, 0, null, null),
                         (${c!.id}, 2, ${ar!.id}, ${storeId}, 0, ${credit}, 'customer', ${customerId})`;
        await trx`update journal_entries set status = 'posted', posted_at = now() where id = ${c!.id}`;
      }
    });
  }

  beforeAll(async () => {
    C = await world('t737s2c');
    await seedChartOfAccounts(sql, C.orgId);
    await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${C.orgId}, '2026-12-01', '2026-12-31', 'open')`;
    const id: Record<string, string> = {};
    for (const n of names) {
      const [r] = await sql<{ id: string }[]>`insert into customers (org_id, name, created_by) values (${C.orgId}, ${n}, ${C.personId}) returning id`;
      id[n] = r!.id;
    }
    await owe(id['Owed Mid']!, C.storeId, '300');
    await owe(id['Owed Big']!, C.storeId, '1000');
    await owe(id['Owed Small']!, C.storeId, '50');
    await owe(id['Owed Other Store']!, C.storeId2, '9000'); // the biggest, but at a store the viewer does not hold
    await owe(id['Owed Settled']!, C.storeId, '700', '700'); // owed 700, paid 700: nothing left
    await owe(id['Owed Credit']!, C.storeId, '100', '150'); // paid 50 more than owed: a credit balance
  });

  it('orders by the money still owed, largest first, then by name; a settled customer and one owing at another store come after; a credit balance is last', async () => {
    const rows = (await registerOf(C, { sort: 'owed' })).rows.map((r) => [r.name, r.balance]);
    expect(rows).toEqual([
      ['Owed Big', '1000.00'],
      ['Owed Mid', '300.00'],
      ['Owed Small', '50.00'],
      ['Owed Nothing', '0.00'],
      ['Owed Other Store', '0.00'],
      ['Owed Settled', '0.00'],
      ['Owed Credit', '-50.00'],
    ]);
  });

  it('newest: the customer added last comes first (the old pure-sort test, now across the whole register)', async () => {
    expect((await registerOf(C, { sort: 'newest' })).rows.map((r) => r.name)).toEqual([...names].reverse());
  });

  it('name: A to Z ignoring case; orders: most first, and customers with the same count fall back to the name', async () => {
    expect((await registerOf(C, { sort: 'name' })).rows.map((r) => r.name)).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    const [big] = await sql<{ id: string }[]>`select id from customers where org_id = ${C.orgId} and name = 'Owed Big'`;
    const [small] = await sql<{ id: string }[]>`select id from customers where org_id = ${C.orgId} and name = 'Owed Small'`;
    const [mid] = await sql<{ id: string }[]>`select id from customers where org_id = ${C.orgId} and name = 'Owed Mid'`;
    for (const [customer, n] of [[big!.id, 2], [small!.id, 2], [mid!.id, 3]] as const) {
      await sql`
        insert into trade_orders (org_id, store_id, customer_id, order_date, total_amount, created_by)
        select ${C.orgId}, ${C.storeId}, ${customer}, date '2026-12-01' - g, 10, ${C.personId} from generate_series(1, ${n}) g`;
    }
    const byOrders = (await registerOf(C, { sort: 'orders' })).rows.map((r) => [r.name, r.orderCount]);
    expect(byOrders.slice(0, 3)).toEqual([['Owed Mid', 3], ['Owed Big', 2], ['Owed Small', 2]]); // the tie (2 and 2) falls back to the name
    expect(byOrders.slice(3).every(([, count]) => count === 0)).toBe(true);
  });

  it('counts the stores the viewer holds: with both stores the other-store debtor leads', async () => {
    const both = (await registerOf(C, { sort: 'owed' }, [C.storeId, C.storeId2])).rows.map((r) => [r.name, r.balance]);
    expect(both.slice(0, 2)).toEqual([['Owed Other Store', '9000.00'], ['Owed Big', '1000.00']]);
  });
});

// =================================================================================================
// SUPPLIERS
// =================================================================================================
describe('suppliers register: name, contact and TIN in SQL', () => {
  const list = (w: World, filter: apRepo.SuppliersPageFilter) => asOrg(w.orgId, (tx) => apRepo.listSuppliersPage(tx, w.orgId, filter));

  beforeAll(async () => {
    for (const [w, n] of [[A, 130], [B, BULK]] as const) {
      await sql`
        insert into suppliers (org_id, name, contact_no, created_by)
        select ${w.orgId}, 'Supplier ' || lpad(g::text, 5, '0') || ' ' || md5(g::text), '0918' || lpad(g::text, 7, '0'), ${w.personId} from generate_series(1, ${n}) g`;
      await sql`
        insert into suppliers (org_id, name, contact_no, tin, created_by) values
          (${w.orgId}, 'Fleetwide Trading', '0917-555-0100', '123-456-789-000', ${w.personId}),
          (${w.orgId}, 'Zzneedle Meats', null, '999-888-777-000', ${w.personId})`;
      await sql`insert into suppliers (org_id, name, status, created_by) values (${w.orgId}, 'Closed Supply Co', 'inactive', ${w.personId})`;
    }
    await sql`vacuum analyze suppliers`;
  });

  it('finds by name words, by part of the contact number, and by the TIN typed whole', async () => {
    expect((await list(A, { q: 'trading fleet' })).rows.map((r) => r.name)).toEqual(['Fleetwide Trading']);
    expect((await list(A, { q: '555-0100' })).rows.map((r) => r.name)).toEqual(['Fleetwide Trading']);
    expect((await list(A, { q: '123-456-789-000' })).rows.map((r) => r.name)).toEqual(['Fleetwide Trading']);
    // spaces, dashes and case do not matter on either side
    expect((await list(A, { q: '123456789000' })).rows.map((r) => r.name)).toEqual(['Fleetwide Trading']);
    expect((await list(A, { q: ' 123 456 789 000 ' })).rows.map((r) => r.name)).toEqual(['Fleetwide Trading']);
    // a TIN is exact: half of it finds nothing
    expect((await list(A, { q: '123-456' })).total).toBe(0);
  });

  it('hides inactive suppliers unless asked, and says how many there are', async () => {
    const live = await list(A, {});
    expect(live.total).toBe(130 + 2 + 1); // + the base supplier of the world
    expect(live.inactiveCount).toBe(1);
    expect((await list(A, { includeInactive: true })).total).toBe(live.total + 1);
    expect((await list(A, { q: 'closed supply' })).total).toBe(0);
    expect((await list(A, { q: 'closed supply', includeInactive: true })).total).toBe(1);
  });

  it('pages 50 at a time; wildcards are literal; org A never sees org B', async () => {
    const p3 = await list(A, { page: 3 });
    expect(p3.rows.length).toBe(33);
    expect(p3.page).toBe(3);
    expect((await list(A, { page: 99 })).page).toBe(3);
    expect((await list(A, { q: '%' })).total).toBe(0);
    const a = await list(A, { q: 'zzneedle' });
    const b = await list(B, { q: 'zzneedle' });
    expect([a.total, b.total]).toEqual([1, 1]);
    expect(a.rows[0]!.id).not.toBe(b.rows[0]!.id);
  });

  it('EXPLAIN (owner, bulk org): name, contact and TIN searches use their indexes, no Seq Scan', async () => {
    const ns = await planAsOwner(dsql`select * from suppliers where ${apRepo.suppliersWhere(B.orgId, { q: 'zzneedle' })}`);
    expect(usesIndex(ns, 'suppliers_name_trgm_idx'), shape(ns)).toBe(true);
    expect(usesIndex(ns, 'suppliers_contact_trgm_idx'), shape(ns)).toBe(true);
    expect(usesIndex(ns, 'suppliers_org_tin_idx'), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'suppliers'), shape(ns)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): reads the org through an index, no Seq Scan', async () => {
    const ns = await planAsApp(A.orgId, dsql`select * from suppliers where ${apRepo.suppliersWhere(A.orgId, { q: 'zzneedle' })}`);
    expect(usesAnyIndex(ns), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'suppliers'), shape(ns)).toEqual([]);
  });
});

// =================================================================================================
// PERSONS (the hire search)
// =================================================================================================
describe('hire search: every word in the display name or the name parts', () => {
  const find = (w: World, query: string, limit?: number) => asOrg(w.orgId, (tx) => personsRepo.searchPersons(tx, { orgId: w.orgId, query, ...(limit ? { limit } : {}) }));

  beforeAll(async () => {
    for (const [w, n] of [[A, 200], [B, BULK]] as const) {
      await sql`
        insert into persons (org_id, display_name)
        select ${w.orgId}, 'Person ' || lpad(g::text, 5, '0') || ' ' || md5(g::text) from generate_series(1, ${n}) g`;
      await sql`
        insert into persons (org_id, display_name, last_name, first_name, middle_name) values
          (${w.orgId}, 'Zzneedle, Maria D.', 'Zzneedle', 'Maria', 'Dela Cruz'),
          (${w.orgId}, 'Santos, Jose', 'Santos', 'Jose', null)`;
      await sql`insert into persons (org_id, display_name, kind) values (${w.orgId}, 'Zzneedle terminal', 'terminal')`;
    }
    await sql`vacuum analyze persons`;
  });

  it('finds by display name words and by the name parts, in any order', async () => {
    expect((await find(A, 'zzneedle maria')).map((p) => p.displayName)).toEqual(['Zzneedle, Maria D.']);
    expect((await find(A, 'cruz zzneedle')).map((p) => p.displayName)).toEqual(['Zzneedle, Maria D.']); // the middle name is a part, not in "Maria D."
    expect((await find(A, 'JOSE')).map((p) => p.displayName)).toEqual(['Santos, Jose']);
  });

  it('never offers a terminal, never crosses orgs, treats % as text, and an empty query is everyone up to the limit', async () => {
    expect((await find(A, 'terminal')).length).toBe(0);
    expect((await find(A, '%')).length).toBe(0);
    expect((await find(A, '', 20)).length).toBe(20);
    const b = await find(B, 'zzneedle');
    expect(b.length).toBe(1);
    expect(b[0]!.orgId).toBe(B.orgId);
  });

  it('EXPLAIN (owner, bulk org): the display-name and name-parts indexes serve it, no Seq Scan', async () => {
    const ns = await planAsOwner(dsql`select id from persons where ${personsRepo.personsSearchWhere(B.orgId, 'zzneedle')}`);
    expect(usesIndex(ns, 'persons_display_name_trgm_idx'), shape(ns)).toBe(true);
    expect(usesIndex(ns, 'persons_full_name_trgm_idx'), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'persons'), shape(ns)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): reads the org through an index, no Seq Scan', async () => {
    const ns = await planAsApp(A.orgId, dsql`select id from persons where ${personsRepo.personsSearchWhere(A.orgId, 'zzneedle')}`);
    expect(usesAnyIndex(ns), shape(ns)).toBe(true);
    expect(seqScansOf(ns, 'persons'), shape(ns)).toEqual([]);
  });
});

// =================================================================================================
// SUPPLIER INVOICES, PAYMENTS, EXPENSES (dated lists)
// =================================================================================================
const TODAY_MONTH = { from: '2026-12-01', to: '2026-12-31' };

describe('supplier invoices: supplier, status, date range and invoice-number prefix in SQL', () => {
  const page = (w: World, filter: apRepo.SupplierInvoicesPageFilter) => asOrg(w.orgId, (tx) => apRepo.listSupplierInvoicesPage(tx, w.orgId, filter));
  let sup2: string;

  beforeAll(async () => {
    const [s2] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${A.orgId}, 'Second Supplier', ${A.personId}) returning id`;
    sup2 = s2!.id;
    // A: 120 pending invoices in December, spread over two suppliers; one OLD (March); a voided one; one at the other store; wildcard numbers
    await sql`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_no, invoice_date, total_amount, created_by)
      select ${A.orgId}, ${A.storeId}, case when g % 2 = 0 then ${A.supplierId}::uuid else ${sup2}::uuid end, 'INV-' || lpad(g::text, 5, '0'), date '2026-12-01' + (g % 28), 100 + g, ${A.personId}
      from generate_series(1, 120) g`;
    await sql`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_no, invoice_date, total_amount, created_by) values
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, 'OLD-7781', '2026-03-04', 500, ${A.personId}),
        (${A.orgId}, ${A.storeId2}, ${A.supplierId}, 'OTHER-STORE-1', '2026-12-10', 500, ${A.personId}),
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, 'AB%C-1', '2026-12-11', 500, ${A.personId}),
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, 'ABXC-1', '2026-12-11', 500, ${A.personId}),
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, null, '2026-12-12', 500, ${A.personId})`;
    await sql`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_no, invoice_date, total_amount, status, voided_by, voided_at, void_reason, created_by)
      values (${A.orgId}, ${A.storeId}, ${A.supplierId}, 'VOID-1', '2026-12-05', 500, 'voided', ${A.personId}, now(), 'typo', ${A.personId})`;
    // B: bulk, two years of invoices over 60 suppliers
    const ids = (await sql<{ id: string }[]>`
      insert into suppliers (org_id, name, created_by) select ${B.orgId}, 'Bulk Supplier ' || g, ${B.personId} from generate_series(1, 60) g returning id`).map((r) => r.id);
    await sql`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_no, invoice_date, total_amount, created_by)
      select ${B.orgId}, ${B.storeId}, (${sql.array(ids)}::uuid[])[1 + g % 60], 'BULK-' || lpad(g::text, 6, '0'), date '2025-01-01' + (g % 700), 100, ${B.personId}
      from generate_series(1, ${BULK}) g`;
    await sql`vacuum analyze supplier_invoices`;
  });

  it('opens on the month: the old invoice is outside it, and found once the range is widened or the number is looked up', async () => {
    const dec = await page(A, { ...TODAY_MONTH });
    expect(dec.rows.some((r) => r.invoiceNo === 'OLD-7781')).toBe(false);
    expect(dec.total).toBe(120 + 1 + 2 + 1 + 1); // 120 + other store + two wildcard + no-number + voided
    expect((await page(A, { from: '2026-03-01', to: '2026-03-31' })).rows.map((r) => r.invoiceNo)).toEqual(['OLD-7781']);
    expect((await page(A, {})).total).toBe(dec.total + 1); // no range = every month
    expect((await page(A, { q: 'old-77' })).rows.map((r) => r.invoiceNo)).toEqual(['OLD-7781']);
  });

  it('the number lookup is a prefix, any case, with % and _ taken literally', async () => {
    expect((await page(A, { q: 'inv-0001' })).total).toBe(10); // INV-00010 .. INV-00019, INV-00100 .. 109 are not a prefix match
    expect((await page(A, { q: 'NV-0001' })).total).toBe(0); // the middle of a number is not the start
    expect((await page(A, { q: 'AB%' })).rows.map((r) => r.invoiceNo)).toEqual(['AB%C-1']);
    expect((await page(A, { q: 'AB_C' })).total).toBe(0);
  });

  it('narrows by supplier, by status, and by the viewer stores', async () => {
    expect((await page(A, { ...TODAY_MONTH, supplierId: sup2 })).total).toBe(60);
    expect((await page(A, { status: 'voided' })).rows.map((r) => r.invoiceNo)).toEqual(['VOID-1']);
    expect((await page(A, { ...TODAY_MONTH, storeIds: [A.storeId2] })).rows.map((r) => r.invoiceNo)).toEqual(['OTHER-STORE-1']);
    expect((await page(A, { storeIds: [] })).total).toBe(0);
    const pending = await asOrg(A.orgId, (tx) => apRepo.countSupplierInvoices(tx, A.orgId, { status: 'pending' }));
    expect(pending).toBe(120 + 1 + 1 + 2 + 1); // every pending invoice of any month, not the page
  });

  it('pages 50 at a time, newest first, no overlap, a page past the end is the last page', async () => {
    const seen = new Set<string>();
    let previous = '9999-12-31';
    for (let p = 1; p <= 3; p++) {
      const r = await page(A, { ...TODAY_MONTH, page: p });
      expect(r.rows.length).toBe(p < 3 ? 50 : r.total - 100);
      for (const row of r.rows) {
        expect(row.invoiceDate <= previous).toBe(true);
        previous = row.invoiceDate;
        seen.add(row.id);
      }
    }
    expect(seen.size).toBe(125);
    expect((await page(A, { ...TODAY_MONTH, page: 99 })).page).toBe(3);
  });

  it('org A never sees org B', async () => {
    expect((await page(A, { q: 'BULK-' })).total).toBe(0);
    expect((await page(B, { q: 'BULK-000001' })).total).toBe(1);
    expect((await page(B, {})).total).toBe(BULK);
  });

  it('EXPLAIN (owner, bulk org): date range, supplier + range and number prefix each use their index, no Seq Scan', async () => {
    const [sup] = await sql<{ id: string }[]>`select supplier_id as id from supplier_invoices where org_id = ${B.orgId} limit 1`;
    const range = await planAsOwner(dsql`select * from supplier_invoices where ${apRepo.supplierInvoicesWhere(B.orgId, { from: '2026-12-01', to: '2026-12-07' })}`);
    expect(usesIndex(range, 'supplier_invoices_org_date_idx'), shape(range)).toBe(true);
    expect(seqScansOf(range, 'supplier_invoices'), shape(range)).toEqual([]);
    const bySupplier = await planAsOwner(dsql`select * from supplier_invoices where ${apRepo.supplierInvoicesWhere(B.orgId, { supplierId: sup!.id, from: '2025-06-01', to: '2025-06-30' })}`);
    expect(usesIndex(bySupplier, 'supplier_invoices_org_supplier_date_idx'), shape(bySupplier)).toBe(true);
    const prefix = await planAsOwner(dsql`select * from supplier_invoices where ${apRepo.supplierInvoicesWhere(B.orgId, { q: 'BULK-00312' })}`);
    expect(usesIndex(prefix, 'supplier_invoices_invoice_no_prefix_idx'), shape(prefix)).toBe(true);
    expect(seqScansOf(prefix, 'supplier_invoices'), shape(prefix)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): every shape reads the org through an index, no Seq Scan across the other org', async () => {
    for (const filter of [{ from: '2026-12-01', to: '2026-12-07' }, { q: 'OLD-77' }, { supplierId: sup2, from: '2026-12-01', to: '2026-12-31' }] as const) {
      const ns = await planAsApp(A.orgId, dsql`select * from supplier_invoices where ${apRepo.supplierInvoicesWhere(A.orgId, filter)}`);
      expect(usesAnyIndex(ns), shape(ns)).toBe(true);
      expect(seqScansOf(ns, 'supplier_invoices'), shape(ns)).toEqual([]);
    }
  });
});

describe('supplier payments: supplier, date range and reference prefix in SQL', () => {
  let bulkSupplier: string[];
  const page = (w: World, filter: apRepo.ApPaymentsPageFilter) => asOrg(w.orgId, (tx) => apRepo.listApPaymentsPage(tx, w.orgId, filter));

  beforeAll(async () => {
    await sql`
      insert into ap_payments (org_id, store_id, supplier_id, business_date, amount, money_account_id, reference_no, created_by)
      select ${A.orgId}, ${A.storeId}, ${A.supplierId}, date '2026-12-01' + (g % 28), 100, ${A.moneyAccountId}, 'CHK-' || lpad(g::text, 4, '0'), ${A.personId}
      from generate_series(1, 120) g`;
    await sql`
      insert into ap_payments (org_id, store_id, supplier_id, business_date, amount, money_account_id, reference_no, created_by) values
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, '2026-02-03', 900, ${A.moneyAccountId}, 'WIRE-OLD-9', ${A.personId}),
        (${A.orgId}, ${A.storeId2}, ${A.supplierId}, '2026-12-03', 900, ${A.moneyAccountId}, 'PCT%-1', ${A.personId}),
        (${A.orgId}, ${A.storeId}, ${A.supplierId}, '2026-12-03', 900, ${A.moneyAccountId}, null, ${A.personId})`;
    bulkSupplier = (await sql<{ id: string }[]>`select id from suppliers where org_id = ${B.orgId} and name like 'Bulk Supplier %' order by name`).map((r) => r.id);
    await sql`
      insert into ap_payments (org_id, store_id, supplier_id, business_date, amount, money_account_id, reference_no, created_by)
      select ${B.orgId}, ${B.storeId}, (${sql.array(bulkSupplier)}::uuid[])[1 + g % 60], date '2025-01-01' + (g % 700), 100, ${B.moneyAccountId}, 'REF-' || lpad(g::text, 6, '0'), ${B.personId}
      from generate_series(1, ${BULK}) g`;
    await sql`vacuum analyze ap_payments`;
  });

  it('opens on the month; the old payment is found by widening the range or by its reference', async () => {
    const dec = await page(A, { ...TODAY_MONTH });
    expect(dec.total).toBe(122);
    expect(dec.rows.some((r) => r.referenceNo === 'WIRE-OLD-9')).toBe(false);
    expect((await page(A, { from: '2026-02-01', to: '2026-02-28' })).rows.map((r) => r.referenceNo)).toEqual(['WIRE-OLD-9']);
    expect((await page(A, { q: 'wire-old' })).rows.map((r) => r.referenceNo)).toEqual(['WIRE-OLD-9']);
    expect((await page(A, {})).total).toBe(123);
  });

  it('prefix only, % literal, supplier and store scope narrow, totals and paging are right', async () => {
    expect((await page(A, { q: 'chk-01' })).total).toBe(21); // CHK-0100 .. CHK-0120 (the 0010-0019 are not a prefix)
    expect((await page(A, { q: 'HK-01' })).total).toBe(0);
    expect((await page(A, { q: 'PCT%' })).total).toBe(1);
    expect((await page(A, { supplierId: A.supplierId, ...TODAY_MONTH })).total).toBe(122);
    expect((await page(A, { storeIds: [A.storeId2] })).total).toBe(1);
    const p3 = await page(A, { ...TODAY_MONTH, page: 3 });
    expect([p3.page, p3.rows.length]).toEqual([3, 22]);
  });

  it('org A never sees org B', async () => {
    expect((await page(A, { q: 'REF-' })).total).toBe(0);
    expect((await page(B, { q: 'REF-000001' })).total).toBe(1);
  });

  it('EXPLAIN (owner, bulk org): date range, supplier + range and reference prefix each use their index, no Seq Scan', async () => {
    const range = await planAsOwner(dsql`select * from ap_payments where ${apRepo.apPaymentsWhere(B.orgId, { from: '2026-12-01', to: '2026-12-07' })}`);
    expect(usesIndex(range, 'ap_payments_org_date_idx'), shape(range)).toBe(true);
    const bySupplier = await planAsOwner(dsql`select * from ap_payments where ${apRepo.apPaymentsWhere(B.orgId, { supplierId: bulkSupplier[7]!, from: '2025-06-01', to: '2025-06-07' })}`);
    expect(usesIndex(bySupplier, 'ap_payments_org_supplier_date_idx'), shape(bySupplier)).toBe(true);
    expect(seqScansOf(bySupplier, 'ap_payments'), shape(bySupplier)).toEqual([]);
    const prefix = await planAsOwner(dsql`select * from ap_payments where ${apRepo.apPaymentsWhere(B.orgId, { q: 'REF-00312' })}`);
    expect(usesIndex(prefix, 'ap_payments_reference_prefix_idx'), shape(prefix)).toBe(true);
    expect(seqScansOf(prefix, 'ap_payments'), shape(prefix)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): reads the org through an index, no Seq Scan', async () => {
    for (const filter of [{ from: '2026-12-01', to: '2026-12-07' }, { q: 'WIRE-OLD' }] as const) {
      const ns = await planAsApp(A.orgId, dsql`select * from ap_payments where ${apRepo.apPaymentsWhere(A.orgId, filter)}`);
      expect(usesAnyIndex(ns), shape(ns)).toBe(true);
      expect(seqScansOf(ns, 'ap_payments'), shape(ns)).toEqual([]);
    }
  });
});

describe('expenses: store, category, date range and particulars text in SQL', () => {
  const page = (w: World, filter: Omit<expensesRepo.ListExpensesInput, 'orgId'> & { page?: number }) =>
    asOrg(w.orgId, (tx) => expensesRepo.listExpensesPage(tx, { orgId: w.orgId, ...filter }));
  let cat2: string;
  let invoiceA: string;

  beforeAll(async () => {
    const [c2] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category) values (${A.orgId}, 'OPEX', 'Repairs') returning id`;
    cat2 = c2!.id;
    // a draft expense only needs its invoice to exist and have room: one big pending invoice per org (one for B per 50 expenses, so the capacity trigger stays cheap)
    const mkInvoice = async (w: World, n: number, storeId = w.storeId) => {
      const ids: string[] = [];
      for (let i = 0; i < n; i++) {
        const [r] = await sql<{ id: string }[]>`
          insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
          values (${w.orgId}, ${storeId}, ${w.supplierId}, '2026-12-01', 900000000, ${w.personId}) returning id`;
        ids.push(r!.id);
      }
      return ids;
    };
    invoiceA = (await mkInvoice(A, 1))[0]!;
    const invoiceA2 = (await mkInvoice(A, 1, A.storeId2))[0]!;
    const invoicesB = await mkInvoice(B, 60);
    await sql`
      insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, created_by)
      select ${A.orgId}, case when g % 5 = 0 then ${A.storeId2}::uuid else ${A.storeId}::uuid end, date '2026-12-01' + (g % 28), 10,
             case when g % 4 = 0 then ${cat2}::uuid else ${A.categoryId}::uuid end, ${A.supplierId}, case when g % 5 = 0 then ${invoiceA2}::uuid else ${invoiceA}::uuid end, 'Supplies run ' || g, ${A.personId}
      from generate_series(1, 150) g`;
    await sql`
      insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, created_by) values
        (${A.orgId}, ${A.storeId}, '2026-02-03', 4500, ${A.categoryId}, ${A.supplierId}, ${invoiceA}, 'Electric bill MERALCO February', ${A.personId}),
        (${A.orgId}, ${A.storeId}, '2026-12-09', 20, ${A.categoryId}, ${A.supplierId}, ${invoiceA}, '100% cotton rags', ${A.personId})`;
    await sql`
      insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, created_by)
      select ${B.orgId}, ${B.storeId}, date '2025-01-01' + (g % 700), 10, ${B.categoryId}, ${B.supplierId}, (${sql.array(invoicesB)}::uuid[])[1 + g % 60], 'Bulk expense ' || md5(g::text), ${B.personId}
      from generate_series(1, ${BULK}) g`;
    await sql`insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, created_by) values (${B.orgId}, ${B.storeId}, '2026-12-02', 10, ${B.categoryId}, ${B.supplierId}, ${invoicesB[0]!}, 'Zzneedle repair', ${B.personId})`;
    await sql`vacuum analyze expenses`;
  });

  it('opens on the month; the old expense is found by widening the range or by its words', async () => {
    const dec = await page(A, { ...TODAY_MONTH });
    expect(dec.total).toBe(151);
    expect((await page(A, { from: '2026-02-01', to: '2026-02-28' })).rows.map((r) => r.particulars)).toEqual(['Electric bill MERALCO February']);
    expect((await page(A, { q: 'meralco bill' })).total).toBe(1);
    expect((await page(A, {})).total).toBe(152);
  });

  it('searches the particulars: every word, any case, % literal; store and category narrow', async () => {
    expect((await page(A, { q: 'SUPPLIES RUN 149' })).total).toBe(1);
    expect((await page(A, { q: '100%' })).rows.map((r) => r.particulars)).toEqual(['100% cotton rags']);
    expect((await page(A, { q: '%' })).total).toBe(1);
    expect((await page(A, { storeId: A.storeId2 })).total).toBe(30);
    expect((await page(A, { categoryId: cat2 })).total).toBe(37); // g % 4 = 0 of 1..150
    expect((await page(A, { storeIds: [] })).total).toBe(0);
  });

  it('pages 50 at a time with no overlap; a page past the end is the last page; no cap', async () => {
    const seen = new Set<string>();
    for (let p = 1; p <= 4; p++) {
      const r = await page(A, { page: p });
      expect(r.total).toBe(152);
      for (const row of r.rows) seen.add(row.id);
    }
    expect(seen.size).toBe(152);
    expect((await page(A, { page: 99 })).page).toBe(4);
  });

  it('finds the expenses of ONE invoice in the database (the invoice page used to read the newest 500 of the org)', async () => {
    const r = await asOrg(A.orgId, (tx) => expensesRepo.listExpenses(tx, { orgId: A.orgId, supplierInvoiceId: invoiceA, limit: 500 }));
    expect(r.length).toBe(122); // 150 - 30 at the other store + 2
    expect(r.every((e) => e.supplierInvoiceId === invoiceA)).toBe(true);
  });

  it('org A never sees org B', async () => {
    expect((await page(A, { q: 'zzneedle' })).total).toBe(0);
    expect((await page(B, { q: 'zzneedle' })).total).toBe(1);
    expect((await page(B, {})).total).toBe(BULK + 1);
  });

  it('EXPLAIN (owner, bulk org): store + range, category + range and the text box each use their index, no Seq Scan', async () => {
    const byStore = await planAsOwner(dsql`select id from expenses where ${expensesRepo.expensesWhere({ orgId: B.orgId, storeId: B.storeId, from: '2026-12-01', to: '2026-12-07' })}`);
    expect(usesIndex(byStore, 'expenses_org_store_date_idx'), shape(byStore)).toBe(true);
    const byCategory = await planAsOwner(dsql`select id from expenses where ${expensesRepo.expensesWhere({ orgId: B.orgId, categoryId: B.categoryId, from: '2026-12-01', to: '2026-12-07' })}`);
    expect(usesIndex(byCategory, 'expenses_org_category_date_idx'), shape(byCategory)).toBe(true);
    const byText = await planAsOwner(dsql`select id from expenses where ${expensesRepo.expensesWhere({ orgId: B.orgId, q: 'zzneedle' })}`);
    expect(usesIndex(byText, 'expenses_particulars_trgm_idx'), shape(byText)).toBe(true);
    expect(seqScansOf(byText, 'expenses'), shape(byText)).toEqual([]);
  });

  it('EXPLAIN (app role under RLS, small org): reads the org through an index, no Seq Scan', async () => {
    for (const filter of [{ from: '2026-12-01', to: '2026-12-07' }, { q: 'meralco' }, { storeId: A.storeId, from: '2026-12-01', to: '2026-12-07' }] as const) {
      const ns = await planAsApp(A.orgId, dsql`select id from expenses where ${expensesRepo.expensesWhere({ orgId: A.orgId, ...filter })}`);
      expect(usesAnyIndex(ns), shape(ns)).toBe(true);
      expect(seqScansOf(ns, 'expenses'), shape(ns)).toEqual([]);
    }
  });
});

// =================================================================================================
// THE "VARIATION OF" PICKER
// =================================================================================================
describe('"Variation of" picker: top-level items found by name or code, never the whole catalogue', () => {
  const search = (w: World, filter: Parameters<typeof itemsRepo.searchVariationParents>[2]) => asOrg(w.orgId, (tx) => itemsRepo.searchVariationParents(tx, w.orgId, filter));

  beforeAll(async () => {
    for (const w of [A, B]) {
      await sql`
        insert into items (org_id, code, name, kind, base_unit, created_by) values
          (${w.orgId}, 'KIMC-001', 'Kimchi', 'raw_material', 'kg', ${w.personId}),
          (${w.orgId}, 'KIMC-002', 'Kimchi Spicy', 'raw_material', 'kg', ${w.personId}),
          (${w.orgId}, 'KIMR-001', 'Kimchi Retail Jar', 'retail', 'pcs', ${w.personId}),
          (${w.orgId}, 'RENT-001', 'Kimchi Kiosk Rent', 'service', 'pcs', ${w.personId})`;
    }
    const [parent] = await sql<{ id: string }[]>`select id from items where org_id = ${A.orgId} and code = 'KIMC-001'`;
    await sql`update items set variant_of_item_id = ${parent!.id} where org_id = ${A.orgId} and code = 'KIMC-002'`;
    await sql`
      insert into items (org_id, code, name, kind, base_unit, status, merged_into_id, created_by)
      values (${A.orgId}, 'KIMM-001', 'Kimchi Old', 'raw_material', 'kg', 'merged', ${parent!.id}, ${A.personId})`;
    await sql`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      select ${A.orgId}, 'BULK-' || lpad(g::text, 3, '0'), 'Bulk Item ' || g, 'raw_material', 'kg', ${A.personId} from generate_series(1, 40) g`;
  });

  it('offers only live top-level, non-service items whose name or code holds every word', async () => {
    expect((await search(A, { q: 'kimchi' })).map((i) => i.code).sort()).toEqual(['KIMC-001', 'KIMR-001']); // not the variation, the merged, the service
    expect((await search(A, { q: 'kimc-001' })).map((i) => i.code)).toEqual(['KIMC-001']);
    expect((await search(A, { q: 'jar retail' })).map((i) => i.code)).toEqual(['KIMR-001']);
  });

  it('can be limited to one kind and leave out the item being edited', async () => {
    expect((await search(A, { q: 'kimchi', kind: 'retail' })).map((i) => i.code)).toEqual(['KIMR-001']);
    const [self] = await sql<{ id: string }[]>`select id from items where org_id = ${A.orgId} and code = 'KIMC-001'`;
    expect((await search(A, { q: 'kimchi', excludeId: self!.id })).map((i) => i.code)).toEqual(['KIMR-001']);
  });

  it('shows at most 20, treats % as text, and never crosses orgs', async () => {
    expect((await search(A, { q: 'bulk' })).length).toBe(itemsRepo.VARIATION_PARENT_LIMIT);
    expect((await search(A, { q: '%' })).length).toBe(0);
    expect((await search(B, { q: 'bulk' })).length).toBe(0);
    expect((await search(B, { q: 'kimchi' })).map((i) => i.code).sort()).toEqual(['KIMC-001', 'KIMC-002', 'KIMR-001']);
  });
});
