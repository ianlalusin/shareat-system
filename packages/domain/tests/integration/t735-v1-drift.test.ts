/**
 * T-735 S1 (BUILDER) - the nightly "what changed in v1" check against real Postgres (TEST_DATABASE_URL, migration 0338). docs/tasks/735-v1-nightly-drift-check.md.
 * The v1 lister is INJECTED in every leg: nothing here touches Firestore. The v1 content hash and `kind.listV1` are the replay's own (the real `sales_day` kind).
 *
 * Every leg names the mutant it kills:
 *  D1 detection .......... mutant: added / edited / deleted not found, or a refused link whose v1 doc vanished not reported, or a finding made for a record that is unchanged
 *  D2 done-when .......... mutant: a finding that does not clear when v1 and the link agree again, or a deleted one that clears by itself / is not dismissible
 *  D3 a missed night ..... mutant: the baseline is "last night" instead of the links
 *  D4 the window ......... mutant: the store checked after Last day on v1 + 7, a day after the last day compared, a day before the first replayed day or outside N days compared
 *  D4b flag + reads + kinds mutant: a reverted edit leaves the 'changed in v1' flag on the link; reads counts filtered docs not raw ones; a kind's window starts at another kind's first date
 *  D5 writes nothing ..... mutant: the check lands, voids or posts (row counts of every replay target table change)
 *  D6 the switch ......... mutant: the nightly job reads v1 with the switch Off, or a manual check is blocked by it
 *  D7 failures ........... mutant: a lister that throws is read as "everything deleted", or wipes open findings
 *  D8 capabilities ....... mutant: authorize('run_legacy_replay') removed from checkV1Drift / loadDrift / countOpenDrift / dismissDrift (a manager gets in)
 *  D9 dismissal .......... mutant: an added or edited finding dismissible, no reason needed, no audit row, a dismissed finding reopened by the next night
 *  D10 data shape ........ mutant: the CHECKs, the open-unique index or the org RLS dropped; a seed that drifted from the registry default
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { RULE_REGISTRY } from '../../src/business-rules/registry';
import { RefusalError } from '../../src/shared/refusal';
import type { OrgReplayKind } from '../../src/replay/types';
import { REPLAY_KINDS, checkV1Drift, countOpenDrift, dismissDrift, loadDrift, v1ContentHash, v1DriftSweep, type ReplayKind, type V1Doc, type V1Lister } from '../../src/replay';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${Date.now().toString(36)}${++seq}`;
const TODAY = '2026-12-20';

interface WorldOpts {
  lastDay?: string | null;
}

async function world(opts: WorldOpts = {}) {
  const code = uid('t735');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('S')}, 'Lipa') returning id`;
  const storeId = s!.id;
  const person = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Alice Admin', 'admin');
  const managerId = await person('Manny Manager', 'manager');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  const v1Store = uid('T735').toUpperCase();
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, v1_last_day, created_by)
    values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${v1Store}, ${opts.lastDay ?? null}, ${adminId})`;
  const [run] = await sql<{ id: string }[]>`
    insert into v1_replay_runs (org_id, started_by, kinds, store_ids, date_from, date_to, mode, status)
    values (${orgId}, ${adminId}, ${['sales_day']}, ${[]}, '2026-11-01', '2026-11-02', 'replay', 'succeeded') returning id`;
  return { orgId, storeId, adminId, managerId, v1Store, runId: run!.id };
}
type World = Awaited<ReturnType<typeof world>>;

const path = (w: World, date: string) => `stores/${w.v1Store}/salesDays/${date}`;
const doc = (w: World, date: string, data: Record<string, unknown> = { totalSales: 1000 }): V1Doc => ({ path: path(w, date), data });

/** A link as the replay would have written it when it judged `d`. */
async function link(w: World, d: V1Doc, over: { state?: 'landed' | 'refused'; hash?: string; reason?: string | null } = {}) {
  const date = d.path.slice(-10);
  const state = over.state ?? 'landed';
  const reason = over.reason !== undefined ? over.reason : state === 'refused' ? 'a refusal sentence' : null;
  const v2Id = state === 'landed' ? '00000000-0000-4000-8000-000000000735' : null;
  await sql`
    insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, v2_table, v2_id, reason)
    values (${w.orgId}, ${w.runId}, 'sales_day', ${w.storeId}, ${date}, ${d.path}, ${over.hash ?? v1ContentHash(d.data)}, ${state}, ${state === 'landed' ? 'sales_days' : null}, ${v2Id}, ${reason})`;
}

/** An injected v1 lister over a mutable set of docs; counts the docs it handed out (the Firestore reads). */
function fakeV1(initial: V1Doc[]) {
  const state = { docs: [...initial], reads: 0, calls: 0, boom: null as Error | null };
  const lister: V1Lister = {
    list: async (_p, from, to) => {
      state.calls += 1;
      if (state.boom) throw state.boom;
      const out = state.docs.filter((d) => d.path.slice(-10) >= from && d.path.slice(-10) <= to && d.path.includes(_p.split('/')[1]!));
      state.reads += out.length;
      return out;
    },
  };
  return { state, lister };
}

const openOf = (w: World) =>
  sql<{ id: string; v1_path: string; change: string; business_date: string; cleared_at: Date | null; clear_reason: string | null; cleared_by: string | null }[]>`
    select id, v1_path, change, business_date::text as business_date, cleared_at, clear_reason, cleared_by from v1_drift where org_id = ${w.orgId} order by v1_path, first_seen_at`;
const openOnly = async (w: World) => (await openOf(w)).filter((r) => r.cleared_at === null);
const actorOf = (w: World, who: 'admin' | 'manager' = 'admin') => ({ orgId: w.orgId, personId: who === 'admin' ? w.adminId : w.managerId });
const setRule = (w: World, key: string, value: number) =>
  sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${w.orgId}, ${key}, ${value}, '2000-01-01', null, 'test')`;

const TARGETS = ['sales_days', 'remittances', 'supplier_invoices', 'expenses', 'ap_payments', 'journal_entries', 'journal_lines', 'v1_replay_links', 'v1_replay_runs'];
async function counts(w: World): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TARGETS) {
    const where = t === 'journal_lines' ? `entry_id in (select id from journal_entries where org_id = '${w.orgId}')` : `org_id = '${w.orgId}'`;
    const [r] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from ${t} where ${where}`);
    out[t] = r!.n;
  }
  return out;
}

/** The replayed week of the scenario: 5 Dec .. 9 Dec, landed, plus its v1 listing. */
async function replayedWeek(w: World) {
  const days = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09'];
  const docs = days.map((d, i) => doc(w, d, { totalSales: 1000 + i }));
  for (const d of docs) await link(w, d);
  return docs;
}

describe('T-735 D1/D2 detection and the Done-when scenario', () => {
  it('editing one receipt, adding one and deleting one in the fake v1 shows EXACTLY three findings; a re-run clears edited + added; deleted stays until dismissed with a reason', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1(docs);
    const input = { today: TODAY };
    const deps = { lister: v1.lister };

    const quiet = await checkV1Drift(actorOf(w), input, deps);
    expect(quiet).toMatchObject({ added: 0, edited: 0, deleted: 0 });
    expect(await openOnly(w)).toHaveLength(0);

    // v1 after staff edit 7 Dec, delete 8 Dec, add 10 Dec.
    const edited = { ...docs[2]!, data: { totalSales: 9999 } };
    const added = doc(w, '2026-12-10', { totalSales: 500 });
    v1.state.docs = [docs[0]!, docs[1]!, edited, docs[4]!, added];
    const r = await checkV1Drift(actorOf(w), input, deps);
    expect(r).toMatchObject({ added: 1, edited: 1, deleted: 1, stores: 1 });
    const found = await openOnly(w);
    expect(found.map((f) => [f.v1_path.slice(-10), f.change]).sort()).toEqual([['2026-12-07', 'edited'], ['2026-12-08', 'deleted'], ['2026-12-10', 'added']]);
    // a second night with nothing new changes nothing (idempotent): still exactly three open
    await checkV1Drift(actorOf(w), input, deps);
    expect(await openOnly(w)).toHaveLength(3);
    // the existing red flag is set on the edited LANDED link
    const [flag] = await sql<{ reason: string | null }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and v1_path = ${edited.path}`;
    expect(flag!.reason).toBe('changed in v1');

    // "re-running the replay": the harness rewrites the edited day's link to the new hash and judges the added day (a landed link). The deleted day's link is untouched.
    await sql`update v1_replay_links set v1_hash = ${v1ContentHash(edited.data)}, reason = null where org_id = ${w.orgId} and v1_path = ${edited.path}`;
    await link(w, added);
    const again = await checkV1Drift(actorOf(w), input, deps);
    expect(again.cleared).toBe(2);
    const left = await openOnly(w);
    expect(left.map((f) => [f.v1_path.slice(-10), f.change])).toEqual([['2026-12-08', 'deleted']]);
    // another night: the deleted one STAYS
    await checkV1Drift(actorOf(w), input, deps);
    expect(await openOnly(w)).toHaveLength(1);

    // dismissed with a reason: gone from the open list, audited, and never reopened by the next night
    await withOrgPrincipal(w.orgId, (tx) => dismissDrift(tx, actorOf(w), { driftId: left[0]!.id, reason: 'v1 record was a duplicate; v2 kept' }));
    expect(await openOnly(w)).toHaveLength(0);
    await checkV1Drift(actorOf(w), input, deps);
    expect(await openOnly(w)).toHaveLength(0);
    const audits = await sql<{ after: { reason: string }; actor_person_id: string }[]>`select after, actor_person_id from audit_log where org_id = ${w.orgId} and action = 'replay.drift_dismissed'`;
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after.reason).toBe('v1 record was a duplicate; v2 kept');
    expect(audits[0]!.actor_person_id).toBe(w.adminId);
  });

  it('a REFUSED link whose v1 doc was deleted shows as deleted; a refused link whose doc was edited shows as edited and is not given the landed flag', async () => {
    const w = await world();
    const gone = doc(w, '2026-12-05', { totalSales: 1 });
    const edit = doc(w, '2026-12-06', { totalSales: 2 });
    await link(w, gone, { state: 'refused' });
    await link(w, edit, { state: 'refused' });
    const v1 = fakeV1([{ ...edit, data: { totalSales: 3 } }]);
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    expect(r).toMatchObject({ added: 0, edited: 1, deleted: 1 });
    const [l] = await sql<{ reason: string }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and v1_path = ${edit.path}`;
    expect(l!.reason).toBe('a refusal sentence');
  });
});

describe('T-735 D3 a missed night is still caught', () => {
  it('the baseline is the links: an edit made three nights ago and never checked is found by the next run', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1(docs);
    await checkV1Drift(actorOf(w), { today: '2026-12-10' }, { lister: v1.lister });
    expect(await openOnly(w)).toHaveLength(0);
    // staff edit on the 11th; the 11th, 12th and 13th nights never run; the 14th's run finds it
    v1.state.docs = [docs[0]!, { ...docs[1]!, data: { totalSales: 42 } }, docs[2]!, docs[3]!, docs[4]!];
    const r = await checkV1Drift(actorOf(w), { today: '2026-12-14' }, { lister: v1.lister });
    expect(r.edited).toBe(1);
  });
});

describe('T-735 D4 the window', () => {
  it('stops at Last day on v1 + 7; checks up to min(yesterday, last day); never before the first replayed day or beyond N days', async () => {
    const w = await world({ lastDay: '2027-01-31' });
    const first = doc(w, '2027-01-10');
    await link(w, first);
    const afterLast = doc(w, '2027-02-02', { totalSales: 5 }); // v1 has a day after Last day on v1: never compared
    const beforeFirst = doc(w, '2027-01-05', { totalSales: 6 }); // before the first replayed day: never compared
    const v1 = fakeV1([first, afterLast, beforeFirst]);
    const r1 = await checkV1Drift(actorOf(w), { today: '2027-02-07' }, { lister: v1.lister }); // last day + 7 = 7 Feb: still checked
    expect(r1.stores).toBe(1);
    expect(r1.added).toBe(0);
    const calls = v1.state.calls;
    const r2 = await checkV1Drift(actorOf(w), { today: '2027-02-08' }, { lister: v1.lister }); // 8 Feb: stopped
    expect(r2.stores).toBe(0);
    expect(v1.state.calls).toBe(calls);

    // the N-day window: a v1 doc older than today - 42 days is not compared even though it lies after the first replayed day
    const w2 = await world();
    const old = doc(w2, '2026-10-01');
    const recent = doc(w2, '2026-12-10');
    await link(w2, old);
    await link(w2, recent);
    const stale = fakeV1([old, recent]);
    stale.state.docs = [recent]; // the old one was deleted in v1, but 20 Dec - 42 days = 8 Nov: out of the window
    const r3 = await checkV1Drift(actorOf(w2), { today: TODAY }, { lister: stale.lister });
    expect(r3.deleted).toBe(0);
    await setRule(w2, 'replay.drift_window_days', 92);
    const r4 = await checkV1Drift(actorOf(w2), { today: TODAY }, { lister: stale.lister });
    expect(r4.deleted).toBe(1);
  });

  it('a store with nothing replayed yet is not read at all', async () => {
    const w = await world();
    const v1 = fakeV1([doc(w, '2026-12-05')]);
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    expect(r.stores).toBe(0);
    expect(v1.state.calls).toBe(0);
  });
});

describe('T-735 D4b audit conditions: the flag comes off, reads are raw, each kind has its own window start', () => {
  it('C1: an edit flags the landed link; v1 reverting closes the finding AND takes the flag off the link', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1(docs);
    const deps = { lister: v1.lister };
    v1.state.docs = docs.map((d, i) => (i === 2 ? { ...d, data: { totalSales: 9999 } } : d));
    await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    const flag = () => sql<{ reason: string | null }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and v1_path = ${docs[2]!.path}`;
    expect((await flag())[0]!.reason).toBe('changed in v1');
    v1.state.docs = docs;
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect(r.cleared).toBe(1);
    expect(await openOnly(w)).toHaveLength(0);
    expect((await flag())[0]!.reason).toBeNull();
  });

  it('C2: reads counts every document the reader handed back, not only what the kind kept after filtering', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const lister: V1Lister = { list: async () => docs };
    const keepsOne: ReplayKind = { ...(REPLAY_KINDS['sales_day'] as ReplayKind), listV1: async (l, s, f, t) => (await l.list(`stores/${s.v1StoreId}/salesDays`, f, t)).slice(0, 1) };
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister, kinds: { sales_day: keepsOne } });
    expect(r.reads).toBe(5);
  });

  it("each kind's window starts at its OWN first replayed day: an unreplayed stretch of a younger kind is not 'added'", async () => {
    const w = await world();
    await replayedWeek(w); // sales_day from 5 Dec
    const mk = (date: string): V1Doc => ({ path: `stores/${w.v1Store}/other/${date}`, data: { n: 1 } });
    await sql`
      insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, reason)
      values (${w.orgId}, ${w.runId}, 'other', ${w.storeId}, '2026-12-15', ${mk('2026-12-15').path}, ${v1ContentHash(mk('2026-12-15').data)}, 'refused', 'x')`;
    const all = [mk('2026-12-08'), mk('2026-12-15'), mk('2026-12-16')];
    const lister: V1Lister = { list: async (p, from, to) => all.filter((d) => p.endsWith('/other') && d.path.slice(-10) >= from && d.path.slice(-10) <= to) };
    const other: ReplayKind = { ...(REPLAY_KINDS['sales_day'] as ReplayKind), kind: 'other', listV1: (l, s, f, t) => l.list(`stores/${s.v1StoreId}/other`, f, t), v1BusinessDate: (d) => d.path.slice(-10) };
    const sales: ReplayKind = { ...(REPLAY_KINDS['sales_day'] as ReplayKind), listV1: async () => [] };
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister, kinds: { sales_day: sales, other } });
    const added = (await openOnly(w)).filter((f) => f.change === 'added');
    expect(added.map((f) => f.v1_path.slice(-10))).toEqual(['2026-12-16']);
    expect(r.added).toBe(1);
  });
});

describe('T-735 D5 the check lands, voids and posts nothing', () => {
  it('row counts of every replay target table are unchanged by a check that finds all three kinds of change', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1([docs[0]!, { ...docs[1]!, data: { totalSales: 77 } }, docs[2]!, docs[3]!, doc(w, '2026-12-10')]); // one edited, one deleted (9 Dec), one added
    const before = await counts(w);
    const [auditBefore] = await sql<{ n: number }[]>`select count(*)::int as n from audit_log where org_id = ${w.orgId}`;
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    expect(r.added + r.edited + r.deleted).toBe(3);
    expect(await counts(w)).toEqual(before);
    const [auditAfter] = await sql<{ n: number }[]>`select count(*)::int as n from audit_log where org_id = ${w.orgId}`;
    expect(auditAfter!.n).toBe(auditBefore!.n); // no audit row either: the report is not an act on a record
  });
});

describe('T-735 D6 the switch and the nightly job', () => {
  it('Off (the default): the cron job makes NO v1 read and says so; a manual run is not blocked; On: the cron job reads and records, with the job run recorded', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1([docs[0]!, docs[1]!, docs[2]!, docs[3]!]); // 9 Dec deleted
    const now = new Date('2026-12-19T18:30:00Z'); // 02:30 Manila on the 20th
    const off = await v1DriftSweep({ orgId: w.orgId, now, trigger: 'cron', lister: v1.lister });
    expect(off.outcomes[0]!.detail).toContain('switch off');
    expect(v1.state.calls).toBe(0);
    expect(await openOnly(w)).toHaveLength(0);

    const manual = await v1DriftSweep({ orgId: w.orgId, now, trigger: 'manual', lister: v1.lister });
    expect(v1.state.calls).toBeGreaterThan(0);
    expect(manual.outcomes[0]!.posted).toBe(1);

    await setRule(w, 'replay.drift_check_enabled', 1);
    v1.state.calls = 0;
    const on = await v1DriftSweep({ orgId: w.orgId, now, trigger: 'cron', lister: v1.lister });
    expect(v1.state.calls).toBeGreaterThan(0);
    expect(on.hadFailures).toBe(false);
    expect(on.outcomes[0]!.detail).toMatch(/deleted 1/);
    const runs = await sql<{ job: string; trigger: string; outcome: string }[]>`select job, trigger, outcome from scheduler_runs where org_id = ${w.orgId} and job = 'replay_drift_check'`;
    // No order asserted: all three sweeps share one injected `now`, which runJobForOrg stores as started_at, so the rows tie and any order is legal. Each run's own facts are asserted above.
    expect(runs.map((r) => r.trigger).sort()).toEqual(['cron', 'cron', 'manual']);
    expect(runs.every((r) => r.outcome === 'ok')).toBe(true);
  });

  it('a server with no v1 connection (no lister) is a failure line for the job, never a quiet pass', async () => {
    const w = await world();
    await setRule(w, 'replay.drift_check_enabled', 1);
    const r = await v1DriftSweep({ orgId: w.orgId, now: new Date('2026-12-19T18:30:00Z'), trigger: 'cron', lister: null });
    expect(r.hadFailures).toBe(true);
  });
});

describe('T-735 D7 a v1 that cannot be read is never read as "deleted"', () => {
  it('a throwing lister reports the failure, invents no findings and clears none', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1([docs[0]!]); // four deleted
    await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    expect(await openOnly(w)).toHaveLength(4);
    v1.state.boom = new Error('v1 unreachable');
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.message).toBe('v1 unreachable');
    expect(r.cleared).toBe(0);
    expect(await openOnly(w)).toHaveLength(4);
  });
});

describe('T-735 D8 capabilities: every entry refuses a manager', () => {
  it('checkV1Drift, loadDrift, countOpenDrift and dismissDrift all refuse a manager; an admin passes', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1([docs[0]!]);
    await expect(checkV1Drift(actorOf(w, 'manager'), { today: TODAY }, { lister: v1.lister })).rejects.toThrow();
    expect(v1.state.calls).toBe(0);
    await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    const [row] = await openOnly(w);
    await expect(withOrgPrincipal(w.orgId, (tx) => loadDrift(tx, actorOf(w, 'manager')))).rejects.toThrow();
    await expect(withOrgPrincipal(w.orgId, (tx) => countOpenDrift(tx, actorOf(w, 'manager')))).rejects.toThrow();
    await expect(withOrgPrincipal(w.orgId, (tx) => dismissDrift(tx, actorOf(w, 'manager'), { driftId: row!.id, reason: 'x' }))).rejects.toThrow();
    expect((await openOnly(w)).length).toBe(4);
    expect(await withOrgPrincipal(w.orgId, (tx) => loadDrift(tx, actorOf(w)))).toHaveLength(4);
    expect(await withOrgPrincipal(w.orgId, (tx) => countOpenDrift(tx, actorOf(w)))).toBe(4);
  });
});

describe('T-735 D9 dismissal', () => {
  it('only a DELETED finding, only with a reason, only while open; an added or edited one refuses', async () => {
    const w = await world();
    const docs = await replayedWeek(w);
    const v1 = fakeV1([{ ...docs[0]!, data: { totalSales: 5 } }, docs[1]!, docs[2]!, docs[3]!, doc(w, '2026-12-10')]); // edited 5 Dec, deleted 9 Dec, added 10 Dec
    await checkV1Drift(actorOf(w), { today: TODAY }, { lister: v1.lister });
    const rows = await openOnly(w);
    const byChange = (c: string) => rows.find((r) => r.change === c)!;
    const dismiss = (id: string, reason: string) => withOrgPrincipal(w.orgId, (tx) => dismissDrift(tx, actorOf(w), { driftId: id, reason }));
    await expect(dismiss(byChange('edited').id, 'ignore')).rejects.toBeInstanceOf(RefusalError);
    await expect(dismiss(byChange('added').id, 'ignore')).rejects.toBeInstanceOf(RefusalError);
    await expect(dismiss(byChange('deleted').id, '   ')).rejects.toBeInstanceOf(RefusalError);
    expect(await openOnly(w)).toHaveLength(3);
    await dismiss(byChange('deleted').id, 'kept in v2');
    await expect(dismiss(byChange('deleted').id, 'again')).rejects.toBeInstanceOf(RefusalError);
    expect(await openOnly(w)).toHaveLength(2);
  });
});

describe('T-735 D10 the data shape', () => {
  it('the CHECKs refuse a person dismissing an added finding, a cleared row with no reason, and a second open row for the same record', async () => {
    const w = await world();
    const ins = (change: string, p: string) => sql`insert into v1_drift (org_id, store_id, kind, v1_path, business_date, change) values (${w.orgId}, ${w.storeId}, 'sales_day', ${p}, '2026-12-05', ${change})`;
    await ins('added', 'a/1');
    await expect(ins('added', 'a/1')).rejects.toThrow(/v1_drift_open_org_kind_path_key/);
    await expect(ins('moved', 'a/2')).rejects.toThrow(/v1_drift_change_check/);
    await expect(sql`update v1_drift set cleared_at = now() where org_id = ${w.orgId}`).rejects.toThrow(/v1_drift_cleared_shape_check/);
    await expect(sql`update v1_drift set cleared_at = now(), clear_reason = 'x', cleared_by = ${w.adminId} where org_id = ${w.orgId}`).rejects.toThrow(/v1_drift_dismiss_deleted_only_check/);
    // once cleared, a new open row for the same record is allowed (the partial unique index only covers open rows)
    await sql`update v1_drift set cleared_at = now(), clear_reason = 'agree again' where org_id = ${w.orgId}`;
    await ins('added', 'a/1');
  });

  it("another organisation never reads this one's findings (RLS)", async () => {
    const w = await world();
    const other = await world();
    const docs = await replayedWeek(w);
    await checkV1Drift(actorOf(w), { today: TODAY }, { lister: fakeV1([docs[0]!]).lister });
    const seen = await withOrgPrincipal(other.orgId, (tx) => loadDrift(tx, actorOf(other)));
    expect(seen).toHaveLength(0);
    expect(await withOrgPrincipal(w.orgId, (tx) => countOpenDrift(tx, actorOf(w)))).toBe(4);
  });

  it('migration 0338 seeds exactly the two replay rules, with the registry defaults', () => {
    const dir = join(__dirname, '..', '..', '..', 'db', 'migrations');
    const file = readdirSync(dir).find((n) => n.startsWith('0338_'))!;
    const text = readFileSync(join(dir, file), 'utf8');
    const seeds = [...text.matchAll(/SELECT o\."id", '([a-z_.]+)', (\d+)::numeric/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(seeds).toEqual([
      ['replay.drift_window_days', RULE_REGISTRY['replay.drift_window_days'].default],
      ['replay.drift_check_enabled', RULE_REGISTRY['replay.drift_check_enabled'].default],
    ]);
    expect(RULE_REGISTRY['replay.drift_window_days']).toMatchObject({ min: '7', max: '92', unit: 'days' });
    expect(RULE_REGISTRY['replay.drift_check_enabled']).toMatchObject({ default: '0', unit: 'flag' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// S2 (migration 0346): the org-wide loyalty MEMBERS. Mutants this block kills:
//  L1 a member whose v1 points changed is not flagged `edited` (or flagged twice), an unchanged one is, a new parked one is not `added`, a vanished one is not `deleted`, v1 reverting leaves the finding open
//  L2 a v2-native member or a refused (claimed) parked record is flagged; the check lands/settles anything
//  L3 org isolation; the reads of the org pass are not counted; a pass over budget is truncated silently instead of skipped with a reason
//  L4 the table: store_id set with business_date null accepted; two open findings for one org-wide path; two for one store path
// ---------------------------------------------------------------------------------------------------------------------
interface LoyaltyFake {
  members: V1Doc[];
  legacy: V1Doc[];
  secrets: Record<string, V1Doc>;
}
const reader = (f: LoyaltyFake) => ({
  rewards: async () => [],
  members: async () => f.members,
  legacyMembers: async () => f.legacy,
  ledgerOf: async () => [],
  secretOf: async (p: string) => f.secrets[p] ?? null,
  redemptions: async () => [],
  logs: async () => [],
});
const mem = (id: string, data: Record<string, unknown> = {}): V1Doc => ({ path: `customers/${id}`, data: { name: 'Mia', pointsBalance: 100, ...data } });
const parked = (id: string, data: Record<string, unknown> = {}): V1Doc => ({ path: `legacyLoyaltyCustomers/${id}`, data: { name: 'Old', status: 'parked', newPoints: 40, ...data } });
const memberKind = () => REPLAY_KINDS['loyalty_member'] as OrgReplayKind;
let phoneN = 0;
const phoneId = () => `0917${String((Date.now() % 1_000_000) * 7 + ++phoneN).padStart(7, '0').slice(-7)}`;

/** Links as the replay would have left them for what the fake v1 holds now. */
async function replayedMembers(w: World, f: LoyaltyFake, refused: readonly string[] = []) {
  const docs = await memberKind().listOrg({ loyaltyReader: reader(f) }, w.orgId);
  for (const d of docs) {
    const isRefused = refused.some((r) => d.path.endsWith(r));
    await sql`
      insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, v1_amount, state, v2_table, v2_id, reason)
      values (${w.orgId}, ${w.runId}, 'loyalty_member', null, null, ${d.path}, ${v1ContentHash(d.data)}, ${memberKind().v1Amount(d)}, ${isRefused ? 'refused' : 'landed'}, ${isRefused ? null : 'loyalty_members'}, ${isRefused ? null : '00000000-0000-4000-8000-000000000746'}, ${isRefused ? 'already claimed in v1' : null})`;
  }
  return docs;
}
const loyaltyDeps = (f: LoyaltyFake, extra: { readBudget?: number } = {}) => ({ lister: { list: async () => [] } as V1Lister, ctx: { loyaltyReader: reader(f) }, ...extra });
const orgWideOpen = (w: World) =>
  sql<{ v1_path: string; change: string; store_id: string | null; business_date: string | null }[]>`
    select v1_path, change, store_id, business_date::text as business_date from v1_drift where org_id = ${w.orgId} and cleared_at is null and store_id is null order by v1_path`;

describe('T-735 S2 L1/L2 loyalty members: edited / added / deleted, nothing else', () => {
  it('a changed balance is ONE edited finding (no store, no date) and the link turns red; unchanged, native and claimed members raise nothing; v1 reverting clears it', async () => {
    const w = await world();
    const [pa, pb, pc] = [phoneId(), phoneId(), phoneId()];
    const f: LoyaltyFake = { members: [mem(pa), mem(pb, { pointsBalance: 5 })], legacy: [parked(pc, { status: 'claimed' })], secrets: {} };
    await replayedMembers(w, f, [pc]);
    const before = await counts(w);
    const deps = loyaltyDeps(f);
    const quiet = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect([quiet.added, quiet.edited, quiet.deleted]).toEqual([0, 0, 0]);
    expect(await orgWideOpen(w)).toHaveLength(0);

    f.members[0] = mem(pa, { pointsBalance: 130 });
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect([r.added, r.edited, r.deleted]).toEqual([0, 1, 0]);
    const open = await orgWideOpen(w);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ change: 'edited', store_id: null, business_date: null });
    const [flag] = await sql<{ reason: string | null }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and v1_path = ${open[0]!.v1_path}`;
    expect(flag!.reason).toBe('changed in v1');
    // a second night over the same state: still ONE finding (the org-wide unique index upserts)
    await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect(await orgWideOpen(w)).toHaveLength(1);
    // the check settles nothing: only the link flag differs
    expect({ ...(await counts(w)) }).toEqual(before);
    // v1 reverts: the finding clears and the flag comes off
    f.members[0] = mem(pa);
    const back = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect(back.cleared).toBe(1);
    expect(await orgWideOpen(w)).toHaveLength(0);
    expect((await sql<{ reason: string | null }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and v1_path = ${open[0]!.v1_path}`)[0]!.reason).toBeNull();
  });

  it('a new parked member is added; a member gone from v1 is deleted and a dismissal sticks (audited with no store)', async () => {
    const w = await world();
    const [pa, pb] = [phoneId(), phoneId()];
    const f: LoyaltyFake = { members: [mem(pa), mem(pb)], legacy: [], secrets: {} };
    await replayedMembers(w, f);
    f.legacy = [parked(phoneId())];
    f.members = [f.members[0]!];
    const deps = loyaltyDeps(f);
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect([r.added, r.edited, r.deleted]).toEqual([1, 0, 1]);
    const open = await orgWideOpen(w);
    expect(open.map((o) => o.change).sort()).toEqual(['added', 'deleted']);
    const rows = await withOrgPrincipal(w.orgId, (tx) => loadDrift(tx, actorOf(w)));
    expect(rows.every((x) => x.storeName === null && x.businessDate === null)).toBe(true);
    const del = rows.find((x) => x.change === 'deleted')!;
    await withOrgPrincipal(w.orgId, (tx) => dismissDrift(tx, actorOf(w), { driftId: del.id, reason: 'Member asked to be removed in v1' }));
    await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect((await orgWideOpen(w)).map((o) => o.change)).toEqual(['added']);
    expect(await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'replay.drift_dismissed' and store_id is null`).toHaveLength(1);
  });

  it('no replayed members = nothing to compare and no v1 read of the org kinds; no reader = a plain note, not an error', async () => {
    const w = await world();
    const f: LoyaltyFake = { members: [mem(phoneId())], legacy: [], secrets: {} };
    const r0 = await checkV1Drift(actorOf(w), { today: TODAY }, loyaltyDeps(f));
    expect(r0.reads).toBe(0);
    expect(await orgWideOpen(w)).toHaveLength(0);
    await replayedMembers(w, f);
    const r1 = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: { list: async () => [] } });
    expect(r1.errors).toEqual([]);
    expect(r1.notes.join(' ')).toContain('no v1 loyalty reader');
  });
});

describe('T-735 S2 L3 isolation, reads and the budget', () => {
  it("another organisation's members are neither compared nor shown", async () => {
    const w = await world();
    const other = await world();
    const [pa, px] = [phoneId(), phoneId()];
    const f: LoyaltyFake = { members: [mem(pa)], legacy: [], secrets: {} };
    const g: LoyaltyFake = { members: [mem(px)], legacy: [], secrets: {} };
    await replayedMembers(w, f);
    await replayedMembers(other, g);
    f.members[0] = mem(pa, { pointsBalance: 7 });
    await checkV1Drift(actorOf(w), { today: TODAY }, loyaltyDeps(f));
    expect(await orgWideOpen(w)).toHaveLength(1);
    expect(await orgWideOpen(other)).toHaveLength(0);
    expect(await withOrgPrincipal(other.orgId, (tx) => loadDrift(tx, actorOf(other)))).toHaveLength(0);
  });

  it('the org pass counts its reads (a live member = the customer and its secrets/auth, a parked one = one) and a pass over the budget is skipped WITH the reason', async () => {
    const w = await world();
    const f: LoyaltyFake = { members: [mem(phoneId()), mem(phoneId())], legacy: [parked(phoneId())], secrets: {} };
    await replayedMembers(w, f);
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, loyaltyDeps(f));
    expect(r.reads).toBe(2 * 2 + 1);
    const skipped = await checkV1Drift(actorOf(w), { today: TODAY }, loyaltyDeps(f, { readBudget: 5 }));
    expect(skipped.reads).toBe(0);
    expect(skipped.notes.join(' ')).toMatch(/Loyalty members: not checked tonight.*5/);
    expect(skipped.edited + skipped.added + skipped.deleted + skipped.cleared).toBe(0);
    expect(await orgWideOpen(w)).toHaveLength(0);
  });
});

describe('T-735 S2 L4 the table after migration 0346', () => {
  it('store_id and business_date are set together or not at all; one open finding per path for each shape', async () => {
    const w = await world();
    const ins = (store: string | null, date: string | null, path: string, kind = 'loyalty_member') =>
      sql`insert into v1_drift (org_id, store_id, kind, v1_path, business_date, change) values (${w.orgId}, ${store}, ${kind}, ${path}, ${date}, 'edited')`;
    await expect(ins(w.storeId, null, 'p/1')).rejects.toThrow(/v1_drift_org_wide_pair_check/);
    await expect(ins(null, '2026-12-05', 'p/2')).rejects.toThrow(/v1_drift_org_wide_pair_check/);
    await ins(null, null, 'customers/h:1');
    await expect(ins(null, null, 'customers/h:1')).rejects.toThrow(/v1_drift_open_org_wide_key/);
    await ins(w.storeId, '2026-12-05', 'stores/x/salesDays/2026-12-05', 'sales_day');
    await expect(ins(w.storeId, '2026-12-06', 'stores/x/salesDays/2026-12-05', 'sales_day')).rejects.toThrow(/v1_drift_open_org_kind_path_key/);
    // a cleared org-wide row frees the path
    await sql`update v1_drift set cleared_at = now(), clear_reason = 'agree again' where org_id = ${w.orgId} and store_id is null`;
    await ins(null, null, 'customers/h:1');
  });

  it('migration 0346 is the one journal entry after 0342, 4 days on, with a lock timeout', () => {
    const dir = join(__dirname, '..', '..', '..', 'db', 'migrations');
    const file = readdirSync(dir).find((n) => n.startsWith('0346_'))!;
    const text = readFileSync(join(dir, file), 'utf8');
    expect(text).toMatch(/SET LOCAL lock_timeout/);
    expect(text).toContain('1815967907084');
  });
});

describe('T-734/T-735 the sweep hands the loyalty reader through (ctx)', () => {
  it('v1DriftSweep with a ctx compares members; without one it says no reader is connected and names V1_POS_FIRESTORE_KEY_PATH', async () => {
    const w = await world();
    const f: LoyaltyFake = { members: [mem(phoneId())], legacy: [], secrets: {} };
    await replayedMembers(w, f);
    const now = new Date('2026-12-19T18:30:00Z');
    const none = await v1DriftSweep({ orgId: w.orgId, now, trigger: 'manual', lister: { list: async () => [] } as V1Lister, ctx: {} });
    expect(none.outcomes[0]!.failures.map((x) => x.reason).join(' ')).toContain('V1_POS_FIRESTORE_KEY_PATH');
    f.members[0] = mem(f.members[0]!.path.split('/')[1]!, { pointsBalance: 999 });
    const withCtx = await v1DriftSweep({ orgId: w.orgId, now, trigger: 'manual', lister: { list: async () => [] } as V1Lister, ctx: { loyaltyReader: reader(f) } });
    expect(withCtx.outcomes[0]!.posted).toBe(1);
    expect(await orgWideOpen(w)).toHaveLength(1);
  });
});

describe('T-735 S2 audit rulings: members drift on balance + status only; org-wide error shape; org-wide rows and storeIds', () => {
  it('a name, email or last-visit change raises nothing; a points change is edited; parked -> claimed is edited', async () => {
    const w = await world();
    const [pa, pb] = [phoneId(), phoneId()];
    const f: LoyaltyFake = { members: [mem(pa)], legacy: [parked(pb)], secrets: {} };
    await replayedMembers(w, f);
    const deps = loyaltyDeps(f);
    f.members[0] = mem(pa, { name: 'Mia R.', email: 'mia@example.com', lastVisit: '2026-12-01', updatedAt: 999 });
    const noise = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect([noise.added, noise.edited, noise.deleted]).toEqual([0, 0, 0]);
    expect(await orgWideOpen(w)).toHaveLength(0);
    f.members[0] = mem(pa, { pointsBalance: 101 });
    expect((await checkV1Drift(actorOf(w), { today: TODAY }, deps)).edited).toBe(1);
    f.members[0] = mem(pa);
    f.legacy[0] = parked(pb, { status: 'claimed' });
    const claimed = await checkV1Drift(actorOf(w), { today: TODAY }, deps);
    expect([claimed.edited, claimed.cleared]).toEqual([1, 1]);
    expect(await orgWideOpen(w)).toHaveLength(1);
  });

  it('a failing org-wide read is reported with no store (scope org, storeId null), and the job names the organisation', async () => {
    const w = await world();
    const f: LoyaltyFake = { members: [mem(phoneId())], legacy: [], secrets: {} };
    await replayedMembers(w, f);
    const broken = { ...reader(f), members: async () => { throw new Error('v1 unreachable'); } };
    const r = await checkV1Drift(actorOf(w), { today: TODAY }, { lister: { list: async () => [] } as V1Lister, ctx: { loyaltyReader: broken } });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ scope: 'org', storeId: null, storeName: 'All stores', kind: 'loyalty_member' });
  });

  it('org-wide findings show on the org-admin path (no storeIds) and not under a storeIds filter', async () => {
    const w = await world();
    const pa = phoneId();
    const f: LoyaltyFake = { members: [mem(pa)], legacy: [], secrets: {} };
    await replayedMembers(w, f);
    f.members[0] = mem(pa, { pointsBalance: 7 });
    await checkV1Drift(actorOf(w), { today: TODAY }, loyaltyDeps(f));
    expect(await withOrgPrincipal(w.orgId, (tx) => loadDrift(tx, actorOf(w)))).toHaveLength(1);
    expect(await withOrgPrincipal(w.orgId, (tx) => countOpenDrift(tx, actorOf(w)))).toBe(1);
    const some = await withOrgPrincipal(w.orgId, (tx) => loadDrift(tx, actorOf(w), { storeIds: [w.storeId] }));
    expect(some).toHaveLength(0);
  });
});
