import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toBusinessDate } from '../../packages/core/src/datetime';
import { applyPurge, planPurge } from '../../packages/db/src/cutover/purge';
import { isTestDatabaseUrl } from '../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../helpers/redact-db-url';
import { auditDumpFor, freshDumpDir, type AuditDump } from './t402-s3-audit-dump';

/** The clean start cannot erase a posted opening: `applyPurge` refuses once the books are open. */
config({ path: '.env.local' });

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(base)) throw new Error(`Refusing to run against ${redactDbUrl(base)} - name must contain "_test".`);

const DB = `shareat_guard_test_${Date.now()}`;
const urlFor = (db: string): string => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};
const URL_DB = urlFor(DB);
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const AS_OF = '2027-01-01';
const OPEN_DAY = toBusinessDate(new Date('2027-01-01T04:00:00Z'));

type Tx = postgres.TransactionSql;
interface Org {
  name: string;
  orgId: string;
  personId: string;
  storeId: string;
}

let sql: postgres.Sql;
let a: Org;
let b: Org;
let dump: AuditDump;

async function seedOrg(name: string): Promise<Org> {
  const code = `${name.replace(/\W/g, '')}-${Date.now()}`;
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${name}, ${code}) returning id`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${o!.id}, 'Admin') returning id`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${o!.id}, ${code}, 'S') returning id`;
  for (const [c, type, normal] of [['1110', 'asset', 'debit'], ['3300', 'equity', 'credit']] as const) {
    await sql`insert into accounts (org_id, code, name, type, normal_balance, is_postable, is_system, status)
              values (${o!.id}, ${c}, ${c}, ${type}, ${normal}, true, true, 'active')`;
  }
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${o!.id}, '2027-01-01', '2027-01-31', 'open')`;
  return { name, orgId: o!.id, personId: p!.id, storeId: s!.id };
}

async function entry(tx: Tx, o: Org, source: string, status: 'draft' | 'posted' | 'reversed'): Promise<void> {
  const [period] = await tx<{ id: string }[]>`select id from fiscal_periods where org_id = ${o.orgId}`;
  const [e] = await tx<{ id: string }[]>`
    insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, idempotency_key, memo, status)
    values (${o.orgId}, ${OPEN_DAY}, ${period!.id}, ${source}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, 'guard', 'draft')
    returning id`;
  for (const [n, code, debit, credit] of [[1, '1110', '100.00', '0'], [2, '3300', '0', '100.00']] as const) {
    await tx`insert into journal_lines (entry_id, line_no, account_id, debit, credit, store_id)
             select ${e!.id}, ${n}, id, ${debit}, ${credit}, ${o.storeId} from accounts where org_id = ${o.orgId} and code = ${code}`;
  }
  if (status === 'draft') return;
  await tx`update journal_entries set status = 'posted', posted_at = now(), posted_by = ${o.personId} where id = ${e!.id}`;
  if (status === 'reversed') await tx`update journal_entries set status = 'reversed' where id = ${e!.id}`;
}

async function cutoverStep(tx: Tx, o: Org, code: string): Promise<void> {
  await tx`insert into cutover_steps (org_id, store_id, step_code, completion, note, completed_by)
           values (${o.orgId}, null, ${code}, 'performed', 'guard', ${o.personId})`;
}

async function link(tx: Tx, o: Org, state: 'landed' | 'refused'): Promise<void> {
  const [run] = await tx<{ id: string }[]>`
    insert into v1_replay_runs (org_id, started_by, kinds, date_from, date_to, mode)
    values (${o.orgId}, ${o.personId}, array['sales_day'], '2027-01-01', '2027-01-01', 'replay') returning id`;
  const landed = state === 'landed';
  await tx`insert into v1_replay_links (org_id, run_id, kind, v1_path, v1_hash, state, v2_table, v2_id, reason)
           values (${o.orgId}, ${run!.id}, 'sales_day', ${crypto.randomUUID()}, 'h', ${state},
                   ${landed ? 'sales_days' : null}, ${landed ? crypto.randomUUID() : null}, ${landed ? null : 'no'})`;
}

const performedBy = (): Record<string, string> => ({ [a.orgId]: a.personId, [b.orgId]: b.personId });

async function counts(s: postgres.ISql): Promise<Record<string, number>> {
  const [r] = await s<Record<string, number>[]>`
    select (select count(*) from journal_entries)::int as entries, (select count(*) from journal_lines)::int as lines,
           (select count(*) from cutover_steps)::int as steps, (select count(*) from v1_replay_links)::int as links,
           (select count(*) from persons)::int as persons`;
  return { ...r! };
}

class Rollback extends Error {}
interface Attempt {
  error: (Error & { userMessage?: string }) | null;
  before: Record<string, number>;
  after: Record<string, number>;
  opened: readonly string[];
}

/** Seed, try the purge in a savepoint, then roll everything back. */
async function attempt(seed: (tx: Tx) => Promise<void>, opts: { rehearsal?: boolean } = {}): Promise<Attempt> {
  let out: Attempt | undefined;
  await sql
    .begin(async (tx) => {
      await seed(tx);
      await tx`set constraints all immediate`; // or TRUNCATE refuses: pending trigger events
      const before = await counts(tx);
      const opened = (await planPurge(tx, AS_OF)).opened;
      let error: Attempt['error'] = null;
      let after = before;
      try {
        await tx.savepoint(async (sp) => {
          await applyPurge(sp, await planPurge(sp, AS_OF), { performedBy: performedBy(), auditDump: dump, ...opts });
          after = await counts(sp);
          throw new Rollback();
        });
      } catch (e) {
        if (!(e instanceof Rollback)) {
          error = e as Attempt['error'];
          after = await counts(tx);
        }
      }
      out = { error, before, after, opened };
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
  return out!;
}

function expectRefused(r: Attempt, ...found: RegExp[]): string {
  expect(r.error, 'the purge is refused').not.toBeNull();
  const msg = r.error!.userMessage ?? r.error!.message;
  expect(msg).toMatch(/^REFUSED\. Nothing was changed\./);
  expect(msg).toMatch(/restore/i);
  for (const f of found) {
    expect(msg).toMatch(f);
    expect(r.opened.join('\n'), 'the dry run shows the same finding').toMatch(f);
  }
  expect(r.after).toEqual(r.before);
  return msg;
}

async function commitPurge(auditDump?: AuditDump): Promise<void> {
  const d = auditDump ?? (await auditDumpFor(URL_DB, AS_OF));
  await sql.begin(async (tx) => applyPurge(tx, await planPurge(tx, AS_OF), { performedBy: performedBy(), auditDump: d }));
}

beforeAll(async () => {
  const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`create database "${DB}"`);
  } finally {
    await admin.end();
  }
  sql = postgres(URL_DB, { max: 1, onnotice: () => {} });
  await migrate(drizzle(sql), { migrationsFolder: join(ROOT, 'packages/db/migrations') });
  a = await seedOrg('Alpha Foods');
  b = await seedOrg('Bravo Franchise');
  dump = await auditDumpFor(URL_DB, AS_OF);
}, 300_000);

afterAll(async () => {
  await sql?.end();
  const admin = postgres(urlFor('postgres'), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists "${DB}" with (force)`);
  } finally {
    await admin.end();
  }
}, 120_000);

describe('the purge refuses once the books are open', () => {
  it('a posted opening balance', async () => {
    const msg = expectRefused(await attempt((tx) => entry(tx, a, 'opening_balance', 'posted')), /1 posted opening balance entry \(Alpha Foods\)/);
    expect(msg).not.toMatch(/C5|replay/);
  }, 120_000);

  it('an opening that was posted and later reversed', async () => {
    expectRefused(await attempt((tx) => entry(tx, a, 'opening_balance', 'reversed')), /posted opening balance entry/);
  }, 120_000);

  it('step C5 alone', async () => {
    expectRefused(await attempt((tx) => cutoverStep(tx, a, 'C5')), /opening step C5 recorded \(Alpha Foods\)/);
  }, 120_000);

  it('a landed replay record, and says a practice replay is wiped first', async () => {
    const msg = expectRefused(await attempt((tx) => link(tx, a, 'landed')), /1 landed v1 replay record \(Alpha Foods\)/);
    expect(msg).toMatch(/--wipe/);
  }, 120_000);

  it('a second company alone', async () => {
    const msg = expectRefused(await attempt((tx) => entry(tx, b, 'opening_balance', 'posted')), /Bravo Franchise/);
    expect(msg).not.toMatch(/Alpha Foods/);
  }, 120_000);

  it('names everything it found, counted per company', async () => {
    const msg = expectRefused(
      await attempt(async (tx) => {
        await entry(tx, a, 'opening_balance', 'posted');
        await entry(tx, a, 'opening_balance', 'posted');
        await entry(tx, b, 'opening_balance', 'posted');
        await cutoverStep(tx, b, 'C5');
        await link(tx, b, 'landed');
      }),
      /2 posted opening balance entries \(Alpha Foods\)/,
      /1 posted opening balance entry \(Bravo Franchise\)/,
      /C5 recorded \(Bravo Franchise\)/,
      /landed v1 replay record \(Bravo Franchise\)/,
    );
    expect(msg, 'wiping a replay is no way back once the opening is posted').not.toMatch(/--wipe/);
  }, 120_000);

  it('a rehearsal is refused too', async () => {
    expectRefused(await attempt((tx) => cutoverStep(tx, a, 'C5'), { rehearsal: true }), /C5/);
  }, 120_000);

  it('is refused before the dump is looked at', async () => {
    let msg = '';
    await sql
      .begin(async (tx) => {
        await cutoverStep(tx, a, 'C5');
        await applyPurge(tx, await planPurge(tx, AS_OF), { performedBy: performedBy(), auditDump: { ...dump, sha256: 'bad' } }).catch((e: { userMessage?: string }) => {
          msg = e.userMessage ?? '';
        });
        throw new Rollback();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Rollback)) throw e;
      });
    expect(msg).toMatch(/books are already open/);
  }, 120_000);
});

describe('the purge is allowed while the books are not open', () => {
  it('a clean database', async () => {
    const r = await attempt(async () => {});
    expect(r.error).toBeNull();
    expect(r.opened).toEqual([]);
  }, 120_000);

  it('a draft opening, another posted entry, step C2 and a refused replay record', async () => {
    const r = await attempt(async (tx) => {
      await entry(tx, a, 'opening_balance', 'draft');
      await entry(tx, a, 'manual_journal', 'posted');
      await cutoverStep(tx, a, 'C2');
      await link(tx, a, 'refused');
    });
    expect(r.error).toBeNull();
    expect(r.opened).toEqual([]);
    expect(r.after.entries).toBe(0);
  }, 120_000);
});

describe('row security cannot blind the guard', () => {
  async function asAppRole(skipPreflightForTest: boolean): Promise<{ error: string; opened: readonly string[] }> {
    let error = '';
    let opened: readonly string[] = [];
    await sql
      .begin(async (tx) => {
        await entry(tx, a, 'opening_balance', 'posted');
        const plan = await planPurge(tx, AS_OF);
        const [me] = await tx<{ u: string }[]>`select current_user as u`;
        const role = `guard_blind_${Date.now()}`;
        await tx.unsafe(`create role "${role}" nosuperuser nobypassrls`);
        await tx.unsafe(`grant usage on schema public to "${role}"`);
        await tx.unsafe(`grant select, insert, update, delete, truncate on all tables in schema public to "${role}"`);
        await tx.unsafe(`grant select on all sequences in schema public to "${role}"`);
        await tx.unsafe(`set local role "${role}"`);
        opened = (await planPurge(tx, AS_OF)).opened;
        await tx
          .savepoint((sp) => applyPurge(sp, plan, { performedBy: performedBy(), auditDump: dump, skipPreflightForTest }))
          .catch((e: { message: string; userMessage?: string }) => {
            error = e.userMessage ?? e.message;
          });
        await tx.unsafe(`set local role "${me!.u}"`);
        expect((await counts(tx)).entries).toBe(1);
        throw new Rollback();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Rollback)) throw e;
      });
    return { error, opened };
  }

  it('the preflight refuses the role, and the dry run does not call the books clean', async () => {
    const r = await asAppRole(false);
    expect(r.error).toMatch(/subject to row-level security/);
    expect(r.opened.join(' ')).toMatch(/cannot be checked/);
  }, 120_000);

  it('past the preflight the guard fails loudly instead of seeing no rows', async () => {
    expect((await asAppRole(true)).error).toMatch(/row-level security/i);
  }, 120_000);
});

/** These commit, so they run last and in order. */
describe('the first purge can be repeated until the books open', () => {
  it('a failed first try, then a purge, then another purge with nothing posted', async () => {
    const good = await auditDumpFor(URL_DB, AS_OF);
    await expect(commitPurge({ ...good, sha256: 'bad' })).rejects.toThrow(/auditDump/);
    await commitPurge(good);
    await commitPurge();
    expect((await sql`select 1 from cutover_steps where step_code = 'C2'`).length).toBe(2);
  }, 300_000);

  it('the command: dry run reports and succeeds; --rehearse and --apply refuse and keep the opening', async () => {
    await sql.begin((tx) => entry(tx, a, 'opening_balance', 'posted'));
    const reports = mkdtempSync(join(tmpdir(), 'shareat-guard-report-'));
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(ROOT, 'node_modules/tsx/dist/cli.mjs'), join(ROOT, 'scripts/cutover-purge.ts'), '--confirm-database', DB, ...args], {
        cwd: ROOT,
        env: { ...process.env, DATABASE_URL: URL_DB, CUTOVER_PURGE_REPORT_DIR: reports, CUTOVER_PURGE_BY: '' },
        encoding: 'utf8',
      });

    const dry = run();
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toMatch(/1 posted opening balance entry \(Alpha Foods\)/);
    expect(dry.stdout).toMatch(/DRY RUN/);

    for (const mode of ['--rehearse', '--apply']) {
      const r = run(mode, '--as-of', AS_OF, '--by', `${a.personId},${b.personId}`, '--dump-dir', freshDumpDir('guard'));
      expect(r.status, r.stdout).toBe(1);
      expect(r.stderr).toMatch(/REFUSED\. Nothing was changed\. The books are already open/);
      expect(r.stdout).not.toMatch(/Purge committed|Rehearsal passed/);
    }
    expect((await counts(sql)).entries).toBe(1);
  }, 300_000);
});
