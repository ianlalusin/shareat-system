/**
 * T-809 - `cutover:rehearse practice`: one command for the replay practice on a copy. docs/tasks/809-replay-practice-command.md.
 *
 * This file only guards, orders and prints. The start/migrate/predump/purge steps are the existing subcommands, run as they are; every domain write (months, opening,
 * wipe, replay) happens in `practice-child.ts`, whose environment is built from scratch and which loads no `.env.local`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { addDays, parseBusinessDate } from '../../../packages/core/src/datetime';
import { normalizeDecimal } from '../backup/fingerprint';
import { checkBypassRls, checkLiveness, checkPurged, snapshotStart } from './checks';
import { KEEP_FROM, type SpawnFn } from './children';
import { checkTargetGuards, resolveTargetUrl } from './guards';
import { readJournal, recordCheck, rehearsalDir, writeJournal, writeSecret, type Journal } from './journal';

type Env = Record<string, string | undefined>;

/** The order the spec gives; each kind is its own replay run so the harness's own ordering does not move `remittance`. */
export const PRACTICE_KINDS: readonly string[] = [
  'sales_day',
  'remittance',
  'supplier_invoice',
  'expense',
  'cash_request',
  'supplier_payment',
  'advance',
  'advance_repayment',
  'cash_transfer',
];
const MAX_DAYS = 92;

export interface ChildInput {
  mode: 'wipe' | 'run';
  orgId: string;
  storeId: string;
  operatorId: string;
  /** Who verifies the landed sales days: --verify-by, or the --by person. */
  verifierId?: string;
  /** One operator per organisation, for the wipe of another company's links. */
  operators: { orgId: string; personId: string }[];
  from: string;
  to: string;
  outFile: string;
  fullFile: string;
}

export interface KindRow {
  kind: string;
  read: number;
  landed: number;
  refused: number;
  already: number;
  errors: number;
}

/** What the child hands back: nothing here carries an amount, a name or an id (the full list is `fullFile`). */
export interface ChildResult {
  envNames: string[];
  monthsOpened: number;
  verified: { now: number; already: number };
  opening: { date: string; posted: boolean; accounts: number };
  rows: KindRow[];
  refusals: { kind: string; sentence: string; count: number }[];
  errorNotes: string[];
  compare: { kind: string; days: string[] }[];
  secondRun: { from: string; to: string; landedTwice: number; landedAfterRefusal: number; errors: number };
}

export interface WipeResult {
  envNames: string[];
  wiped: number;
  left: number;
  errorNotes: string[];
}

export interface PosSettings {
  POS_API_URL: string;
  POS_API_KEY: string;
}

/** The replay child's whole environment: what the OS needs, the copy, the v1 key, a secret nobody else has and, for sales days, the POS settings. Nothing else is inherited. */
export function practiceChildEnv(parent: Env, target: string, keyPath: string, repoRoot: string, posSettings?: PosSettings): Env {
  const env: Env = {};
  for (const name of ['PATH', 'Path', 'SystemRoot', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    if (parent[name] !== undefined) env[name] = parent[name];
  }
  env.NODE_ENV = 'development';
  env.DATABASE_URL = target;
  env.SYSTEM_DATABASE_URL = target;
  env.V1_ERP_FIRESTORE_KEY_PATH = path.resolve(keyPath);
  env.SESSION_SECRET = randomBytes(32).toString('hex');
  env.TSX_TSCONFIG_PATH = path.join(repoRoot, 'tsconfig.json');
  // The domain's log lines carry v1 paths and raw database messages; that detail stays in the full list in REHEARSAL_DIR.
  env.LOG_LEVEL = 'fatal';
  if (posSettings) {
    env.POS_API_URL = posSettings.POS_API_URL;
    env.POS_API_KEY = posSettings.POS_API_KEY;
  }
  return env;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** v1 document paths, then any other path: collection/id/collection, or a Windows file path. */
const PATHS = /(?<![A-Za-z0-9])stores\/[^\s:,;)]+|(?:[A-Za-z0-9_-]+\/){2,}[A-Za-z0-9_.-]+|[A-Za-z]:\\[^\s:,;)]+/g;
const HOSTS = /(?<![A-Za-z0-9.-])(?:(?:[0-9]{1,3}\.){3}[0-9]{1,3}|localhost|(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?::[0-9]+)?(?![A-Za-z0-9])/g;
/** Any figure of three or more digits, or with decimals or thousands commas. A date (2026-12-01) and a year after a month name stay. */
const AMOUNTS =
  /(?:₱|PHP\s?)\s?-?[\d.,]*\d|(?<![A-Za-z0-9_.-])-?(?:[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?|[0-9]+\.[0-9]+|(?<!(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec|uary|arch|pril|ust|ember|ober) )[0-9]{3,})(?![A-Za-z0-9_-])/g;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A sentence for the screen: no v1 path or id, known name, host, amount, quoted text, or token that mixes letters and digits. */
export function scrubSentence(sentence: string, sensitive: Iterable<string>): string {
  let s = sentence.replace(/postgres(ql)?:\/\/\S+/gi, '<url>').replace(PATHS, '…').replace(UUID, '…');
  const known = [...new Set(sensitive)].filter((x) => x.trim().length >= 3).sort((a, b) => b.length - a.length);
  for (const word of known) s = s.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(word)}(?![A-Za-z0-9])`, 'gi'), '…');
  return s
    .replace(HOSTS, '…')
    .replace(AMOUNTS, '…')
    .replace(/"[^"]*"/g, '"…"')
    .replace(/(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g, '…');
}

export interface LedgerEntryRef {
  id: string;
  /** Source type and source id: what the entry posts for. */
  source: string;
}

/** Entries the second run added that it should not have: a second one for a record already posted, or any at all when nothing new landed. */
export function doubledEntries(before: readonly LedgerEntryRef[], after: readonly LedgerEntryRef[], landedAgain: number): number {
  const ids = new Set(before.map((e) => e.id));
  const posted = new Set(before.map((e) => e.source));
  const added = after.filter((e) => !ids.has(e.id));
  return landedAgain === 0 ? added.length : added.filter((e) => posted.has(e.source)).length;
}

export interface PracticeDeps {
  env: Env;
  /** The person's own window, as it was before any .env.local was read: the only source of the POS settings. */
  windowEnv: Env;
  repoRoot: string;
  spawn: SpawnFn;
  say: (line: string) => void;
  /** Tests only: a child with a fake v1 reader, and the folder it runs in. */
  childScript?: string;
  childCwd?: string;
}

interface Args {
  store: string;
  from: string;
  to: string;
  by: string[];
  verifyBy?: string;
  withoutSales: boolean;
  dryRun: boolean;
}

const flag = (argv: string[], name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const dayCount = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

function parseArgs(argv: string[]): Args | string {
  const store = flag(argv, '--store');
  const from = flag(argv, '--from');
  const to = flag(argv, '--to');
  const by = (flag(argv, '--by') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!store || !from || !to || by.length === 0) return 'practice needs --store <id> --from <YYYY-MM-DD> --to <YYYY-MM-DD> --by <personId> --confirm-database <db>';
  try {
    parseBusinessDate(from);
    parseBusinessDate(to);
  } catch {
    return '--from and --to must be real dates (YYYY-MM-DD)';
  }
  if (from > to) return '--from is after --to';
  if (dayCount(from, to) > MAX_DAYS) return `at most ${MAX_DAYS} days at a time`;
  const verifyBy = flag(argv, '--verify-by')?.trim();
  return { store, from, to, by, ...(verifyBy ? { verifyBy } : {}), withoutSales: argv.includes('--without-sales'), dryRun: argv.includes('--dry-run') };
}

interface Facts {
  orgId: string;
  operatorId: string;
  operators: { orgId: string; personId: string }[];
  /** The mark an earlier practice left on this copy, and the date of the practice opening it holds. */
  mark: string | null;
  openingDate: string | null;
}

const MARK_PREFIX = 'shareat-practice:';

const connect = (url: string): postgres.Sql => postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: 'cutover-practice' } });

async function withCopy<T>(url: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = connect(url);
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Guards that need the copy: bypass-RLS role, no other session, the store, the people and the opening already there. Reads only. */
async function checkCopy(url: string, args: Args): Promise<Facts | string> {
  try {
    return await withCopy(url, async (sql) => {
      const role = await checkBypassRls(sql);
      if (!role.ok) return role.message;
      const live = await checkLiveness(sql);
      if (!live.ok) return live.message;
      const [store] = await sql<{ org: string; v1: string | null }[]>`
        select s.org_id::text as org, (select l.v1_erp_store_id from pos_v1_store_links l where l.store_id = s.id and l.v1_erp_store_id is not null limit 1) as v1
        from stores s where s.id::text = ${args.store}`;
      if (!store) return '--store is not a store on the copy';
      if (!store.v1) return 'that store has no old ERP store id saved, so there is no v1 data to read for it';
      const people = await sql<{ id: string; org: string }[]>`select id::text as id, org_id::text as org from persons where id::text = any(${args.by})`;
      if (people.length !== args.by.length) return '--by names someone who is not a person on the copy';
      const mine = people.find((p) => p.org === store.org);
      if (!mine) return "--by names nobody of the store's company";
      if (args.verifyBy) {
        const [v] = await sql`select 1 from persons where id::text = ${args.verifyBy} and org_id::text = ${store.org}`;
        if (!v) return "--verify-by is not a person of the store's company";
      }
      const [mark] = await sql<{ d: string | null }[]>`select shobj_description(oid, 'pg_database') as d from pg_database where datname = current_database()`;
      const [opening] = await sql<{ d: string }[]>`select entry_date::text as d from journal_entries where idempotency_key = ${'practice-opening:' + args.store}`;
      return {
        orgId: store.org,
        operatorId: mine.id,
        operators: people.map((p) => ({ orgId: p.org, personId: p.id })),
        mark: mark?.d?.startsWith(MARK_PREFIX) ? mark.d : null,
        openingDate: opening?.d ?? null,
      };
    });
  } catch (e) {
    return `could not read the copy: ${scrubSentence(e instanceof Error ? e.message : 'error', [])}`;
  }
}

type Step = 'start' | 'migrate' | 'predump' | 'purge';
const STEPS: readonly Step[] = ['start', 'migrate', 'predump', 'purge'];

const postPurgeOk = (j: Journal | null): boolean => j?.checks?.find((c) => c.name === 'post_purge')?.ok === true;

export function stepPassed(j: Journal | null, step: Step): boolean {
  if (!j) return false;
  if (step === 'start') return !!j.start && j.start.coverageOk !== false;
  if (step === 'migrate') return j.steps.some((s) => s.code === 'migrate' && s.result === 'pass');
  if (step === 'predump') return !!j.predump;
  return !!j.purgeCommittedAt && postPurgeOk(j);
}

/** The purge writes one `cutover.purge` audit row in its own transaction: the copy's own record that it committed. */
const purgeRecords = (url: string): Promise<{ id: string; at: string }[]> =>
  withCopy(url, async (sql) =>
    [...(await sql<{ id: string; at: Date }[]>`select id::text as id, recorded_at as at from audit_log where action = 'cutover.purge' order by recorded_at`)].map((r) => ({ id: r.id, at: r.at.toISOString() })),
  );

/** When the practice's own purge committed on this copy, by the journal or by the copy itself; else null. */
async function purgeCommittedAt(url: string, j: Journal | null): Promise<string | null> {
  if (j?.purgeCommittedAt) return j.purgeCommittedAt;
  const before = j?.practice?.purgeRecordsBefore;
  if (!before) return null;
  return (await purgeRecords(url)).find((r) => !before.includes(r.id))?.at ?? null;
}

/** A journal is for the copy that carries its mark: a fresh copy under the same name has none. */
function foreignJournal(j: Journal | null, mark: string | null): string | null {
  if (!j) return null;
  if (j.practice) {
    return j.practice.mark === mark ? null : 'the journal in REHEARSAL_DIR belongs to another copy with this name: use an empty REHEARSAL_DIR';
  }
  const pastStart = !!j.predump || !!j.purgeCommittedAt || j.steps.some((s) => s.code !== 'start');
  return pastStart ? 'the journal in REHEARSAL_DIR was not written by practice on this copy: use an empty REHEARSAL_DIR' : null;
}

const landedCount = (url: string): Promise<number> =>
  withCopy(url, async (sql) => (await sql<{ n: number }[]>`select count(*)::int as n from v1_replay_links where state = 'landed'`)[0]!.n);

const trialBalanceZero = (url: string): Promise<boolean> =>
  withCopy(url, async (sql) => {
    const rows = await sql<{ d: string; c: string }[]>`select sum(debit_total)::text as d, sum(credit_total)::text as c from v_trial_balance group by org_id`;
    return rows.every((r) => normalizeDecimal(r.d) === normalizeDecimal(r.c));
  });

function printResult(say: (l: string) => void, args: Args, database: string, r: ChildResult): void {
  say(`\nPractice replay on ${database}: ${args.from} to ${args.to}`);
  say(`months opened: ${r.monthsOpened}`);
  say(`sales days verified: ${r.verified.now} now, ${r.verified.already} already (in the real replay a person does this)`);
  say(`practice opening ${r.opening.date}: ${r.opening.posted ? `posted, made-up money in ${r.opening.accounts} account(s)` : 'already posted, left as it is'}`);
  say('');
  say(`${'kind'.padEnd(20)}${['read', 'landed', 'refused', 'already', 'errors'].map((h) => h.padStart(9)).join('')}`);
  for (const k of r.rows) say(`${k.kind.padEnd(20)}${[k.read, k.landed, k.refused, k.already, k.errors].map((n) => String(n).padStart(9)).join('')}`);
  if (r.refusals.length > 0) {
    say('\nRefusals (amounts and names removed):');
    for (const f of r.refusals) say(`  ${f.kind}: ${f.count} x ${f.sentence}`);
  }
  if (r.errorNotes.length > 0) {
    say('\nErrors:');
    for (const n of r.errorNotes) say(`  ${n}`);
  }
  say('\nv1 against v2 (number of records and total, per day):');
  const read = new Map(r.rows.map((k) => [k.kind, k.read]));
  for (const c of r.compare) say(`  ${c.kind}: ${c.days.length > 0 ? `differs on ${c.days.join(', ')}` : read.get(c.kind) === 0 ? 'nothing read' : 'equal'}`);
  const s = r.secondRun;
  say(`\nSecond run ${s.from} to ${s.to}: landed twice ${s.landedTwice}, landed now after being refused before ${s.landedAfterRefusal}, errors ${s.errors}`);
}

export async function runPractice(argv: string[], deps: PracticeDeps): Promise<0 | 1 | 2> {
  const { env, say, repoRoot } = deps;
  const refused = (m: string): 2 => {
    say(`REFUSED. ${m}`);
    return 2;
  };

  const url = resolveTargetUrl(env);
  const g = checkTargetGuards({ url, confirmDatabase: flag(argv, '--confirm-database'), env });
  if (!g.ok || !url || !g.database) return refused(g.refusals.join('; '));
  const database = g.database;
  const args = parseArgs(argv);
  if (typeof args === 'string') return refused(args);
  const keyPath = env.V1_ERP_FIRESTORE_KEY_PATH?.trim();
  if (!keyPath || !existsSync(keyPath)) return refused('V1_ERP_FIRESTORE_KEY_PATH must name the old ERP key file');
  let dir: string;
  try {
    dir = rehearsalDir(env, repoRoot);
  } catch (e) {
    return refused(e instanceof Error ? e.message : 'bad REHEARSAL_DIR');
  }
  const posUrl = deps.windowEnv.POS_API_URL?.trim();
  const posKey = deps.windowEnv.POS_API_KEY?.trim();
  if (!args.withoutSales && (!posUrl || !posKey)) {
    return refused('set POS_API_URL and POS_API_KEY in this window (sales days come from the old POS feed, read only), or add --without-sales');
  }
  const posSettings: PosSettings | undefined = args.withoutSales ? undefined : { POS_API_URL: posUrl!, POS_API_KEY: posKey! };
  if (args.withoutSales) say('without sales: sales days and handovers will refuse, and the run ends as FAILED where v1 has them');
  const facts = await checkCopy(url, args);
  if (typeof facts === 'string') return refused(facts);

  const journal = (): Journal | null => readJournal(dir, database);
  const openingDate = addDays(parseBusinessDate(args.from), -1);
  if (facts.openingDate && facts.openingDate > openingDate) {
    return refused(`the practice opening on this copy is dated ${facts.openingDate}, after --from: use a --from after that date, or a fresh copy and an empty REHEARSAL_DIR`);
  }
  const foreign = foreignJournal(journal(), facts.mark);
  if (foreign) return refused(foreign);
  if (args.dryRun) {
    say('guards: database name, host, typed name, role, no other session, v1 key file, REHEARSAL_DIR, store and people: pass');
    for (const step of STEPS) say(`  ${step}: ${stepPassed(journal(), step) ? 'already passed, skipped' : 'would run'}`);
    if (!stepPassed(journal(), 'purge')) say(`  landed replay links on the copy: ${await landedCount(url)} (wiped before the purge)`);
    say(`  open the missing months from ${openingDate.slice(0, 7)} to ${args.to.slice(0, 7)}`);
    say(`  practice opening dated ${openingDate}`);
    say(`  replay ${PRACTICE_KINDS.join(', ')}`);
    say('dry run: nothing was changed');
    return 0;
  }

  const child = async <T>(mode: ChildInput['mode']): Promise<T | null> => {
    const outFile = path.join(dir, `${database}.practice-${mode}.json`);
    const inputFile = path.join(dir, `${database}.practice-input.json`);
    const input: ChildInput = {
      mode,
      orgId: facts.orgId,
      storeId: args.store,
      operatorId: facts.operatorId,
      verifierId: args.verifyBy ?? facts.operatorId,
      operators: facts.operators,
      from: args.from,
      to: args.to,
      outFile,
      fullFile: path.join(dir, `${database}.practice-full.json`),
    };
    writeSecret(inputFile, JSON.stringify(input));
    rmSync(outFile, { force: true });
    const { code } = await deps.spawn({
      command: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.resolve(repoRoot, deps.childScript ?? 'scripts/lib/rehearsal/practice-child.ts'), inputFile],
      env: practiceChildEnv(env, url, keyPath, repoRoot, posSettings),
      cwd: deps.childCwd,
    });
    return code === 0 && existsSync(outFile) ? (JSON.parse(readFileSync(outFile, 'utf8')) as T) : null;
  };

  const mark = facts.mark ?? `${MARK_PREFIX}${randomUUID()}`;
  if (!facts.mark) {
    // Written on the database itself (no table, no row): a fresh copy under the same name does not have it. Both parts are ours.
    await withCopy(url, (sql) => sql.unsafe(`comment on database "${database}" is '${mark}'`));
  }
  const remember = (change: (j: Journal) => void): void => {
    const j = journal();
    if (!j) return;
    j.practice ??= { mark };
    change(j);
    writeJournal(dir, j);
  };
  remember(() => {});

  for (const step of STEPS) {
    if (stepPassed(journal(), step)) {
      say(`${step}: already passed, skipped`);
      continue;
    }
    if (step === 'purge') {
      const committed = await purgeCommittedAt(url, journal());
      if (committed) {
        const start = journal()?.start?.snapshot;
        if (!start) return refused('the journal has no start snapshot: use a fresh copy and an empty REHEARSAL_DIR');
        say('purge: already committed on this copy, checking it again (it is not run twice)');
        const post = await withCopy(url, (sql) => checkPurged(sql, start, { conversionDate: KEEP_FROM }));
        for (const line of post.lines) say(scrubSentence(line, []));
        remember((j) => {
          j.purgeCommittedAt = committed;
          recordCheck(j, 'post_purge', post.ok, post.detail, new Date());
        });
        if (!post.ok) {
          say('FAILED. the purge committed on this copy but its post-conditions did not hold: start again from a fresh copy and an empty REHEARSAL_DIR');
          return 1;
        }
        continue;
      }
      const landed = await landedCount(url);
      if (landed > 0) {
        say(`the copy holds ${landed} landed replay record(s): wiping them through the replay's own wipe before the purge`);
        const w = await child<WipeResult>('wipe');
        if (!w) return 1;
        say(`wiped ${w.wiped}`);
        for (const n of w.errorNotes) say(`  ${n}`);
        if (w.left > 0) {
          say(`FAILED. ${w.left} landed record(s) could not be wiped, so the purge would refuse`);
          return 1;
        }
      }
      // The purge is checked for leaving kept tables alone, so compare from now: the migrations and the wipe above may have changed them since `start`.
      const snapshot = await withCopy(url, snapshotStart);
      const purgeRecordsBefore = (await purgeRecords(url)).map((r) => r.id);
      remember((j) => {
        if (j.start) j.start.snapshot = snapshot;
        j.practice = { mark, purgeRecordsBefore };
      });
    }
    const extra = step === 'purge' ? ['--by', args.by.join(',')] : [];
    const { code } = await deps.spawn({
      command: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(repoRoot, 'scripts', 'cutover-rehearsal.ts'), step, ...extra, '--confirm-database', database],
      env,
    });
    // After a failed step too: the journal must say which copy it belongs to.
    remember(() => {});
    if (code !== 0) return code === 2 ? 2 : 1;
  }

  const result = await child<ChildResult>('run');
  if (!result) {
    say('FAILED. the replay child did not finish');
    return 1;
  }
  printResult(say, args, database, result);
  const zero = await trialBalanceZero(url);
  say(`Trial balance: ${zero ? 'zero' : 'NOT ZERO'}`);
  say(`Full list (keep it private): ${path.join(dir, `${database}.practice-full.json`)}`);
  const errors = result.rows.reduce((n, r) => n + r.errors, 0) + result.secondRun.errors;
  if (!zero || errors > 0 || result.secondRun.landedTwice > 0) {
    say('FAILED. practice: see errors, the second run and the trial balance above');
    return 1;
  }
  if (result.compare.some((c) => c.days.length > 0)) {
    say('FAILED. practice: v1 and v2 differ on some days (listed above); the amounts are in the full list');
    return 1;
  }
  return 0;
}
