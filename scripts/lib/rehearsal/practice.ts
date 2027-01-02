/**
 * T-809 - `cutover:rehearse practice`: one command for the replay practice on a copy. docs/tasks/809-replay-practice-command.md.
 *
 * This file only guards, orders and prints. The start/migrate/predump/purge steps are the existing subcommands, run as they are; every domain write (months, opening,
 * wipe, replay) happens in `practice-child.ts`, whose environment is built from scratch and which loads no `.env.local`.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { addDays, parseBusinessDate } from '../../../packages/core/src/datetime';
import { normalizeDecimal } from '../backup/fingerprint';
import { checkBypassRls, checkLiveness, snapshotStart } from './checks';
import type { SpawnFn } from './children';
import { checkTargetGuards, resolveTargetUrl } from './guards';
import { readJournal, rehearsalDir, writeJournal, writeSecret, type Journal } from './journal';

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
  opening: { date: string; posted: boolean; accounts: number };
  rows: KindRow[];
  refusals: { kind: string; sentence: string; count: number }[];
  errorNotes: string[];
  compare: { kind: string; days: string[] }[];
  secondRun: { from: string; to: string; landedTwice: number; landedAfterRefusal: number; errors: number };
}

export interface WipeResult {
  wiped: number;
  left: number;
  errorNotes: string[];
}

/** The replay child's whole environment: what the OS needs, the copy, the v1 key and a secret nobody else has. Nothing else is inherited. */
export function practiceChildEnv(parent: Env, target: string, keyPath: string, repoRoot: string): Env {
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
  return env;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A refusal sentence for the screen: no peso figure, no known name or v1 id, no quoted text, no token that mixes letters and digits. */
export function scrubSentence(sentence: string, sensitive: Iterable<string>): string {
  let s = sentence.replace(UUID, '…').replace(/₱\s?-?[\d.,]*\d/g, '₱…');
  const known = [...new Set(sensitive)].filter((x) => x.trim().length >= 3).sort((a, b) => b.length - a.length);
  for (const word of known) s = s.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(word)}(?![A-Za-z0-9])`, 'gi'), '…');
  return s
    .replace(/"[^"]*"/g, '"…"')
    .replace(/(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g, '…')
    .replace(/(?<![0-9-])-?[0-9]{1,3}(,[0-9]{3})+([.][0-9]+)?|(?<![0-9-])[0-9]+[.][0-9]{2}(?![0-9])/g, '…');
}

export interface PracticeDeps {
  env: Env;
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
  return { store, from, to, by, dryRun: argv.includes('--dry-run') };
}

interface Facts {
  orgId: string;
  operatorId: string;
  operators: { orgId: string; personId: string }[];
}

const connect = (url: string): postgres.Sql => postgres(url, { max: 1, onnotice: () => {}, connection: { application_name: 'cutover-practice' } });

async function withCopy<T>(url: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = connect(url);
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Guards that need the copy: bypass-RLS role, no other session, the store and the people. Reads only. */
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
      return { orgId: store.org, operatorId: mine.id, operators: people.map((p) => ({ orgId: p.org, personId: p.id })) };
    });
  } catch (e) {
    return `could not read the copy: ${e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/gi, '<url>') : 'error'}`;
  }
}

type Step = 'start' | 'migrate' | 'predump' | 'purge';
const STEPS: readonly Step[] = ['start', 'migrate', 'predump', 'purge'];

export function stepPassed(j: Journal | null, step: Step): boolean {
  if (!j) return false;
  if (step === 'start') return !!j.start && j.start.coverageOk !== false;
  if (step === 'migrate') return j.steps.some((s) => s.code === 'migrate' && s.result === 'pass');
  if (step === 'predump') return !!j.predump;
  return !!j.purgeCommittedAt;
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
  for (const c of r.compare) say(`  ${c.kind}: ${c.days.length === 0 ? 'equal' : `differs on ${c.days.join(', ')}`}`);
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
  const facts = await checkCopy(url, args);
  if (typeof facts === 'string') return refused(facts);

  const journal = (): Journal | null => readJournal(dir, database);
  const openingDate = addDays(parseBusinessDate(args.from), -1);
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
      env: practiceChildEnv(env, url, keyPath, repoRoot),
      cwd: deps.childCwd,
    });
    return code === 0 && existsSync(outFile) ? (JSON.parse(readFileSync(outFile, 'utf8')) as T) : null;
  };

  for (const step of STEPS) {
    if (step === 'purge' && journal()?.checks?.some((c) => c.name === 'post_purge' && !c.ok)) {
      say('FAILED. the purge committed on this copy but its post-conditions did not hold: start again from a fresh copy and an empty REHEARSAL_DIR');
      return 1;
    }
    if (stepPassed(journal(), step)) {
      say(`${step}: already passed, skipped`);
      continue;
    }
    if (step === 'purge') {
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
    }
    if (step === 'purge') {
      // The purge is checked for leaving kept tables alone, so compare from now: the migrations and the wipe above may have changed them since `start`.
      const snapshot = await withCopy(url, snapshotStart);
      const j = journal();
      if (j?.start) writeJournal(dir, { ...j, start: { ...j.start, snapshot } });
    }
    const extra = step === 'purge' ? ['--by', args.by.join(',')] : [];
    const { code } = await deps.spawn({
      command: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(repoRoot, 'scripts', 'cutover-rehearsal.ts'), step, ...extra, '--confirm-database', database],
      env,
    });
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
  return 0;
}
