/**
 * T-809 - the replay child's work: open months, post the practice opening, wipe or replay, compare, replay again. Runs ONLY inside `practice-child.ts` (or a test child),
 * against the copy. No raw SQL writes: months through the repo, the opening through `postEntry`, records through the replay harness.
 */
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { authorize, type Actor } from '@shareat/auth';
import { addDays, parseBusinessDate } from '@shareat/core/datetime';
import { closeDb, fiscalPeriodsRepo, masterLinksRepo, moneyAccountsRepo, v1ReplayRepo, withOrgPrincipal } from '@shareat/db';
import { livePorts, loadMatch, postEntry, REPLAY_KINDS, replayRun, wipeReplay, type ReplayContext, type V1Lister } from '@shareat/domain';
import { parseDbUrl, productionHosts, REHEARSAL_DB_RE } from './guards';
import { writeSecret } from './journal';
import { PRACTICE_KINDS, scrubSentence, type ChildInput, type ChildResult, type KindRow, type WipeResult } from './practice';

const PRACTICE_PESOS = 10_000_000n;
const EQUITY = '3900';

/** Its own check, so the child can never write to anything but a rehearsal copy however it was started. */
function assertCopy(): string {
  const url = process.env.DATABASE_URL;
  const parsed = parseDbUrl(url);
  if (!url || !parsed || !REHEARSAL_DB_RE.test(parsed.database) || productionHosts(process.env).includes(parsed.host) || process.env.SYSTEM_DATABASE_URL !== url) {
    throw new Error('the replay child only runs against a rehearsal copy named for both database settings');
  }
  return url;
}

/** Keys of a v1 document whose text is a name, an id, a number someone typed or free text: never printed. */
const SENSITIVE_KEY = /name|label|uid|id$|ids$|account|supplier|staff|requester|vendor|customer|payee|reference|refno|receiptno|particulars|reason|purpose|note/i;
const PLAIN_WORDS = new Set(['staff', 'office', 'cashier', 'cash', 'online', 'posted', 'verified', 'voided', 'credit', 'supplier', 'customer', 'closed', 'pending']);

/** A document id is secret when it looks like one (a digit, or an auto-id's length): a word such as `handover` would blank the sentences that use it. */
const looksLikeId = (s: string): boolean => /[0-9]/.test(s) || s.length >= 16;

function collect(value: unknown, key: string, into: Set<string>): void {
  if (typeof value === 'string') {
    if (SENSITIVE_KEY.test(key) && !PLAIN_WORDS.has(value.toLowerCase()) && (!/ids?$/i.test(key) || looksLikeId(value))) into.add(value);
  } else if (Array.isArray(value)) value.forEach((v) => collect(v, key, into));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) collect(v, k, into);
}

/** The same reader, remembering what it read so the printed sentences can leave it out. */
function remembering(lister: V1Lister, into: Set<string>): V1Lister {
  const keep = <T extends { path: string; data: Readonly<Record<string, unknown>> }>(docs: T[]): T[] => {
    for (const d of docs) {
      const id = d.path.slice(d.path.lastIndexOf('/') + 1);
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(id) && looksLikeId(id)) into.add(id);
      collect(d.data, '', into);
    }
    return docs;
  };
  const byField = lister.listByField?.bind(lister);
  const byTime = lister.listByTime?.bind(lister);
  const sample = lister.sampleFieldType?.bind(lister);
  return {
    list: async (p, a, b) => keep(await lister.list(p, a, b)),
    ...(byField ? { listByField: async (p: string, f: string, a: string, b: string) => keep(await byField(p, f, a, b)) } : {}),
    ...(byTime ? { listByTime: async (p: string, f: string, a: string, b: string) => keep(await byTime(p, f, a, b)) } : {}),
    ...(sample ? { sampleFieldType: sample } : {}),
  };
}

async function openMonths(sql: postgres.Sql, from: string, to: string): Promise<number> {
  const first = addDays(parseBusinessDate(from), -1);
  const [year, month] = [Number(first.slice(0, 4)), Number(first.slice(5, 7))];
  const months = (Number(to.slice(0, 4)) - year) * 12 + Number(to.slice(5, 7)) - month + 1;
  let opened = 0;
  for (const o of await sql<{ id: string }[]>`select id::text as id from organizations order by id`) {
    const r = await withOrgPrincipal(o.id, (tx) => fiscalPeriodsRepo.seedCalendarMonths(tx, o.id, { startYear: year, startMonth: month, months }));
    opened += r.periodsInserted;
  }
  return opened;
}

/** Made-up money in the drawer, the safe and each linked online account, against opening equity, once per store. */
async function postPracticeOpening(actor: Actor, storeId: string, date: string): Promise<ChildResult['opening']> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    await authorize(tx, actor, 'run_cutover', {});
    const linked = new Set((await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account')).map((l) => l.v2Id));
    const accounts = (await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId)).filter((a) =>
      a.instrument === 'cash' ? a.storeId === storeId && (a.custodian === 'cashier' || a.custodian === 'office') : linked.has(a.id),
    );
    const equity = [...new Set(accounts.map((a) => a.storeId))].map((store) => ({
      accountCode: EQUITY,
      storeId: store,
      credit: `${BigInt(accounts.filter((a) => a.storeId === store).length) * PRACTICE_PESOS}.00`,
    }));
    const { created } = await postEntry(tx, {
      orgId: actor.orgId,
      entryDate: date,
      sourceType: 'opening_balance',
      sourceId: `practice:${storeId}`,
      idempotencyKey: `practice-opening:${storeId}`,
      memo: 'PRACTICE OPENING (made-up money, on a copy)',
      postedBy: actor.personId,
      lines: [
        ...accounts.map((a) => ({
          accountCode: a.glAccountCode,
          storeId: a.storeId,
          debit: `${PRACTICE_PESOS}.00`,
          ...(a.glAccountCode === '1140' ? { partyType: 'money_account', partyId: a.id } : {}),
        })),
        ...equity,
      ],
    });
    return { date, posted: created, accounts: accounts.length };
  });
}

const linksOfOrg = (orgId: string) => withOrgPrincipal(orgId, (tx) => v1ReplayRepo.listLinks(tx, orgId));
const landedOfOrg = async (orgId: string) => (await linksOfOrg(orgId)).filter((l) => l.state === 'landed');

async function run(input: ChildInput, sql: postgres.Sql, lister: V1Lister, ctx: ReplayContext): Promise<ChildResult> {
  const actor: Actor = { orgId: input.orgId, personId: input.operatorId };
  const sensitive = new Set<string>();
  const monthsOpened = await openMonths(sql, input.from, input.to);
  const opening = await postPracticeOpening(actor, input.storeId, addDays(parseBusinessDate(input.from), -1));
  const ports = livePorts({ lister: remembering(lister, sensitive), ctx });
  const notes: string[] = [];
  const replay = async (kind: string, to: string) => {
    const { counts } = await replayRun({ orgId: input.orgId, operatorId: input.operatorId, kinds: [kind], from: input.from, to, storeIds: [input.storeId] }, ports);
    notes.push(...counts.errorNotes);
    return counts;
  };

  const rows: KindRow[] = [];
  for (const kind of PRACTICE_KINDS) {
    const c = await replay(kind, input.to);
    rows.push({ kind, read: c.seen, landed: c.landed, refused: c.refused, already: c.alreadyLanded + c.changedInV1, errors: c.errors });
  }

  for (const r of await sql<{ n: string }[]>`
    select display_name as n from persons union select name from suppliers union select name from customers
    union select name from money_accounts union select name from stores union select v1_id from v1_master_links`) sensitive.add(r.n);
  const refusedLinks = (await linksOfOrg(input.orgId)).filter((l) => l.state === 'refused' && l.storeId === input.storeId && PRACTICE_KINDS.includes(l.kind));
  const grouped = new Map<string, ChildResult['refusals'][number]>();
  for (const l of refusedLinks) {
    const sentence = scrubSentence(l.reason ?? '', sensitive);
    const g = grouped.get(`${l.kind}|${sentence}`) ?? { kind: l.kind, sentence, count: 0 };
    g.count += 1;
    grouped.set(`${l.kind}|${sentence}`, g);
  }

  const match = await withOrgPrincipal(input.orgId, (tx) => loadMatch(tx, actor, { from: input.from, to: input.to, storeIds: [input.storeId], kinds: PRACTICE_KINDS }));
  const differing = match.filter((m) => m.v1Count !== m.v2Count || m.v1Amount !== m.v2Amount);

  const third = addDays(parseBusinessDate(input.from), 2);
  const secondTo = third < input.to ? third : input.to;
  const entries = async (): Promise<number> => (await sql<{ n: number }[]>`select count(*)::int as n from journal_entries where org_id = ${input.orgId}`)[0]!.n;
  const before = await landedOfOrg(input.orgId);
  const entriesBefore = await entries();
  let landedAgain = 0;
  let secondErrors = 0;
  for (const kind of PRACTICE_KINDS) {
    const c = await replay(kind, secondTo);
    landedAgain += c.landed;
    secondErrors += c.errors;
  }
  const after = await landedOfOrg(input.orgId);
  const idOf = new Map(after.map((l) => [`${l.kind}|${l.v1Path}`, l.v2Id]));
  const moved = before.filter((l) => idOf.get(`${l.kind}|${l.v1Path}`) !== l.v2Id).length;
  const shared = after.length - new Set(after.map((l) => `${l.kind}|${l.v2Id}`)).size;
  // With nothing newly landed, a new journal entry can only be a second copy.
  const posted = landedAgain === 0 && (await entries()) !== entriesBefore ? 1 : 0;

  writeSecret(
    input.fullFile,
    JSON.stringify(
      {
        refused: refusedLinks.map((l) => ({ kind: l.kind, v1Path: l.v1Path, businessDate: l.businessDate, v1Amount: l.v1Amount, reason: l.reason })),
        errors: notes,
        differing: differing.map((m) => ({ kind: m.kind, businessDate: m.businessDate, v1Count: m.v1Count, v1Amount: m.v1Amount, v2Count: m.v2Count, v2Amount: m.v2Amount })),
      },
      null,
      2,
    ),
  );

  return {
    envNames: Object.keys(process.env).sort(),
    monthsOpened,
    opening,
    rows,
    refusals: [...grouped.values()].sort((a, b) => PRACTICE_KINDS.indexOf(a.kind) - PRACTICE_KINDS.indexOf(b.kind) || b.count - a.count),
    errorNotes: [...new Set(notes.map((n) => scrubSentence(n.replace(/^stores\/[^ ]+: /, ''), sensitive)))],
    compare: PRACTICE_KINDS.map((kind) => ({ kind, days: differing.filter((m) => m.kind === kind).map((m) => m.businessDate) })),
    secondRun: { from: input.from, to: secondTo, landedTwice: moved + shared + posted, landedAfterRefusal: landedAgain, errors: secondErrors },
  };
}

/** Takes back every landed replay record of every company, through the kinds' own wipes, so the purge can run. */
async function wipe(input: ChildInput, sql: postgres.Sql, lister: V1Lister): Promise<WipeResult> {
  const ports = livePorts({ lister });
  let wiped = 0;
  const notes: string[] = [];
  for (const { orgId, personId } of input.operators) {
    // Up to three rounds: a record kept because something later still stood on it goes on the next.
    for (let round = 0; round < 3; round += 1) {
      const links = await landedOfOrg(orgId);
      if (links.length === 0) break;
      const kinds = [...new Set(links.map((l) => l.kind))].filter((k) => REPLAY_KINDS[k]);
      const dates = links.map((l) => l.businessDate).filter((d): d is string => d !== null).sort();
      const first = dates[0] ?? input.from;
      let to = dates[dates.length - 1] ?? input.to;
      for (;;) {
        const back = addDays(parseBusinessDate(to), -91);
        const from = back > first ? back : first;
        const { counts } = await wipeReplay({ orgId, operatorId: personId, kinds, from, to }, ports);
        wiped += counts.wiped;
        notes.push(...counts.errorNotes.map((n) => scrubSentence(n.replace(/^stores\/[^ ]+ /, ''), [])));
        if (from === first) break;
        to = addDays(parseBusinessDate(from), -1);
      }
    }
  }
  const [left] = await sql<{ n: number }[]>`select count(*)::int as n from v1_replay_links where state = 'landed'`;
  return { wiped, left: left!.n, errorNotes: [...new Set(notes)].slice(0, 10) };
}

export async function runPracticeChild(lister: V1Lister | null, ctx: ReplayContext = {}): Promise<void> {
  const url = assertCopy();
  const input = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as ChildInput;
  if (!lister) throw new Error('V1_ERP_FIRESTORE_KEY_PATH is not set, so the old ERP cannot be read.');
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const result = input.mode === 'wipe' ? await wipe(input, sql, lister) : await run(input, sql, lister, ctx);
    writeSecret(input.outFile, JSON.stringify(result));
  } finally {
    await sql.end({ timeout: 5 });
    await closeDb();
  }
}

export function reportChildFailure(err: unknown): void {
  const message = err instanceof Error ? ((err as Error & { userMessage?: string }).userMessage ?? err.message) : String(err);
  console.error(`practice child failed: ${scrubSentence(message.replace(/postgres(ql)?:\/\/[^ ]+/gi, '<url>'), [])}`);
}
