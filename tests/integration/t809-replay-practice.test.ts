/**
 * T-809 - the replay practice command end to end on a made-up copy: the real start, migrate, predump, purge and replay child, with a fake v1 behind the child.
 * The copy is a clone of the emptied lane database named `shareat_rehearsal_*` on the same LOCAL server, dropped afterwards. Every name and figure is made up.
 * The four runs share one copy and are steps of one story, so they run in order in this file.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isTestDatabaseUrl } from '../../scripts/lib/test-db-name.mjs';
import { realSpawn, type SpawnFn } from '../../scripts/lib/rehearsal/children';
import { practiceChildEnv, runPractice, type ChildResult, type WipeResult } from '../../scripts/lib/rehearsal/practice';
import { seedChartOfAccounts } from '../../packages/db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../packages/db/seed/expense-categories';
import { posV1SalesBody, posV1SoldItemsBody } from '../../packages/db/src/pos-v1/fixtures';
import { D1_FIGURES, D1_SOLD_ITEMS, seedTestTenders } from '../../packages/domain/tests/integration/_fixtures/pos-day';
import { emptyTestDatabase } from './t390-real-purge';

const url = process.env.TEST_DATABASE_URL!;
if (!isTestDatabaseUrl(url)) throw new Error('TEST_DATABASE_URL must name a _test database.');
if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('T-809 clones a database: a local server only.');

const urlOf = (db: string): string => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};
const laneName = decodeURIComponent(new URL(url).pathname.slice(1));
const dbName = `shareat_rehearsal_${String(10_000_000 + Math.floor(Math.random() * 89_999_999))}`;
const copyUrl = urlOf(dbName);
// The test's own domain calls (a person verifying a day) go to the copy; the pool opens lazily, so this is early enough.
process.env.DATABASE_URL = copyUrl;
process.env.SYSTEM_DATABASE_URL = copyUrl;

const repoRoot = path.resolve(__dirname, '../..');
const work = mkdtempSync(path.join(tmpdir(), 't809-it-'));
const journalDir = path.join(work, 'journal');
const keyFile = path.join(work, 'v1-key.json');
const STAFF = ['Test Admin', 'Test Manager', 'Test Anna', 'Test Ben', 'Test Meat Co'];
const FORBIDDEN = ['FIREBASE_SERVICE_ACCOUNT_KEY', 'FIREBASE_STORAGE_BUCKET', 'FIREBASE_PROJECT_ID', 'SPACES_KEY', 'POS_API_URL', 'CAPTURE_ERP_SA_KEY_FILE', 'AI_KEYS_MASTER_KEY', 'BACKUP_HEARTBEAT_URL'];
const KINDS = ['sales_day', 'remittance', 'supplier_invoice', 'expense', 'cash_request', 'supplier_payment', 'advance', 'advance_repayment', 'cash_transfer'];

let sql: postgres.Sql;
let admin: postgres.Sql;
const w = { orgId: '', storeId: '', adminId: '' };

async function seedWorld(): Promise<void> {
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Made-up Org', 't809') returning id`;
  w.orgId = o!.id;
  await seedChartOfAccounts(sql, w.orgId);
  await seedExpenseCategories(sql, w.orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status)
    select ${w.orgId}::uuid, d::date, (d + interval '1 month' - interval '1 day')::date, 'open' from generate_series('2026-12-01'::date, '2028-12-01'::date, '1 month') d`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${w.orgId}, 'T809', 'Made-up Store', '2020-01-01') returning id`;
  w.storeId = s!.id;
  const person = async (name: string, role: string, code?: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${w.storeId}, 'manual')`;
    if (code) {
      await sql`insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
        values (${w.orgId}, ${p!.id}, ${w.storeId}, ${code}, '2025-01-01', 'regular', ${p!.id})`;
    }
    return p!.id;
  };
  w.adminId = await person('Test Admin', 'admin');
  await person('Test Manager', 'manager');
  const anna = await person('Test Anna', 'staff', 'SE-8090001');
  const ben = await person('Test Ben', 'staff', 'SE-8090002');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${w.orgId}, ${w.storeId}, 'Walk-in', true) returning id`;
  await sql`insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
    values (${w.orgId}, ${w.storeId}, 'pos-t809', 'POS store', ${ch!.id}, 'vat_inclusive', 'V1T809', ${w.adminId})`;
  const account = async (instrument: string, custodian: string) =>
    (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`)[0]!.id;
  const wallet = await account('ewallet', 'cashier');
  await seedTestTenders(sql, { orgId: w.orgId, storeId: w.storeId, walletAccountId: wallet });
  const link = (entity: string, v1Id: string, v2Id: string) => sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, ${entity}, '', ${v1Id}, ${v2Id}, ${w.adminId})`;
  await link('money_account', 'cash__cashier', await account('cash', 'cashier'));
  await link('money_account', 'cash__office', await account('cash', 'office'));
  await link('money_account', 'online__W', wallet);
  await link('person', 'V1BEN', ben);
  await link('person', 'loginAnna', anna);
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, status, credit_terms_days, created_by) values (${w.orgId}, 'Test Meat Co', 'active', 30, ${w.adminId}) returning id`;
  await link('supplier', 'SUP-A', sup!.id);
}

const at = (day: string) => Date.parse(`${day}T12:00:00+08:00`);
const transfer = (id: string, day: string, from: string, to: string, amount: number, made: string) => ({
  path: `stores/V1T809/transfers/${id}`,
  data: {
    id, storeId: 'V1T809', businessDate: day, sourceAccountId: from, sourceAccountLabel: 'From', targetAccountId: to, targetAccountLabel: 'To', amount,
    feeAmount: 0, feeAccountId: null, feeAccountLabel: null, reason: 'Made up', status: 'posted', createdAtMs: at(made), createdByUid: 'u1',
  },
});
const staffMove = (id: string, txType: string, day: string, amount: number) => ({
  path: `stores/V1T809/salaryAdvances/${id}`,
  data: { id, staffId: 'V1BEN', staffName: 'Test Ben', txType, dayKey: day, totalAmount: amount, payments: [{ method: 'cash', amount }], reason: 'Made up' },
});
/** One record of every kind, December 2026. */
const V1_DOCS = [
  { path: 'stores/V1T809/salesDays/2026-12-01', data: { status: 'remitted', totalSales: 1100, actualRemittanceCash: 1050, remittedAt: 1 } },
  transfer('handover', '2026-12-01', 'cash__cashier', 'cash__office', 1050, '2026-12-02'),
  { path: 'stores/V1T809/receipts/R1', data: { supplierId: 'SUP-A', receiptNo: 'INV-R1', receiptDate: '2026-12-05', totalAmount: 1200, status: 'verified', receiptPhotoUrl: 'gs://v1/r.jpg' } },
  {
    path: 'stores/V1T809/expenses/E1',
    data: { dayKey: '2026-12-05', totalAmount: 1200, receiptId: 'R1', supplierId: 'SUP-A', expenseEntryGroup: 'COGS', category: 'Meat', particulars: 'Pork belly', payments: [{ method: 'credit', amount: 1200 }], status: 'posted' },
  },
  { path: 'stores/V1T809/suppliers/SUP-A/payments/P1', data: { dayKey: '2026-12-06', amount: 1200, allocations: [{ apId: 'E1', amountApplied: 1200 }], paymentSource: 'cashier', paymentMethodCode: 'cash', allocatedAmount: 1200 } },
  {
    path: 'stores/V1T809/cashRequests/CR1',
    data: {
      id: 'CR1', storeId: 'V1T809', dayKey: '2026-12-07', requestDate: 1, requestedAmount: 500, releasedAmount: 500, status: 'closed', purpose: 'Market run',
      requesterUid: 'loginAnna', requesterName: 'Test Anna', releaseSource: 'office', returnAmount: 120, returnTarget: 'cashier', returnedDayKey: '2026-12-07', varianceAmount: 0, decisionLocked: true,
    },
  },
  staffMove('AD1', 'salary_advance', '2026-12-07', 300),
  staffMove('RP1', 'repayment', '2026-12-08', 100),
  transfer('topup', '2026-12-08', 'cash__office', 'cash__cashier', 300, '2026-12-08'),
];

/** The child's runs, so one can be made to fail the way a stopped command would. */
let failNextRun = false;
const spawned: string[] = [];
const spawn: SpawnFn = async (call) => {
  spawned.push(call.args.join(' '));
  const input = call.args.find((a) => a.endsWith('.practice-input.json'));
  if (input && failNextRun && (JSON.parse(readFileSync(input, 'utf8')) as { mode: string }).mode === 'run') {
    failNextRun = false;
    return { code: 1 };
  }
  return realSpawn(call);
};

/** A fake local POS: it records every request, and answers only a GET carrying the key. */
const POS_KEY = 'made-up-pos-key-1234';
const posCalls: { method: string; path: string }[] = [];
let pos: Server;
let posEnv = { POS_API_URL: '', POS_API_KEY: POS_KEY };
const startPos = (): Promise<void> =>
  new Promise((resolve) => {
    pos = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://pos');
      posCalls.push({ method: req.method ?? '', path: u.pathname });
      const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.method !== 'GET') return void send(405, { error: 'read only' });
      if (req.headers['x-api-key'] !== POS_KEY) return void send(401, { error: 'key' });
      if (u.pathname === '/api/external/sales') return void send(200, posV1SalesBody({ ...D1_FIGURES, methods: { Cash: 1050 } }));
      if (u.pathname === '/api/external/sold-items') return void send(200, posV1SoldItemsBody(D1_SOLD_ITEMS));
      return void send(404, { error: 'not found' });
    });
    pos.listen(0, '127.0.0.1', () => {
      posEnv = { POS_API_URL: `http://127.0.0.1:${(pos.address() as AddressInfo).port}`, POS_API_KEY: POS_KEY };
      resolve();
    });
  });

async function practice(extra: string[] = []): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await runPractice(
    // The first of a repeated flag wins, so a test's own --from / --to goes in front.
    ['practice', ...extra, '--store', w.storeId, '--from', '2026-12-01', '--to', '2026-12-31', '--by', w.adminId, '--confirm-database', dbName],
    {
      env: {
        ...process.env,
        REHEARSAL_DATABASE_URL: copyUrl,
        REHEARSAL_DIR: journalDir,
        V1_ERP_FIRESTORE_KEY_PATH: keyFile,
        DATABASE_URL: url,
        SYSTEM_DATABASE_URL: url,
        SESSION_SECRET: process.env.SESSION_SECRET || 'made-up-secret-for-this-test-only-0000',
        ...Object.fromEntries(FORBIDDEN.map((n) => [n, 'made-up'])),
        FIREBASE_SERVICE_ACCOUNT_KEY: '',
        FIREBASE_PROJECT_ID: '',
      },
      repoRoot,
      windowEnv: posEnv,
      spawn,
      say: (l) => lines.push(l),
      childScript: 'tests/helpers/practice-fake-child.ts',
      childCwd: work,
    },
  );
  return { code, out: lines.join('\n') };
}

const result = (): ChildResult => JSON.parse(readFileSync(path.join(journalDir, `${dbName}.practice-run.json`), 'utf8')) as ChildResult;
const rowOf = (kind: string) => result().rows.find((r) => r.kind === kind)!;
const count = async (table: string): Promise<number> => (await sql<{ n: number }[]>`select count(*)::int as n from ${sql(table)}`)[0]!.n;

beforeAll(async () => {
  const lane = postgres(url, { max: 1, onnotice: () => {} });
  await emptyTestDatabase(lane);
  await lane.end({ timeout: 5 });
  admin = postgres(urlOf('postgres'), { max: 1, onnotice: () => {} });
  for (let i = 0; ; i += 1) {
    try {
      await admin.unsafe(`create database "${dbName}" template "${laneName}"`);
      break;
    } catch (e) {
      if (i >= 80 || !/being accessed by other users/.test(String((e as Error).message))) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  sql = postgres(copyUrl, { max: 1, onnotice: () => {} });
  await seedWorld();
  await sql.end({ timeout: 5 });
  sql = postgres(copyUrl, { max: 1, idle_timeout: 0.2, onnotice: () => {} });
  writeFileSync(keyFile, '{}');
  // A child that loaded .env.local from the folder it runs in would pick these up.
  writeFileSync(path.join(work, '.env.local'), FORBIDDEN.map((n) => `${n}=made-up`).join('\n'));
  await startPos();
}, 180_000);

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists "${dbName}" with (force)`);
  await admin?.end({ timeout: 5 });
  rmSync(work, { recursive: true, force: true });
  pos?.close();
}, 180_000);

/** The test's own connections must be gone before a command that refuses "another session". */
const disconnect = async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
  sql = postgres(copyUrl, { max: 1, onnotice: () => {} });
};

/** The REAL child (not the fake one), in the folder whose .env.local is full of forbidden settings. */
async function realChild(database: string, posSettings?: typeof posEnv): Promise<{ code: number; result: WipeResult | null }> {
  const outFile = path.join(work, 'real-out.json');
  const inputFile = path.join(work, 'real.practice-input.json');
  rmSync(outFile, { force: true });
  const input = { mode: 'wipe', orgId: w.orgId, storeId: w.storeId, operatorId: w.adminId, operators: [{ orgId: w.orgId, personId: w.adminId }], from: '2026-12-01', to: '2026-12-31', outFile, fullFile: outFile };
  writeFileSync(inputFile, JSON.stringify(input));
  const { code } = await realSpawn({
    command: process.execPath,
    args: [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(repoRoot, 'scripts', 'lib', 'rehearsal', 'practice-child.ts'), inputFile],
    env: practiceChildEnv({ ...process.env, ...Object.fromEntries(FORBIDDEN.map((n) => [n, 'made-up'])) }, database, keyFile, repoRoot, posSettings),
    cwd: work,
  });
  return { code, result: existsSync(outFile) ? (JSON.parse(readFileSync(outFile, 'utf8')) as WipeResult) : null };
}

describe('T-809: the real replay child', () => {
  it('gets none of the forbidden settings, although a .env.local full of them lies beside it', async () => {
    const without = await realChild(copyUrl);
    expect(without.code).toBe(0);
    expect(without.result!.envNames).toEqual(expect.arrayContaining(['DATABASE_URL', 'SYSTEM_DATABASE_URL']));
    for (const name of FORBIDDEN) expect(without.result!.envNames).not.toContain(name);
    const withPos = await realChild(copyUrl, posEnv);
    expect(withPos.result!.envNames).toEqual(expect.arrayContaining(['POS_API_URL', 'POS_API_KEY']));
    for (const name of FORBIDDEN.filter((n) => n !== 'POS_API_URL')) expect(withPos.result!.envNames).not.toContain(name);
  }, 180_000);

  it('refuses a database that is not a rehearsal copy', async () => {
    const r = await realChild(url);
    expect(r.code).toBe(1);
    expect(r.result).toBeNull();
  }, 180_000);
});

describe('T-809: the replay practice, one command', () => {
  it('a dry run changes nothing', async () => {
    writeFileSync(keyFile, '{}');
    await disconnect();
    const r = await practice(['--dry-run']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('dry run: nothing was changed');
    expect(existsSync(path.join(journalDir, `${dbName}.journal.json`))).toBe(false);
    expect(await count('journal_entries')).toBe(0);
  }, 180_000);

  it('a landed replay record is wiped before the purge, and a stop after the purge is where the next run goes on', async () => {
    // A practice replay left on the copy: one transfer, landed by the replay itself.
    const { livePorts, replayRun } = await import('../../packages/domain/src/replay');
    const docs = [transfer('old', '2026-12-10', 'cash__cashier', 'cash__office', 50, '2026-12-10')];
    const old = await replayRun(
      { orgId: w.orgId, operatorId: w.adminId, kinds: ['cash_transfer'], from: '2026-12-01', to: '2026-12-31' },
      livePorts({ lister: { list: async () => [], sampleFieldType: async () => 'string', listByField: async () => docs }, lastDay: async () => null }),
    );
    expect(old.counts.landed).toBe(1);
    writeFileSync(path.join(work, 'unused'), '');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(journalDir, { recursive: true });
    writeFileSync(path.join(journalDir, 'v1-fake.json'), JSON.stringify(V1_DOCS));
    await disconnect();

    failNextRun = true;
    const r = await practice();
    expect(r.out).toContain('wiping them');
    expect(r.out).toContain('wiped 1');
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('the replay child did not finish');
    const journal = JSON.parse(readFileSync(path.join(journalDir, `${dbName}.journal.json`), 'utf8')) as { purgeCommittedAt?: string };
    expect(journal.purgeCommittedAt).toBeTruthy();
    expect((await sql`select 1 from v1_replay_links where state = 'landed'`).length).toBe(0);
  }, 600_000);

  it('a purge whose post-conditions failed is never carried on from', async () => {
    const file = path.join(journalDir, `${dbName}.journal.json`);
    const original = readFileSync(file, 'utf8');
    const journal = JSON.parse(original) as { checks: { name: string; ok: boolean }[] };
    journal.checks.find((c) => c.name === 'post_purge')!.ok = false;
    (journal as unknown as { start: { snapshot: { keepCounts: { persons: number } } } }).start.snapshot.keepCounts.persons += 1;
    writeFileSync(file, JSON.stringify(journal));
    await disconnect();
    const r = await practice();
    writeFileSync(file, original);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('post-conditions did not hold');
    expect(await count('journal_entries')).toBe(0);
  }, 180_000);

  it('a stop after the purge committed and before it was written down: checked again, never purged twice, the snapshot left alone', async () => {
    const file = path.join(journalDir, `${dbName}.journal.json`);
    const original = readFileSync(file, 'utf8');
    type J = { purgeCommittedAt?: string; checks: { name: string; ok: boolean }[]; start: { snapshot: { keepCounts: { persons: number } } } };
    const cut = (brokenSnapshot: boolean): J => {
      const j = JSON.parse(original) as J;
      delete j.purgeCommittedAt;
      j.checks = j.checks.filter((c) => c.name !== 'post_purge');
      if (brokenSnapshot) j.start.snapshot.keepCounts.persons += 123_456;
      writeFileSync(file, JSON.stringify(j));
      return j;
    };
    const now = () => JSON.parse(readFileSync(file, 'utf8')) as J;

    const broken = cut(true);
    await disconnect();
    spawned.length = 0;
    const bad = await practice();
    expect(bad.code, bad.out).toBe(1);
    expect(bad.out).toContain('post-conditions did not hold');
    expect(bad.out).toContain('post-purge ');
    expect(bad.out).not.toMatch(/1234\d\d/);
    expect(spawned).toEqual([]);
    expect(now().start.snapshot).toEqual(broken.start.snapshot);

    cut(false);
    await disconnect();
    spawned.length = 0;
    failNextRun = true;
    const good = await practice();
    expect(good.out).toContain('the replay child did not finish');
    expect(spawned.filter((c) => c.includes('cutover-rehearsal.ts'))).toEqual([]);
    expect(now().purgeCommittedAt).toBeTruthy();
    expect(now().checks.find((c) => c.name === 'post_purge')).toMatchObject({ ok: true });
  }, 300_000);

  it('a journal left from another copy of the same name is not trusted', async () => {
    const [mark] = await sql<{ d: string }[]>`select shobj_description(oid, 'pg_database') as d from pg_database where datname = current_database()`;
    expect(mark!.d).toMatch(/^shareat-practice:/);
    // A fresh copy carries no mark of this journal.
    await sql.unsafe(`comment on database "${dbName}" is null`);
    await disconnect();
    spawned.length = 0;
    const r = await practice();
    await sql.unsafe(`comment on database "${dbName}" is '${mark!.d}'`);
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain('another copy');
    expect(spawned).toEqual([]);
  }, 180_000);

  it('the next run skips the passed steps, opens the missing months, posts the opening and lands the records', async () => {
    const { withOrgPrincipal } = await import('@shareat/db');
    const { setVerifyOldBills } = await import('../../packages/domain/src/replay');
    await withOrgPrincipal(w.orgId, (tx) => setVerifyOldBills(tx, { orgId: w.orgId, personId: w.adminId }, true));
    const periodsBefore = await sql<{ id: string; starts_on: string }[]>`select id, starts_on::text from fiscal_periods order by starts_on`;
    expect(periodsBefore[0]!.starts_on).toBe('2027-01-01');
    await disconnect();

    const r = await practice();
    // The day is submitted by the --by person, who may not verify it, so its handover is missing and v1 and v2 differ.
    expect(r.code, r.out).toBe(1);
    expect(r.out.split('\n').at(-1)).toMatch(/^FAILED\. practice: v1 and v2 differ/);
    expect(r.out).toContain('sales days verified: 0');
    expect(r.out).toContain('a person does this');
    expect(r.out).toContain('You submitted this day, so someone else has to verify it.');
    expect(r.out).toContain('remittance: differs on 2026-12-01');
    for (const step of ['start', 'migrate', 'predump', 'purge']) expect(r.out).toContain(`${step}: already passed, skipped`);
    const got = result();
    expect(got.monthsOpened).toBe(2);
    expect(got.opening).toMatchObject({ date: '2026-11-30', posted: true });
    expect(got.opening.accounts).toBeGreaterThanOrEqual(3);
    // The POS pair comes from the window (`windowEnv`), not from the parent env or the .env.local, which both hold other values.
    for (const name of FORBIDDEN.filter((n) => n !== 'POS_API_URL')) expect(got.envNames).not.toContain(name);
    expect(got.envNames).toEqual(expect.arrayContaining(['DATABASE_URL', 'SYSTEM_DATABASE_URL', 'SESSION_SECRET', 'V1_ERP_FIRESTORE_KEY_PATH', 'POS_API_URL', 'POS_API_KEY']));
    for (const kind of KINDS.filter((k) => k !== 'remittance')) expect(rowOf(kind), `${kind}\n${r.out}`).toMatchObject({ errors: 0 });
    for (const kind of KINDS.filter((k) => k !== 'remittance')) expect(rowOf(kind).landed, `${kind}\n${r.out}`).toBe(1);
    // The day is not verified yet, so its handover is refused; the sentence is printed without an amount or a name.
    expect(rowOf('remittance')).toMatchObject({ landed: 0, refused: 1 });
    expect(r.out).toContain('remittance: 1 x');
    expect(r.out).toContain('cash_transfer: 1 x belongs to the handover of its day');
    for (const secret of STAFF) expect(r.out).not.toContain(secret);
    expect(r.out).not.toMatch(/₱[0-9]/);
    expect(got.secondRun).toMatchObject({ landedTwice: 0, errors: 0 });
    expect(r.out).toContain('Trial balance: zero');
    const periodsAfter = await sql<{ id: string; starts_on: string }[]>`select id, starts_on::text from fiscal_periods order by starts_on`;
    expect(periodsAfter.map((p) => p.starts_on).slice(0, 3)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    expect(periodsAfter.filter((p) => p.starts_on >= '2027-01-01')).toEqual(periodsBefore);
  }, 600_000);

  it('only GET ever reaches the POS feed', () => {
    expect(posCalls.length).toBeGreaterThan(0);
    expect(posCalls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('an earlier --from is refused with the date of the opening already there; a later one says it, and counts its own days only', async () => {
    const entries = await count('journal_entries');
    await disconnect();
    const early = await practice(['--from', '2026-11-01', '--to', '2026-11-30']);
    expect(early.code, early.out).toBe(2);
    expect(early.out).toContain('dated 2026-11-30');
    expect(await count('journal_entries')).toBe(entries);

    await disconnect();
    const late = await practice(['--from', '2026-12-02']);
    expect(late.code, late.out).toBe(0);
    expect(late.out).toContain('practice opening 2026-11-30');
    expect(late.out).not.toMatch(/remittance: \d+ x/);
    expect(late.out).toContain('remittance: nothing read');
    expect(late.out).toContain('sales_day: nothing read');
    expect(late.out).toContain('expense: equal');
  }, 600_000);

  it('with --verify-by the day is verified, its handover lands, every day equals v1, nothing lands twice and the opening is posted once', async () => {
    const [manager] = await sql<{ id: string }[]>`select id from persons where display_name = 'Test Manager'`;
    await disconnect();
    const third = await practice(['--verify-by', manager!.id]);
    expect(third.code, third.out).toBe(0);
    expect(third.out).toContain('sales days verified: 1');
    expect(rowOf('remittance'), third.out).toMatchObject({ landed: 1, refused: 0 });
    expect(result().compare.filter((c) => c.days.length > 0)).toEqual([]);
    expect(result().opening).toMatchObject({ posted: false });
    expect(result().monthsOpened).toBe(0);
    for (const secret of [...STAFF, 'V1T809', 'stores/', POS_KEY, posEnv.POS_API_URL]) expect(third.out).not.toContain(secret);

    const entries = await count('journal_entries');
    await disconnect();
    const fourth = await practice(['--verify-by', manager!.id]);
    expect(fourth.code, fourth.out).toBe(0);
    expect(result().rows.reduce((n, x) => n + x.landed, 0)).toBe(0);
    expect(rowOf('sales_day')).toMatchObject({ already: 1 });
    expect(await count('journal_entries')).toBe(entries);
    const openings = await sql<{ n: number; off: string }[]>`
      select count(distinct e.id)::int as n, sum(l.debit - l.credit)::text as off from journal_entries e join journal_lines l on l.entry_id = e.id where e.idempotency_key like 'practice-opening:%'`;
    expect(openings[0]).toEqual({ n: 1, off: '0.00' });
  }, 600_000);
});
