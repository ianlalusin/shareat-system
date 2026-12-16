import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { createHash } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * T-737 S1 - a growing list pages and searches in the database, and the search is served by an index.
 * Spec: docs/tasks/737-server-side-list-search.md. Real PostgreSQL (bible section 9 rule 3), never a mock.
 *
 * What each block proves:
 *   HIDDEN ROWS  - an order older than the old 200 cap and a transfer older than the old 50 cap are found, by search and by paging.
 *   PAGING       - totals are right, a page past the end is the last page, pages do not overlap.
 *   TENANCY      - org A never sees org B (same search words, same names).
 *   EXPLAIN      - on 5,000 seeded rows the plan (as the table owner) uses the trigram index and no Seq Scan: the /items search, the
 *                  similar-item check, the duplicate pairs (probe side), the menu duplicate check. FINDING: under RLS the app role
 *                  cannot use these indexes until lower/textlike/similarity_op are LEAKPROOF; one test pins both halves.
 *   SEMANTICS    - the `%` operator rewrite still finds what `similarity() >= floor` found.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, itemsRepo, menuRepo, moneyTransfersRepo, tradeRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';

const sql = postgres(url, { max: 5 });
let seq = 0;
const md5 = (i: number) => createHash('md5').update(String(i)).digest('hex').slice(0, 12);
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

class RollbackSentinel extends Error {}

interface World {
  orgId: string;
  personId: string;
  storeId: string;
  storeId2: string;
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
  return { orgId, personId: p!.id, storeId: await mk('Lipa Branch'), storeId2: await mk('Malvar Branch') };
}

/** A pg EXPLAIN (FORMAT JSON) plan flattened to its nodes. */
type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; Plans?: PlanNode[] };
function nodes(n: PlanNode): PlanNode[] {
  return [n, ...(n.Plans ?? []).flatMap(nodes)];
}
/** The plan as the app role under RLS (what production runs). */
async function plan(orgId: string, statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const rows = (await asOrg(orgId, (tx) => tx.execute(dsql`explain (format json) ${statement}`))) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return nodes(rows[0]!['QUERY PLAN'][0]!.Plan);
}
/** The plan as the table owner (RLS bypassed): what the index definitions and the query shape can achieve. */
async function planAsOwner(statement: ReturnType<typeof dsql>): Promise<PlanNode[]> {
  const q = new PgDialect().sqlToQuery(statement);
  const rows = (await sql.unsafe('explain (format json) ' + q.sql, q.params as never[])) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
  return nodes(rows[0]!['QUERY PLAN'][0]!.Plan);
}
const usesIndex = (ns: PlanNode[], index: string) => ns.some((n) => n['Index Name'] === index);
const seqScansOf = (ns: PlanNode[], table: string) => ns.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === table);

let A: World;
let B: World;

beforeAll(async () => {
  A = await world('t737a');
  B = await world('t737b');
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

// =================================================================================================
// HIDDEN ROWS + PAGING + TENANCY - trade orders
// =================================================================================================
describe('trade orders register (was: newest 200 only)', () => {
  const N = 260; // 60 more than the old cap

  beforeAll(async () => {
    for (const w of [A, B]) {
      const [c] = await sql<{ id: string }[]>`insert into customers (org_id, name, created_by) values (${w.orgId}, 'Old Buyer', ${w.personId}) returning id`;
      const [c2] = await sql<{ id: string }[]>`insert into customers (org_id, name, created_by, counterparty_store_id) values (${w.orgId}, 'Malvar internal', ${w.personId}, ${w.storeId2}) returning id`;
      const count = w === A ? N : 3;
      // order i is i days before 2026-12-01; the OLDEST (i = count) carries the needle reference
      await sql`
        insert into trade_orders (org_id, store_id, customer_id, order_date, reference_no, total_amount, created_by)
        select ${w.orgId}, ${w.storeId}, ${c!.id}, (date '2026-12-01' - g), case when g = ${count} then 'OLD-NEEDLE-' || g else 'REF-' || g end, 100, ${w.personId}
        from generate_series(1, ${count}) g`;
      await sql`
        insert into trade_orders (org_id, store_id, customer_id, order_date, reference_no, total_amount, created_by)
        values (${w.orgId}, ${w.storeId}, ${c2!.id}, '2026-12-02', 'TRANSFER-ONE', 50, ${w.personId})`;
    }
  });

  it('finds an order older than the old 200 cap by its reference', async () => {
    const r = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'needle' }));
    expect(r.total).toBe(1);
    expect(r.rows[0]!.referenceNo).toBe(`OLD-NEEDLE-${N}`);
  });

  it('pages through ALL rows: 261 orders = 6 pages, no overlap, last page is short', async () => {
    const seen = new Set<string>();
    let total = -1;
    for (let page = 1; page <= 6; page++) {
      const r = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { page }));
      total = r.total;
      expect(r.page).toBe(page);
      expect(r.rows.length).toBe(page < 6 ? 50 : 11);
      for (const row of r.rows) seen.add(row.id);
    }
    expect(total).toBe(N + 1);
    expect(seen.size).toBe(N + 1);
  });

  it('a page past the end is the last page, never empty', async () => {
    const r = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { page: 99 }));
    expect(r.page).toBe(6);
    expect(r.rows.length).toBe(11);
  });

  it('searches the customer, a store name, and needs EVERY word (any order)', async () => {
    const byCustomer = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'internal malvar' }));
    expect(byCustomer.total).toBe(1);
    expect(byCustomer.rows[0]!.referenceNo).toBe('TRANSFER-ONE');
    const byStore = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'lipa' }));
    expect(byStore.total).toBe(N + 1);
    const none = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'lipa nonesuch' }));
    expect(none.total).toBe(0);
  });

  it('a LIKE wildcard typed in the box is literal text, not a match-everything', async () => {
    const r = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: '%' }));
    expect(r.total).toBe(0);
    const u = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'REF_1' }));
    expect(u.total).toBe(0);
  });

  it('org A never sees org B (same words, same reference shape)', async () => {
    const a = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, A.storeId, { q: 'needle' }));
    const b = await asOrg(B.orgId, (tx) => tradeRepo.listOrdersPage(tx, B.orgId, B.storeId, { q: 'needle' }));
    expect(a.total).toBe(1);
    expect(b.total).toBe(1);
    expect(a.rows[0]!.id).not.toBe(b.rows[0]!.id);
    // A's repo call with B's store id returns nothing of B's
    const cross = await asOrg(A.orgId, (tx) => tradeRepo.listOrdersPage(tx, A.orgId, B.storeId, {}));
    expect(cross.total).toBe(0);
  });
});

// =================================================================================================
// HIDDEN ROWS + PAGING + TENANCY - money transfers
// =================================================================================================
describe('money transfers list (was: newest 50 only)', () => {
  const N = 130; // 80 more than the old cap

  beforeAll(async () => {
    for (const w of [A, B]) {
      const acct = async (name: string) => {
        const [a] = await sql<{ id: string }[]>`
          insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian, is_active)
          values (${w.orgId}, ${w.storeId}, ${name}, 'cash', '1110', 'office', true) returning id`;
        return a!.id;
      };
      const from = await acct('Office safe');
      const to = await acct('Cashier drawer');
      const count = w === A ? N : 2;
      await sql`
        insert into money_transfers (org_id, store_id, from_money_account_id, to_money_account_id, amount_out, amount_in, transfer_date, reference, created_by)
        select ${w.orgId}, ${w.storeId}, ${from}, ${to}, 10, 10, (date '2026-12-01' - g), case when g = ${count} then 'OLD-WIRE-OLDEST' else 'T-' || g end, ${w.personId}
        from generate_series(1, ${count}) g`;
    }
  });

  it('finds a transfer older than the old 50 cap by its reference', async () => {
    const r = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { q: 'oldest' }));
    expect(r.total).toBe(1);
    expect(r.rows[0]!.reference).toBe('OLD-WIRE-OLDEST');
  });

  it('pages through all 130: 3 pages of 50, 50, 30, no overlap', async () => {
    const seen = new Set<string>();
    for (const [page, len] of [[1, 50], [2, 50], [3, 30]] as const) {
      const r = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { page }));
      expect(r.total).toBe(N);
      expect(r.rows.length).toBe(len);
      for (const row of r.rows) seen.add(row.id);
    }
    expect(seen.size).toBe(N);
    const past = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { page: 50 }));
    expect(past.page).toBe(3);
  });

  it('searches an account name (both ends) and respects the store scope', async () => {
    const byAccount = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { q: 'drawer safe' }));
    expect(byAccount.total).toBe(N);
    const scoped = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { storeIds: [A.storeId2] }));
    expect(scoped.total).toBe(0);
    const emptyScope = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { storeIds: [] }));
    expect(emptyScope.total).toBe(0);
  });

  it('org A never sees org B', async () => {
    const a = await asOrg(A.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, A.orgId, { q: 'oldest' }));
    const b = await asOrg(B.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, B.orgId, { q: 'oldest' }));
    expect(a.total).toBe(1);
    expect(b.total).toBe(1);
    expect(a.rows[0]!.id).not.toBe(b.rows[0]!.id);
    const all = await asOrg(B.orgId, (tx) => moneyTransfersRepo.listMoneyTransfersPage(tx, B.orgId, {}));
    expect(all.total).toBe(2);
  });
});

// =================================================================================================
// ITEMS - 5,000 rows, the search, and EXPLAIN
// =================================================================================================
describe('items: server search, paging, and the index is used', () => {
  const N = 5000;
  let catA: string;

  beforeAll(async () => {
    const [cat] = await sql<{ id: string }[]>`
      insert into expense_categories (org_id, "group", category) values (${A.orgId}, 'COGS', ${uid('Meat')}) returning id`;
    catA = cat!.id;

    const rows = (w: World, count: number, tag: string) =>
      Array.from({ length: count }, (_, i) => {
        const stem = (i * 7919 + (tag === 'b' ? 31 : 0)).toString(36).toUpperCase().padStart(4, '0').slice(-4);
        return {
          org_id: w.orgId,
          code: `${stem}-001`,
          // md5 hex gives 5,000 names of varied trigrams, like real item names
          name: `Item ${i} ${md5(i)}`,
          kind: 'raw_material',
          base_unit: 'kg',
          created_by: w.personId,
        };
      });
    for (const [w, count, tag] of [[A, N, 'a'], [B, 300, 'b']] as const) {
      const all = rows(w, count, tag);
      for (let i = 0; i < all.length; i += 1000) await sql`insert into items ${sql(all.slice(i, i + 1000))}`;
    }
    // Real-looking names for the semantic checks (both orgs, to prove isolation)
    for (const w of [A, B]) {
      await sql`
        insert into items (org_id, code, name, kind, base_unit, created_by, barcode) values
          (${w.orgId}, 'PORK-001', 'Pork Belly', 'raw_material', 'kg', ${w.personId}, '4800016644221'),
          (${w.orgId}, 'PORK-002', 'Pork Belly Sliced', 'raw_material', 'kg', ${w.personId}, null),
          (${w.orgId}, 'BEEF-001', 'Beef Belly', 'raw_material', 'kg', ${w.personId}, null),
          (${w.orgId}, 'COKE-001', 'Coke 1.5', 'retail', 'pcs', ${w.personId}, null),
          (${w.orgId}, 'COKE-002', 'Coke 15', 'retail', 'pcs', ${w.personId}, null)`;
    }
    // A GIN index holds fresh rows in a pending list the planner prices as a cost; autovacuum clears it in production, the test does it now.
    await sql`vacuum analyze items`;
  });

  const list = (w: World, filter: Parameters<typeof itemsRepo.listItemsPage>[2]) => asOrg(w.orgId, (tx) => itemsRepo.listItemsPage(tx, w.orgId, { includeInactive: true, ...filter }));

  it('searches name, code and barcode (partial), every word in any order', async () => {
    expect((await list(A, { q: 'belly pork' })).rows.map((r) => r.name).sort()).toEqual(['Pork Belly', 'Pork Belly Sliced']);
    expect((await list(A, { q: 'pork-002' })).rows.map((r) => r.name)).toEqual(['Pork Belly Sliced']);
    expect((await list(A, { q: '66442' })).rows.map((r) => r.name)).toEqual(['Pork Belly']);
    expect((await list(A, { q: 'beef belly' })).total).toBe(1);
  });

  it('kind filter, paging totals, and a page past the end', async () => {
    const goods = await list(A, { kind: 'retail' });
    expect(goods.total).toBe(2);
    const all = await list(A, {});
    expect(all.total).toBe(N + 5);
    expect(all.pageSize).toBe(50);
    expect(all.rows.length).toBe(50);
    const last = await list(A, { page: 9999 });
    expect(last.page).toBe(Math.ceil((N + 5) / 50));
    expect(last.rows.length).toBe((N + 5) % 50);
    const p1 = await list(A, { page: 1 });
    const p2 = await list(A, { page: 2 });
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(100);
  });

  it('category filter narrows to that category', async () => {
    await sql`update items set expense_category_id = ${catA} where org_id = ${A.orgId} and code in ('PORK-001','PORK-002')`;
    expect((await list(A, { categoryId: catA })).total).toBe(2);
    expect((await list(A, { categoryId: catA, q: 'sliced' })).total).toBe(1);
  });

  it('org A never sees org B', async () => {
    const a = await list(A, { q: 'coke' });
    const b = await list(B, { q: 'coke' });
    expect(a.total).toBe(2);
    expect(b.total).toBe(2);
    expect(a.rows.map((r) => r.orgId)).toEqual([A.orgId, A.orgId]);
    expect((await list(B, {})).total).toBe(300 + 5);
  });

  it('the exact scan lookup finds one code or barcode, any case, any status', async () => {
    const hit = await asOrg(A.orgId, (tx) => itemsRepo.listItemsByCodeOrBarcode(tx, A.orgId, ' 4800016644221 '));
    expect(hit.map((r) => r.code)).toEqual(['PORK-001']);
    const byCode = await asOrg(A.orgId, (tx) => itemsRepo.listItemsByCodeOrBarcode(tx, A.orgId, 'coke-001'));
    expect(byCode.map((r) => r.name)).toEqual(['Coke 1.5']);
    expect(await asOrg(A.orgId, (tx) => itemsRepo.listItemsByCodeOrBarcode(tx, A.orgId, '48000'))).toEqual([]);
  });

  it('EXPLAIN (table owner): the /items search is a bitmap of the trigram indexes, no Seq Scan on items', async () => {
    const where = itemsRepo.itemsListWhere(A.orgId, { includeInactive: true, q: 'belly' });
    const ns = await planAsOwner(dsql`select * from items where ${where} order by name limit 50`);
    const shape = JSON.stringify(ns.map((n) => `${n['Node Type']}:${n['Index Name'] ?? n['Relation Name'] ?? ''}`));
    expect(usesIndex(ns, 'items_name_trgm_idx'), shape).toBe(true);
    expect(usesIndex(ns, 'items_code_trgm_idx'), shape).toBe(true);
    expect(seqScansOf(ns, 'items'), shape).toEqual([]);
  });

  it('EXPLAIN (table owner): the similar-item check uses items_name_trgm_idx, no Seq Scan', async () => {
    const ns = await planAsOwner(itemsRepo.similarItemsSql(A.orgId, 'Pork Belli'));
    expect(usesIndex(ns, 'items_name_trgm_idx'), JSON.stringify(ns)).toBe(true);
    expect(seqScansOf(ns, 'items')).toEqual([]);
  });

  it('EXPLAIN (table owner): the duplicate pairs probe items_name_trgm_idx once per row, not every pair', async () => {
    const ns = await planAsOwner(itemsRepo.duplicateCandidatesSql(A.orgId));
    expect(usesIndex(ns, 'items_name_trgm_idx'), JSON.stringify(ns.map((n) => `${n['Node Type']}:${n['Index Name'] ?? n['Relation Name'] ?? ''}`))).toBe(true);
  });

  it('FINDING: under RLS the app role cannot use a trigram index; it can once lower/textlike/similarity_op are LEAKPROOF', async () => {
    const statement = itemsRepo.similarItemsSql(A.orgId, 'Pork Belli');
    const asApp = await plan(A.orgId, statement);
    // Today: the app role reads the org's slice through another index and filters; the trigram index is not chosen.
    expect(usesIndex(asApp, 'items_name_trgm_idx'), 'if this is now true, the leakproof decision was made: flip this test and the 0335 note').toBe(false);
    const [role] = await sql<{ rolsuper: boolean }[]>`select rolsuper from pg_roles where rolname = current_user`;
    if (!role!.rolsuper) return; // only a superuser may mark a function leakproof
    const q = new PgDialect().sqlToQuery(statement);
    let withLeakproof: PlanNode[] = [];
    await sql
      .begin(async (tx) => {
        await tx.unsafe('alter function lower(text) leakproof');
        await tx.unsafe('alter function textlike(text, text) leakproof');
        await tx.unsafe('alter function similarity_op(text, text) leakproof');
        await tx.unsafe(`set local role ${APP_ROLE}`);
        await tx`select set_config('app.org_id', ${A.orgId}, true), set_config('app.principal_kind', 'staff', true)`;
        const rows = (await tx.unsafe('explain (format json) ' + q.sql, q.params as never[])) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
        withLeakproof = nodes(rows[0]!['QUERY PLAN'][0]!.Plan);
        throw new RollbackSentinel(); // the catalog change must never survive the test
      })
      .catch((err) => {
        if (!(err instanceof RollbackSentinel)) throw err;
      });
    expect(usesIndex(withLeakproof, 'items_name_trgm_idx')).toBe(true);
  });

  it('SEMANTICS of the % rewrite (findSimilarItems): Pork Belly ~ Pork Belly Sliced, Beef Belly not, Coke 1.5 ~ Coke 15', async () => {
    const pork = await asOrg(A.orgId, (tx) => itemsRepo.findSimilarItems(tx, A.orgId, 'Pork Belly'));
    const names = pork.map((p) => p.name);
    expect(names).toContain('Pork Belly');
    expect(names).toContain('Pork Belly Sliced');
    expect(names).not.toContain('Beef Belly');
    expect(pork.every((p) => p.similarity >= 0.5)).toBe(true);
    const coke = await asOrg(A.orgId, (tx) => itemsRepo.findSimilarItems(tx, A.orgId, 'Coke 15'));
    expect(coke.map((c) => c.name)).toEqual(expect.arrayContaining(['Coke 1.5', 'Coke 15']));
  });

  it('SEMANTICS of the % rewrite (findDuplicateCandidates), on a small org: the same pairs the similarity() version flagged', async () => {
    const C = await world('t737c');
    await sql`
      insert into items (org_id, code, name, kind, base_unit, created_by) values
        (${C.orgId}, 'PORK-001', 'Pork Belly', 'raw_material', 'kg', ${C.personId}),
        (${C.orgId}, 'PORK-002', 'Pork Belly Sliced', 'raw_material', 'kg', ${C.personId}),
        (${C.orgId}, 'BEEF-001', 'Beef Belly', 'raw_material', 'kg', ${C.personId}),
        (${C.orgId}, 'COKE-001', 'Coke 1.5', 'retail', 'pcs', ${C.personId}),
        (${C.orgId}, 'COKE-002', 'Coke 15', 'retail', 'pcs', ${C.personId})`;
    const dupes = await asOrg(C.orgId, (tx) => itemsRepo.findDuplicateCandidates(tx, C.orgId));
    const pair = (a: string, b: string) => dupes.some((d) => [d.aName, d.bName].sort().join('|') === [a, b].sort().join('|'));
    expect(pair('Coke 1.5', 'Coke 15')).toBe(true);
    expect(pair('Pork Belly', 'Pork Belly Sliced')).toBe(true);
    expect(pair('Pork Belly', 'Beef Belly')).toBe(false);
    expect(dupes.every((d) => d.similarity >= 0.5)).toBe(true);
  });
});

// =================================================================================================
// MENU ITEMS - the duplicate check
// =================================================================================================
describe('menu items: similar-name check uses menu_items_name_trgm_idx', () => {
  const N = 5000;

  beforeAll(async () => {
    const [cat] = await sql<{ id: string }[]>`insert into menu_categories (org_id, name, created_by) values (${A.orgId}, 'Mains', ${A.personId}) returning id`;
    const rows = Array.from({ length: N }, (_, i) => ({
      org_id: A.orgId,
      category_id: cat!.id,
      name: `Dish ${i} ${md5(i)}`,
      item_type: 'a_la_carte',
      sold_a_la_carte: true,
      sold_in_package_session: true,
      created_by: A.personId,
    }));
    for (let i = 0; i < rows.length; i += 1000) await sql`insert into menu_items ${sql(rows.slice(i, i + 1000))}`;
    await sql`
      insert into menu_items (org_id, category_id, name, item_type, sold_a_la_carte, sold_in_package_session, created_by)
      values (${A.orgId}, ${cat!.id}, 'Samgyupsal Set', 'a_la_carte', true, true, ${A.personId})`;
    await sql`vacuum analyze menu_items`;
  });

  it('EXPLAIN (table owner): uses the index, no Seq Scan on menu_items', async () => {
    const ns = await planAsOwner(menuRepo.similarMenuItemsSql(A.orgId, 'Samgyupsal Set'));
    expect(usesIndex(ns, 'menu_items_name_trgm_idx'), JSON.stringify(ns)).toBe(true);
    expect(seqScansOf(ns, 'menu_items')).toEqual([]);
  });

  it('SEMANTICS: an exact name (case and spaces folded) scores 1.0 and a near name is still offered', async () => {
    const exact = await asOrg(A.orgId, (tx) => menuRepo.similarMenuItems(tx, A.orgId, '  samgyupsal   SET '));
    expect(exact[0]!.name).toBe('Samgyupsal Set');
    expect(exact[0]!.similarity).toBe(1);
    const near = await asOrg(A.orgId, (tx) => menuRepo.similarMenuItems(tx, A.orgId, 'Samgyupsal Sets'));
    expect(near.map((n) => n.name)).toContain('Samgyupsal Set');
    const none = await asOrg(A.orgId, (tx) => menuRepo.similarMenuItems(tx, A.orgId, 'Halo-halo'));
    expect(none).toEqual([]);
  });
});
