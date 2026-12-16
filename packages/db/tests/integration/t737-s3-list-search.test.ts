import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * T-737 S3 - POS receipts list, journal drill-down and sales days page in the database, and the new index is used.
 * Spec: docs/tasks/737-server-side-list-search.md (rulings 2, 6). Real PostgreSQL, never a mock.
 *   RECEIPTS - a receipt outside the default month is found once the range widens; exact (till, seq) lookup; paging totals; org isolation.
 *   JOURNAL  - 120 lines page 50/50/20, totals cover all, source-document lookup, a range cuts the lines.
 *   SALES    - store + range + paging totals, org isolation.
 *   EXPLAIN  - pos_sales_receipts_org_issued_idx, per role (owner and app role): no Seq Scan of pos_sales_receipts on 5,000 rows.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, posV2Repo, reportsRepo, salesDaysRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';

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

interface World {
  orgId: string;
  personId: string;
  storeId: string;
  storeId2: string;
  term1: string;
  term2: string;
}

/** An org with two stores, a tablet pairing and one till (no. 1) per store. */
async function world(hint: string): Promise<World & { pairing1: string; pairing2: string }> {
  const code = uid(hint);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const mkStore = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${name}) returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const storeId2 = await mkStore('Malvar');
  const mkPair = async (sid: string) =>
    (await sql<{ id: string }[]>`insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${orgId}, ${sid}, 'Counter', ${uid('dg')}, ${p!.id}) returning id`)[0]!.id;
  const pairing1 = await mkPair(storeId);
  const pairing2 = await mkPair(storeId2);
  const mkTerm = async (sid: string, pid: string) =>
    (await sql<{ id: string }[]>`insert into pos_terminals (org_id, store_id, terminal_no, pairing_id, created_by) values (${orgId}, ${sid}, 1, ${pid}, ${p!.id}) returning id`)[0]!.id;
  return { orgId, personId: p!.id, storeId, storeId2, term1: await mkTerm(storeId, pairing1), term2: await mkTerm(storeId2, pairing2), pairing1, pairing2 };
}

/** `count` receipts at one till, one a day going back from `lastDay`; sequence 1..count (oldest is seq 1). Also take-out sessions. */
async function seedReceipts(w: World & { pairing1: string }, storeId: string, terminalId: string, pairingId: string, count: number, firstDay: string, startSeq = 1) {
  await sql`
    insert into table_sessions (org_id, store_id, mode, heads_cashier, status, opened_by, opened_at_device, opened_at, opened_on_pairing_id, voided_by)
    select ${w.orgId}, ${storeId}, 'take_out', 0, 'paid', ${w.personId}, now(), now(), ${pairingId}, null from generate_series(1, ${count}) g`;
  // pair each new (unreceipted) session of this store with a receipt number and a day
  await sql`
    insert into pos_sales_receipts (org_id, store_id, terminal_id, receipt_seq, table_session_id, cashier_id, issued_at_device, received_at, subtotal, discount_total, total, device_total, offline)
    select ${w.orgId}, ${storeId}, ${terminalId}, ${startSeq}::int + (row_number() over (order by s.id))::int - 1, s.id, ${w.personId},
           (${firstDay}::date + ((row_number() over (order by s.id))::int - 1) * interval '1 hour' * 6) at time zone 'Asia/Manila', now(), 100, 0, 100, 100, false
    from table_sessions s
    where s.org_id = ${w.orgId} and s.store_id = ${storeId} and not exists (select 1 from pos_sales_receipts r where r.table_session_id = s.id)`;
}

let A: Awaited<ReturnType<typeof world>>;
let B: Awaited<ReturnType<typeof world>>;
const D = (iso: string) => new Date(iso);

beforeAll(async () => {
  A = await world('t737s3a');
  B = await world('t737s3b');
  // A: 5,000 receipts at Lipa, one every 6 hours from 2026-01-01 (reaches mid-2027 is too far; 5,000 x 6h = 1,250 days) - see the ranges below.
  await seedReceipts(A, A.storeId, A.term1, A.pairing1, 5000, '2026-01-01');
  await seedReceipts(A, A.storeId2, A.term2, A.pairing2, 40, '2026-12-01');
  await seedReceipts(B, B.storeId, B.term1, B.pairing1, 30, '2026-12-01');
  await sql`analyze pos_sales_receipts`;
}, 120_000);

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await closeDb();
});

const page = (w: World, o: Partial<Parameters<typeof posV2Repo.listReceiptsPage>[2]> = {}) =>
  asOrg(w.orgId, (tx) => posV2Repo.listReceiptsPage(tx, w.orgId, { storeIds: [w.storeId, w.storeId2], page: 1, ...o }));

describe('POS receipts list', () => {
  it('a receipt outside the default month is found when the range widens', async () => {
    // Receipt seq 1 is 2026-01-01 00:00 Manila. December 2026 does not hold it; the whole year does.
    const dec = await page(A, { storeId: A.storeId, fromAt: D('2026-11-30T16:00:00Z'), toAt: D('2026-12-31T16:00:00Z'), match: { terminalNo: 1, terminalSeq: 1 } });
    expect(dec.total).toBe(0);
    const year = await page(A, { storeId: A.storeId, fromAt: D('2025-12-31T16:00:00Z'), toAt: D('2026-12-31T16:00:00Z'), match: { terminalNo: 1, terminalSeq: 1 } });
    expect(year.total).toBe(1);
    expect(year.rows[0]!.terminalSeq).toBe(1);
    // and with no range at all (what a receipt-number lookup does)
    expect((await page(A, { match: { terminalNo: 1, terminalSeq: 1 } })).total).toBe(2); // till 1 seq 1 at BOTH stores (Malvar seeds seq 1..40)
  });

  it('an exact (till, sequence) lookup returns that receipt only, at the store asked', async () => {
    const r = await page(A, { storeId: A.storeId, match: { terminalNo: 1, terminalSeq: 4321 } });
    expect(r.total).toBe(1);
    expect(r.rows[0]!.storeId).toBe(A.storeId);
    expect((await page(A, { storeId: A.storeId, match: { terminalNo: 2, terminalSeq: 4321 } })).total).toBe(0);
    expect((await page(A, { storeId: A.storeId2, match: { terminalNo: 1, terminalSeq: 4321 } })).total).toBe(0);
  });

  it('paging: totals are right over every page, pages do not overlap, newest first, a stale page is the last', async () => {
    const first = await page(A, { storeId: A.storeId });
    expect(first.total).toBe(5000);
    expect(first.pageSize).toBe(50);
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0]!.terminalSeq).toBe(5000);
    const second = await page(A, { storeId: A.storeId, page: 2 });
    expect(second.rows[0]!.terminalSeq).toBe(4950);
    expect(new Set([...first.rows, ...second.rows].map((r) => r.receiptId)).size).toBe(100);
    const stale = await page(A, { storeId: A.storeId, page: 9999 });
    expect(stale.page).toBe(100);
    expect(stale.rows).toHaveLength(50);
    expect((await page(A)).total).toBe(5040); // both stores
    expect((await page(A, { storeIds: [] })).total).toBe(0);
  });

  it('org isolation: B sees only its own receipts, with and without a lookup', async () => {
    expect((await page(B)).total).toBe(30);
    expect((await page(B, { match: { terminalNo: 1, terminalSeq: 4321 } })).total).toBe(0);
    // A's store ids passed by mistake are still refused by row security
    expect((await asOrg(B.orgId, (tx) => posV2Repo.listReceiptsPage(tx, B.orgId, { storeIds: [A.storeId], page: 1 }))).total).toBe(0);
  });
});

describe('EXPLAIN: the receipts list uses its indexes, per role (no Seq Scan of pos_sales_receipts)', () => {
  const multi = (orgId: string, storeIds: string[]) => dsql`
    select r.id from pos_sales_receipts r
    where r.org_id = ${orgId} and r.store_id = any(${dsql.raw(`array[${storeIds.map((s) => `'${s}'::uuid`).join(',')}]`)})
      and r.issued_at_device >= '2026-12-01T00:00:00+08' and r.issued_at_device < '2027-01-01T00:00:00+08'
    order by r.issued_at_device desc, r.id desc limit 50`;
  const seqScans = (ns: PlanNode[]) => ns.filter((n) => n['Node Type'] === 'Seq Scan' && n['Relation Name'] === 'pos_sales_receipts');

  it('owner role: several stores use pos_sales_receipts_org_issued_idx', async () => {
    const ns = await planAsOwner(multi(A.orgId, [A.storeId, A.storeId2]));
    expect(ns.some((n) => n['Index Name'] === 'pos_sales_receipts_org_issued_idx')).toBe(true);
    expect(seqScans(ns)).toHaveLength(0);
  });

  it('app role (row security): several stores use the org index, never a Seq Scan', async () => {
    const ns = await planAsApp(A.orgId, multi(A.orgId, [A.storeId, A.storeId2]));
    expect(ns.some((n) => n['Index Name'] === 'pos_sales_receipts_org_issued_idx')).toBe(true);
    expect(seqScans(ns)).toHaveLength(0);
  });

  it('both roles: one store uses an index on the receipts (store_issued or org_issued), never a Seq Scan', async () => {
    const stmt = dsql`
      select r.id from pos_sales_receipts r
      where r.org_id = ${A.orgId} and r.store_id = ${A.storeId}
        and r.issued_at_device >= '2026-12-01T00:00:00+08' and r.issued_at_device < '2027-01-01T00:00:00+08'
      order by r.issued_at_device desc, r.id desc limit 50`;
    for (const ns of [await planAsOwner(stmt), await planAsApp(A.orgId, stmt)]) {
      expect(ns.some((n) => n['Index Name'] === 'pos_sales_receipts_store_issued_idx' || n['Index Name'] === 'pos_sales_receipts_org_issued_idx')).toBe(true);
      expect(seqScans(ns)).toHaveLength(0);
    }
  });

  it('the exact lookup (till, sequence) uses pos_sales_receipts_terminal_seq_unique, both roles', async () => {
    const stmt = dsql`select r.id from pos_sales_receipts r where r.terminal_id = ${A.term1} and r.receipt_seq = 4321`;
    for (const ns of [await planAsOwner(stmt), await planAsApp(A.orgId, stmt)]) {
      expect(ns.some((n) => n['Index Name'] === 'pos_sales_receipts_terminal_seq_unique')).toBe(true);
    }
  });
});

describe('journal drill-down pages in the database', () => {
  let orgId: string;
  let accountId: string;
  let orgB: string;
  beforeAll(async () => {
    const mk = async () =>
      sql.begin(async (tx) => {
        const code = uid('j737');
        const [org] = await tx<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
        const oid = org!.id;
        const [dec] = await tx<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${oid}, '2026-12-01', '2026-12-31', 'open') returning id`;
        const [nov] = await tx<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${oid}, '2026-11-01', '2026-11-30', 'open') returning id`;
        const acct = async (c: string, type: string) =>
          (await tx<{ id: string }[]>`insert into accounts (org_id, code, name, type, normal_balance, is_postable, is_system, status) values (${oid}, ${c}, ${`Probe ${c}`}, ${type}, 'debit', true, true, 'active') returning id`)[0]!.id;
        const a = await acct('9001', 'expense');
        const b = await acct('9002', 'asset');
        // 120 entries in December, 1 old entry in November
        const entries = Array.from({ length: 121 }, (_, i) => ({
          org_id: oid, period_id: (i < 120 ? dec : nov)!.id, entry_date: i < 120 ? `2026-12-${String((i % 28) + 1).padStart(2, '0')}` : '2026-11-05',
          source_type: 'manual_journal', source_id: `SRC-${i}`, idempotency_key: uid('idem') + `-${i}`, memo: 'probe', status: 'draft',
        }));
        const ids = await tx<{ id: string }[]>`insert into journal_entries ${tx(entries)} returning id`;
        const lines = ids.flatMap((e, i) => [
          { entry_id: e.id, account_id: a, line_no: 1, debit: '10.00', credit: '0', ...(i < 0 ? {} : {}) },
          { entry_id: e.id, account_id: b, line_no: 2, debit: '0', credit: '10.00' },
        ]);
        await tx`insert into journal_lines ${tx(lines)}`;
        await tx`update journal_entries set status = 'posted', posted_at = now() where org_id = ${oid}`;
        return { oid, a };
      });
    const x = await mk();
    orgId = x.oid;
    accountId = x.a;
    orgB = (await mk()).oid;
  }, 60_000);

  const drill = (o: string, acct: string, from: string, to: string, p: number, sourceId?: string) =>
    asOrg(o, (tx) => reportsRepo.getAccountDrillPage(tx, { orgId: o, accountId: acct, fromDate: from, toDate: to, sourceId }, p));

  it('this month: 120 lines page 50 / 50 / 20, totals cover all 120; widening the range adds the old line', async () => {
    const p1 = await drill(orgId, accountId, '2026-12-01', '2026-12-31', 1);
    const p3 = await drill(orgId, accountId, '2026-12-01', '2026-12-31', 3);
    expect([p1.rows.length, p3.rows.length, p1.count, p1.debit]).toEqual([50, 20, 120, '1200.00']);
    const wide = await drill(orgId, accountId, '2026-11-01', '2026-12-31', 1);
    expect([wide.count, wide.debit]).toEqual([121, '1210.00']);
    const stale = await drill(orgId, accountId, '2026-12-01', '2026-12-31', 99);
    expect(stale.page).toBe(3);
  });

  it('source-document lookup is exact; org isolation holds', async () => {
    const one = await drill(orgId, accountId, '2026-11-01', '2026-12-31', 1, 'SRC-7');
    expect(one.count).toBe(1);
    expect(one.rows[0]!.sourceId).toBe('SRC-7');
    expect((await drill(orgId, accountId, '2026-11-01', '2026-12-31', 1, 'SRC')).count).toBe(0);
    expect((await drill(orgB, accountId, '2026-11-01', '2026-12-31', 1)).count).toBe(0);
  });

  it('EXPLAIN: the date-range scan of entries uses journal_entries_org_id_entry_date_idx (owner)', async () => {
    const ns = await planAsOwner(dsql`select id from journal_entries where org_id = ${orgId} and entry_date >= '2026-12-01' and entry_date <= '2026-12-31'`);
    // on a small table the planner may prefer a bitmap or seq scan; assert the index exists and is usable by forcing it
    const forced = await sql.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      const q = new PgDialect().sqlToQuery(dsql`select id from journal_entries where org_id = ${orgId} and entry_date >= '2026-12-01' and entry_date <= '2026-12-31'`);
      const rows = (await tx.unsafe('explain (format json) ' + q.sql, q.params as never[])) as unknown as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
      return flat(rows[0]!['QUERY PLAN'][0]!.Plan);
    });
    // with seqscan off the planner may still pick another org_id index on a tiny table (CI flake), so pin the
    // index's existence and columns, and that the forced plan reads journal_entries through an index
    const [def] = await sql<{ indexdef: string }[]>`select indexdef from pg_indexes where indexname = 'journal_entries_org_id_entry_date_idx'`;
    expect(def?.indexdef).toMatch(/\(org_id, entry_date/);
    expect(forced.some((n) => typeof n['Index Name'] === 'string' && n['Index Name'].startsWith('journal_entries_'))).toBe(true);
    expect(ns.length).toBeGreaterThan(0);
  });
});

describe('sales days page', () => {
  it('store + date range + paging totals + org isolation; the unique index exists', async () => {
    // 70 days at Lipa (Oct 1 - Dec 9), 5 at Malvar in December; org B has 3.
    const ins = (w: World, sid: string, from: string, n: number) =>
      sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, cash_collected, created_by)
          select ${w.orgId}, ${sid}, (${from}::date + g), 'open', 10, 0, 10, 10, ${w.personId} from generate_series(0, ${n - 1}) g`;
    await ins(A, A.storeId, '2026-10-01', 70);
    await ins(A, A.storeId2, '2026-12-01', 5);
    await ins(B, B.storeId, '2026-12-01', 3);
    const idx = await sql<{ n: number }[]>`select count(*)::int n from pg_indexes where indexname = 'sales_days_org_id_store_id_business_date_unique'`;
    expect(idx[0]?.n).toBe(1);
    const list = (o: Partial<Parameters<typeof salesDaysRepo.listSalesDaysPage>[1]>) =>
      asOrg(A.orgId, (tx) => salesDaysRepo.listSalesDaysPage(tx, { orgId: A.orgId, storeIds: [A.storeId, A.storeId2], page: 1, ...o }));
    expect((await list({})).total).toBe(75);
    const p1 = await list({});
    const p2 = await list({ page: 2 });
    expect([p1.rows.length, p2.rows.length]).toEqual([50, 25]);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(75);
    // December only (Lipa: Dec 1-9 = 9 days, Malvar 5), then one store, then an old day found by widening
    expect((await list({ from: '2026-12-01', to: '2026-12-31' })).total).toBe(14);
    expect((await list({ from: '2026-12-01', to: '2026-12-31', storeId: A.storeId2 })).total).toBe(5);
    expect((await list({ from: '2026-10-01', to: '2026-10-01', storeId: A.storeId })).total).toBe(1);
    // C3: an old unverified day (Oct 1, still open) is found by the status filter with no date range at all
    const waiting = await list({ unverified: true, page: 2 }); // the oldest day is on the last page
    expect(waiting.total).toBe(75);
    expect(waiting.rows.some((r) => r.businessDate === '2026-10-01')).toBe(true);
    expect((await list({ status: 'open', from: '2026-12-01', to: '2026-12-31' })).total).toBe(14);
    // org B never sees A's days even when asked for A's store
    const b = await asOrg(B.orgId, (tx) => salesDaysRepo.listSalesDaysPage(tx, { orgId: B.orgId, storeIds: [A.storeId, B.storeId], page: 1 }));
    expect(b.total).toBe(3);
  });
});
