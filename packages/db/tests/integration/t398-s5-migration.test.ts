/**
 * T-398 S5b (TESTER) -- migration 0218 as a FILE and its registrations. docs/tasks/398-s5/{S5-REFRESH s3,TESTS L0},
 * docs/decisions/ADR-012-hand-authored-migrations.md s5. Real Postgres via TEST_DATABASE_URL for the catalog legs.
 *
 * RED TODAY: no journal entry numbered 0218, no migration file, no registry / classification entry, no schema mirror.
 *
 * ASSUMPTIONS the builder must meet (see the hand-back):
 *   - journal entry idx 218, tag starts "0218_" and names t398 (S5-REFRESH: 0218_t398_s5_inter_entity_shipments), `when` = 1804908707084
 *     (= 0217's 1804822307084 + 86 400 000), breakpoints true.
 *   - RLS_REGISTRY[table] = { scope: 'dual_org_counterparty', counterpartyColumn: 'buyer_org_id', reason } for both tables.
 *   - CUTOVER_CLASSIFICATION[table].class = 'purge' (S5-REFRESH s3.10 "operational, purged per org", spec B4).
 *   - the scheduler_runs_job_check restates EVERY job of the previous list (0216's) plus 'inter_entity_reconcile'; if 0217 (another
 *     lane) adds a job, the builder must merge it -- the leg reads the previous list from the newest earlier migration on disk.
 *   - trade_discrepancies gets disposition 'franchise_credit' (paired with direction 'short') and a nullable inter_entity_shipment_line_id
 *     that is a composite (org_id, inter_entity_shipment_line_id) -> inter_entity_shipment_lines (org_id, id).
 *
 * MUTANTS: lock_timeout not first / RESET missing -> L1; CRLF/BOM/0x08 -> L1; journal `when` off the grid -> L0;
 *   registry kind missing -> G1; classification missing -> G2; job list shortened -> J1; disposition not added -> TD1;
 *   a table created in the scratch DB differently from the catalog -> L2.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { RLS_REGISTRY } from '../../src/rls/registry';
import { SCHEDULER_JOBS } from '../../schema/scheduler';
import { CUTOVER_CLASSIFICATION } from '../../src/cutover/classification';
import { dbUrl, dropDb, MIGRATIONS_FOLDER, withAdmin } from './t398-s3-fixture';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const TABLES = ['inter_entity_shipments', 'inter_entity_shipment_lines'] as const;
const WHEN_0217 = 1804822307084;
const WHEN_0218 = WHEN_0217 + 86_400_000; // 1804908707084

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}
const journal = () => (JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries: JournalEntry[] }).entries;
const entry = () => journal().find((e) => e.tag.startsWith('0218_'));
function text(): string {
  const e = entry();
  expect(e, 'RED today: no journal entry numbered 0218 (the S5b migration does not exist yet)').toBeDefined();
  const f = join(MIGRATIONS_FOLDER, `${e!.tag}.sql`);
  expect(existsSync(f), `${f} missing`).toBe(true);
  return readFileSync(f, 'utf8');
}
const stmts = (t: string) =>
  t.split(/-->\s*statement-breakpoint/).map((s) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim()).filter(Boolean);

describe('L0 -- journal entry', () => {
  it('exactly one 0218 entry: idx 218, tag names t398, version 7, breakpoints true, when = 0217 + 86 400 000 = 1804908707084 (the day grid)', () => {
    const all = journal().filter((e) => e.tag.startsWith('0218_'));
    expect(all.length, 'RED today: no 0218 entry').toBe(1);
    expect(all[0]).toMatchObject({ idx: 218, version: '7', breakpoints: true, when: WHEN_0218 });
    expect(all[0]!.tag).toMatch(/t398/);
    expect(WHEN_0218).toBe(1804908707084);
  });

  // T-492 S2: 0219 now follows 0218, so 0218 is no longer the head; the ordering loop still pins its place.
  it('the 0218 entry is present and the journal stays strictly ordered by when (later migrations may follow it)', () => {
    const j = journal();
    expect(j.filter((e) => e.tag.startsWith('0218_')), '0218 has exactly one journal entry').toHaveLength(1);
    for (let i = 1; i < j.length; i++) expect(j[i]!.when, `${j[i]!.tag} when must exceed ${j[i - 1]!.tag}`).toBeGreaterThan(j[i - 1]!.when);
  });

  it('the file list and the journal agree: every .sql has an entry and every entry has a .sql', () => {
    const files = readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort();
    expect(journal().map((e) => e.tag).sort()).toEqual(files);
  });
});

describe('L1 -- the 0218 migration text (ADR-012 s5)', () => {
  it('LF-only, no BOM, no 0x08 byte (a broken \\b regex), ends with a newline', () => {
    const t = text();
    expect(t.includes('\r'), 'CRLF').toBe(false);
    expect(t.charCodeAt(0), 'BOM').not.toBe(0xfeff);
    expect(t.includes(String.fromCharCode(8)), 'a backspace byte').toBe(false);
    expect(t.endsWith('\n')).toBe(true);
  });

  it("the first statement is SET LOCAL lock_timeout = '5s' and the last is RESET lock_timeout (kills: either missing or out of place)", () => {
    const s = stmts(text());
    expect(s[0] ?? '').toMatch(/^SET LOCAL lock_timeout\s*=\s*'5s'/i);
    expect(s[s.length - 1] ?? '', 'RESET last').toMatch(/^RESET lock_timeout/i);
  });

  it('the header names T-398 S5 and the rulings it implements (R5, A3, A4, A6, C5) and states the lock it takes on the live tables it ALTERs', () => {
    const header = text().split('\n').filter((l) => l.trim().startsWith('--')).join('\n');
    expect(header).toMatch(/T-398/);
    expect(header).toMatch(/S5/);
    for (const r of ['A3', 'A4', 'A6', 'C5']) expect(header, `header should cite ${r}`).toMatch(new RegExp(r));
    expect(header).toMatch(/deliveries/);
    expect(header).toMatch(/lock/i);
  });

  it('it creates both tables, ENABLEs and FORCEs RLS on both, and creates the three definer functions with SECURITY DEFINER', () => {
    const t = text();
    for (const tbl of TABLES) {
      expect(t, `${tbl} not created`).toMatch(new RegExp(`CREATE TABLE "?${tbl}"?`, 'i'));
      expect(t, `${tbl}: ENABLE ROW LEVEL SECURITY`).toMatch(new RegExp(`ALTER TABLE "?${tbl}"? ENABLE ROW LEVEL SECURITY`, 'i'));
      expect(t, `${tbl}: FORCE ROW LEVEL SECURITY`).toMatch(new RegExp(`ALTER TABLE "?${tbl}"? FORCE ROW LEVEL SECURITY`, 'i'));
    }
    for (const fn of ['receive_inter_entity_shipment', 'inter_entity_buyer_posted', 'inter_entity_counterparty_balance']) {
      expect(t, `${fn} not created`).toMatch(new RegExp(`FUNCTION\\s+"?${fn}"?`, 'i'));
      expect(t, `${fn}: REVOKE ... FROM PUBLIC`).toMatch(new RegExp(`REVOKE\\s+(ALL|EXECUTE)[^;]*${fn}[^;]*FROM\\s+PUBLIC`, 'is'));
    }
    expect((t.match(/SECURITY DEFINER/gi) ?? []).length, 'three definer functions').toBeGreaterThanOrEqual(3);
    expect((t.match(/SET search_path/gi) ?? []).length, 'search_path pinned on each').toBeGreaterThanOrEqual(3);
  });

  it('every table it ALTERs is one the plan names; it drops nothing (additive: no DROP TABLE / DROP COLUMN)', () => {
    const t = text();
    expect(t).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
    const altered = [...t.matchAll(/ALTER TABLE\s+(?:ONLY\s+)?"?([a-z_]+)"?/gi)].map((m) => m[1]!.toLowerCase());
    const allowed = new Set(['inter_entity_shipments', 'inter_entity_shipment_lines', 'deliveries', 'suppliers', 'customers', 'scheduler_runs', 'trade_discrepancies', 'supplier_invoices']); // T-398 S5d QI-2 (0218): supplier_invoices gains system_made + shipment link
    expect([...new Set(altered)].filter((x) => !allowed.has(x)), 'a table the plan does not touch').toEqual([]);
  });

  it('it contains no float type and no "double precision" / "real"', () => {
    expect(text()).not.toMatch(/\b(double precision|float4|float8|real)\b/i);
  });
});

describe('L2 -- 0218 applies from zero on a scratch database and yields the catalog the behaviour legs assume', () => {
  it('migrate() through the whole journal succeeds; both tables, three definer functions, the new columns exist', async () => {
    const name = `shareat_t398s5_test_${Date.now()}`;
    await dropDb(url, name);
    await withAdmin(url, (a) => a.unsafe(`CREATE DATABASE "${name}"`));
    const s = postgres(dbUrl(url, name), { max: 2 });
    try {
      await migrate(drizzle(s), { migrationsFolder: MIGRATIONS_FOLDER });
      const t = await s<{ relname: string }[]>`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname = any(${TABLES as unknown as string[]})`;
      expect(t.map((r) => r.relname).sort(), 'RED today: 0218 absent').toEqual([...TABLES].sort());
      const f = await s<{ proname: string }[]>`select proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('receive_inter_entity_shipment', 'inter_entity_buyer_posted', 'inter_entity_counterparty_balance')`;
      expect(f.length).toBe(3);
      const c = await s<{ table_name: string; column_name: string }[]>`
        select table_name, column_name from information_schema.columns where table_schema = 'public'
         and ((table_name = 'deliveries' and column_name = 'inter_entity_shipment_id') or (table_name = 'suppliers' and column_name = 'counterparty_org_id')
           or (table_name = 'customers' and column_name = 'credit_terms_days') or (table_name = 'trade_discrepancies' and column_name = 'inter_entity_shipment_line_id'))`;
      expect(c.length, JSON.stringify(c)).toBe(4);
    } finally {
      await s.end({ timeout: 5 });
      await dropDb(url, name);
    }
  }, 240_000);
});

describe('J -- scheduler_runs_job_check restates the whole list and adds inter_entity_reconcile (T-398 S5e)', () => {
  it('J1 the live constraint admits every job the previous migration listed PLUS inter_entity_reconcile, equals SCHEDULER_JOBS (16 jobs since T-673 S2 migration 0309) (kills: list shortened, job left out of the CHECK)', async () => {
    const [c] = await sql<{ def: string }[]>`select pg_get_constraintdef(oid) def from pg_constraint where conname = 'scheduler_runs_job_check' and conrelid = 'scheduler_runs'::regclass`;
    expect(c, 'constraint missing').toBeDefined();
    // T-398 S5e: inter_entity_reconcile is back in the CHECK and in SCHEDULER_JOBS
    expect(c!.def, 'inter_entity_reconcile must be admitted by the live CHECK').toContain("'inter_entity_reconcile'");
    expect(SCHEDULER_JOBS as readonly string[], 'inter_entity_reconcile is in SCHEDULER_JOBS').toContain('inter_entity_reconcile');
    const live = [...c!.def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect([...new Set(live)].sort(), 'the live list is exactly SCHEDULER_JOBS (16 jobs)').toEqual([...SCHEDULER_JOBS].sort());
    expect(SCHEDULER_JOBS.length).toBe(18); // T-735 S1: 17 -> 18 (replay_drift_check, migration 0338). T-717 S1: 16 -> 17 (daily_review, migration 0320). // 16 since T-673 S2's sold_out_day_start (migration 0309 restates the list)
    // previous list = the newest migration BEFORE 0218 that restates the constraint
    const files = readdirSync(MIGRATIONS_FOLDER).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !f.startsWith('0218_')).sort().reverse();
    const prior = files.find((f) => /scheduler_runs_job_check"?\s*\n?\s*CHECK/i.test(readFileSync(join(MIGRATIONS_FOLDER, f), 'utf8')));
    expect(prior, 'a prior migration restating the job list').toBeDefined();
    const src = readFileSync(join(MIGRATIONS_FOLDER, prior!), 'utf8');
    const block = src.slice(src.search(/ADD CONSTRAINT "scheduler_runs_job_check"/i));
    const list = [...block.slice(0, block.indexOf(';')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(list.length, 'parsed the previous job list').toBeGreaterThan(10);
    for (const job of list) expect(c!.def, `job ${job} dropped from the check`).toContain(`'${job}'`);
  });

  it('J1b T-398 S5e: migration 0218 and the Drizzle mirror (schema/scheduler.ts) both list inter_entity_reconcile in their scheduler_runs_job_check, in step with SCHEDULER_JOBS (kills: one of the three left behind)', () => {
    const mig = readFileSync(join(MIGRATIONS_FOLDER, '0218_t398_s5_inter_entity_shipments.sql'), 'utf8');
    const m = mig.slice(mig.search(/ADD CONSTRAINT "scheduler_runs_job_check"/i));
    const migList = [...m.slice(0, m.indexOf(';')).matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
    expect(migList, '0218 CHECK lists the job').toContain('inter_entity_reconcile');
    // T-673 S2: 0218's list is the 15 jobs of its day; sold_out_day_start was added later by 0309 (the live-list case J1 holds the full 16).
    expect([...new Set(migList)].sort(), '0218 CHECK = SCHEDULER_JOBS as of 0218').toEqual([...SCHEDULER_JOBS].filter((j) => j !== 'sold_out_day_start' && j !== 'daily_review' && j !== 'replay_drift_check').sort());
    const sch = readFileSync(join(__dirname, '..', '..', 'schema', 'scheduler.ts'), 'utf8');
    const at = sch.indexOf("'scheduler_runs_job_check'");
    const code = sch.slice(at).split(String.fromCharCode(10)).find((l) => l.includes('${t.job} in (')) ?? '';
    const schList = [...code.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
    expect(schList, 'the Drizzle CHECK lists the job').toContain('inter_entity_reconcile');
    expect([...new Set(schList)].sort(), 'the Drizzle CHECK = SCHEDULER_JOBS').toEqual([...SCHEDULER_JOBS].sort());
  });
});

describe('TD -- trade_discrepancies learns franchise_credit (QO-2 a)', () => {
  it('TD1 the disposition CHECK admits franchise_credit and still admits every old disposition; the direction CHECK pairs it with short', async () => {
    const defs = await sql<{ conname: string; def: string }[]>`select conname, pg_get_constraintdef(oid) def from pg_constraint where conrelid = 'trade_discrepancies'::regclass and contype = 'c'`;
    const disp = defs.find((d) => d.conname === 'trade_discrepancies_disposition_check');
    expect(disp, 'disposition check missing').toBeDefined();
    expect(disp!.def, 'RED today').toContain('franchise_credit');
    for (const old of ['loss', 'charge', 'late_receipt', 'extra_dispatch', 'return', 'audit']) expect(disp!.def, `old disposition ${old} dropped`).toContain(`'${old}'`);
    const dir = defs.find((d) => d.conname === 'trade_discrepancies_disposition_direction_check');
    expect(dir!.def, 'direction pairing').toMatch(/franchise_credit/);
  });

  it('TD2 inter_entity_shipment_line_id is nullable and composite (org_id, inter_entity_shipment_line_id) -> inter_entity_shipment_lines (org_id, id)', async () => {
    const col = await sql<{ is_nullable: string }[]>`select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'trade_discrepancies' and column_name = 'inter_entity_shipment_line_id'`;
    expect(col.length, 'RED today: column missing').toBe(1);
    expect(col[0]!.is_nullable).toBe('YES');
    const fk = await sql<{ cols: string[]; pcols: string[]; parent: string }[]>`
      select array(select attname from unnest(c.conkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by o) cols,
             array(select attname from unnest(c.confkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by o) pcols,
             c.confrelid::regclass::text parent
      from pg_constraint c where c.contype = 'f' and c.conrelid = 'trade_discrepancies'::regclass`;
    expect(fk.some((f) => f.cols.join() === 'org_id,inter_entity_shipment_line_id' && f.pcols.join() === 'org_id,id' && f.parent === 'inter_entity_shipment_lines'), JSON.stringify(fk)).toBe(true);
  });
});

describe('G -- registrations: RLS registry kind, cutover classification, census, Drizzle mirror', () => {
  it.each(TABLES)('G1 %s is in RLS_REGISTRY with scope dual_org_counterparty and counterpartyColumn buyer_org_id (A10)', (t) => {
    const e = RLS_REGISTRY[t] as unknown as { scope: string; counterpartyColumn?: string; reason: string } | undefined;
    expect(e, `${t}: RED today, no RLS registry entry`).toBeDefined();
    expect(e!.scope).toBe('dual_org_counterparty');
    expect(e!.counterpartyColumn).toBe('buyer_org_id');
    expect(e!.reason.length).toBeGreaterThan(30);
  });

  it('G1b the RlsScope union and RlsEntry in registry.ts declare the new kind and its counterpartyColumn field', () => {
    const src = readFileSync(join(MIGRATIONS_FOLDER, '..', 'src', 'rls', 'registry.ts'), 'utf8');
    expect(src, "RlsScope must include 'dual_org_counterparty'").toMatch(/'dual_org_counterparty'/);
    expect(src).toMatch(/counterpartyColumn/);
  });

  // T-398 S6 (K8): the kind is now also used by the two franchise tables (franchise_agreements, franchise_access_log), still a closed list of four.
  it('G1c only these two shipment tables plus the two franchise tables (T-398 S6) and licence_agreements (T-693) use the new kind (it is not a general escape hatch)', () => {
    const users = Object.entries(RLS_REGISTRY).filter(([, e]) => (e as unknown as { scope: string }).scope === 'dual_org_counterparty').map(([t]) => t).sort();
    expect(users, 'RED today: none').toEqual([...TABLES, 'franchise_access_log', 'franchise_agreements', 'licence_agreements'].sort());
  });

  it.each(TABLES)('G2 %s is classified in CUTOVER_CLASSIFICATION as purge, with a reason (operational, purged per org)', (t) => {
    const e = CUTOVER_CLASSIFICATION[t];
    expect(e, `${t}: RED today, no cutover classification`).toBeDefined();
    expect(e!.class).toBe('purge');
    expect(e!.reason.length).toBeGreaterThan(30);
  });

  it('G3 census restated: every public base table has an RLS registry entry and a cutover classification (the build guard, as a catalog sweep)', async () => {
    const t = await sql<{ relname: string }[]>`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relispartition and relname not like '\_\_drizzle%'`;
    const names = t.map((r) => r.relname);
    expect(names, 'RED today: the shipment tables absent').toEqual(expect.arrayContaining([...TABLES]));
    expect(names.filter((n) => !(n in RLS_REGISTRY)), 'tables with no RLS registry entry').toEqual([]);
    expect(names.filter((n) => !(n in CUTOVER_CLASSIFICATION)), 'tables with no cutover classification').toEqual([]);
  });

  it('G4 the Drizzle mirror: schema/inter-entity.ts exists and the NOTE comments name migration 0218 in the changed schemas', () => {
    const dir = join(MIGRATIONS_FOLDER, '..', 'schema');
    expect(existsSync(join(dir, 'inter-entity.ts')), 'RED today: schema/inter-entity.ts missing').toBe(true);
    for (const f of ['suppliers.ts', 'customers.ts', 'deliveries.ts', 'trade-discrepancies.ts', 'scheduler.ts']) {
      expect(readFileSync(join(dir, f), 'utf8'), `${f}: no 0218 NOTE`).toMatch(/0218/);
    }
    expect(readFileSync(join(dir, 'index.ts'), 'utf8'), 'schema/index.ts must export inter-entity').toMatch(/inter-entity/);
  });

  it('G5 the repo file exists and holds the SQL (packages/db/src/repo/inter-entity.ts); the domain does not write SQL for these tables', () => {
    expect(existsSync(join(MIGRATIONS_FOLDER, '..', 'src', 'repo', 'inter-entity.ts')), 'RED today: repo/inter-entity.ts missing').toBe(true);
  });
});
