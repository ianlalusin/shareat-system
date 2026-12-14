/**
 * T-725 R0 (BUILDER) - the v1 -> v2 replay harness against real Postgres (TEST_DATABASE_URL, migration 0322). docs/tasks/725-replay-harness.md.
 * The v1 reader is injected: nothing here touches Firestore.
 *
 * Every leg names the mutant it kills:
 *  L1 capability ......... mutant: authorize('run_legacy_replay') removed from replayRun / wipeReplay / loadMatch / listReplayStores (a manager gets in)
 *  L2 the actor .......... mutant: the actor given the admin role (would change who counts as the organisation's administrator), or its store scope not topped up, or a second actor per run
 *  L2b actor identity .... mutant: the actor found by display name again (a renamed person becomes it), the stored id not reused, or a run / wipe allowed while the actor has a PIN, login, live session or is not active
 *  L3 refusals end to end  mutant: a refused record writes no link, or a half-made day survives, or a voided / no-home / unknown-field v1 day lands
 *  L4 link table shape ... mutant: the state CHECK or the (org, kind, path) unique dropped
 *  L5 wipe ............... mutant: a wipe voids a day a PERSON made, or keeps the link of what it removed, or deletes the link of a day it could not withdraw
 *  L6 isolation .......... mutant: the RLS policy on the link table dropped (another org reads the links)
 *  L7 cut-off ............ mutant: dates after the store's last day on v1 replayed
 *  L8 the landing path ... mutant: the day made as another actor, no audit row, the link not written with the day, the match reading the wrong rows, a re-run making a second day,
 *                          a changed v1 day re-landed, a person's day adopted, a wipe that leaves the date unreplayable (the `ifAbsent` trap: it treats a voided day as "already there")
 */
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal } from '@shareat/db';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { insertDerivedSalesDayRow, seedTestTenders, stubFetchers } from './_fixtures/pos-day';
import { RefusalError } from '../../src/shared/refusal';
import { ensureReplayActor, listReplayStores, livePorts, loadMatch, replayRun, wipeReplay, REPLAY_ACTOR_NAME, type V1Doc } from '../../src/replay';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${Date.now().toString(36)}${++seq}`;

async function world() {
  const code = uid('t725');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('S')}, 'Lipa') returning id`;
  const storeId = s!.id;
  const person = async (name: string, role: string | null) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    if (role) await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Alice Admin', 'admin');
  const managerId = await person('Manny Manager', 'manager');
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  // v1_erp_store_id is unique across the database (0318) and every leg hard-codes V1LIPA: free it from the previous leg's world first.
  await sql`update pos_v1_store_links set v1_erp_store_id = null where v1_erp_store_id = 'V1LIPA'`;
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
    values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', 'V1LIPA', ${adminId})`;
  return { orgId, storeId, adminId, managerId };
}
type World = Awaited<ReturnType<typeof world>>;

const doc = (date: string, data: Record<string, unknown>): V1Doc => ({ path: `stores/V1LIPA/salesDays/${date}`, data });
const lister = (docs: V1Doc[]) => ({ list: async (_p: string, from: string, to: string) => docs.filter((d) => d.path.slice(-10) >= from && d.path.slice(-10) <= to) });
const input = (w: World, over: Partial<{ operatorId: string; from: string; to: string }> = {}) => ({ orgId: w.orgId, operatorId: over.operatorId ?? w.adminId, kinds: ['sales_day'], from: over.from ?? '2026-12-01', to: over.to ?? '2026-12-31' });
const linksOf = (w: World) => sql<{ v1_path: string; state: string; reason: string | null; v2_id: string | null }[]>`select v1_path, state, reason, v2_id from v1_replay_links where org_id = ${w.orgId} order by v1_path`;

describe('T-725 L1 capability: only an admin runs, wipes or reads the replay', () => {
  it('a manager is refused every entry; an admin passes', async () => {
    const w = await world();
    const ports = livePorts({ lister: lister([]) });
    await expect(replayRun(input(w, { operatorId: w.managerId }), ports)).rejects.toThrow();
    await expect(wipeReplay(input(w, { operatorId: w.managerId }), ports)).rejects.toThrow();
    await expect(withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, { orgId: w.orgId, personId: w.managerId }, { from: '2026-12-01', to: '2026-12-31' }))).rejects.toThrow();
    await expect(withOrgPrincipal(w.orgId, (tx) => listReplayStores(tx, { orgId: w.orgId, personId: w.managerId }))).rejects.toThrow();
    const r = await replayRun(input(w), ports);
    expect(r.status).toBe('succeeded');
    const stores = await withOrgPrincipal(w.orgId, (tx) => listReplayStores(tx, { orgId: w.orgId, personId: w.adminId }));
    expect(stores.map((s) => s.name)).toEqual(['Lipa']);
  });
});

describe('T-725 L2 the replay actor', () => {
  it('is one person, a manager (never an admin), scoped to every active store, topped up on each run', async () => {
    const w = await world();
    const a = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    const b = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    expect(b.personId).toBe(a.personId);
    const people = await sql`select id from persons where org_id = ${w.orgId} and display_name = ${REPLAY_ACTOR_NAME}`;
    expect(people).toHaveLength(1);
    const roles = await sql<{ role: string }[]>`select role from person_roles where person_id = ${a.personId} and revoked_at is null`;
    expect(roles.map((r) => r.role)).toEqual(['manager']);
    const [s2] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${w.orgId}, ${uid('S')}, 'Malvar') returning id`;
    await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    const scope = await sql<{ store_id: string }[]>`select store_id from person_store_scope where person_id = ${a.personId}`;
    expect(scope.map((r) => r.store_id).sort()).toEqual([w.storeId, s2!.id].sort());
  });
});

describe('T-725 L2b the actor is the stored id, never a name', () => {
  it('a real person renamed to the actor name never becomes the actor; the stored id is reused even after the actor is renamed', async () => {
    const w = await world();
    const [decoy] = await sql<{ id: string }[]>`insert into persons (org_id, display_name, created_at) values (${w.orgId}, ${REPLAY_ACTOR_NAME}, now() - interval '1 day') returning id`;
    const a = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    expect(a.personId).not.toBe(decoy!.id);
    expect(await sql`select 1 from person_roles where person_id = ${decoy!.id}`).toHaveLength(0);
    const [stored] = await sql<{ actor_person_id: string }[]>`select actor_person_id from v1_replay_settings where org_id = ${w.orgId}`;
    expect(stored!.actor_person_id).toBe(a.personId);
    await sql`update persons set display_name = 'Renamed Actor' where id = ${a.personId}`;
    await sql`update persons set display_name = ${REPLAY_ACTOR_NAME} where id = ${w.managerId}`;
    const b = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    expect(b.personId).toBe(a.personId);
    expect(await sql`select 1 from v1_replay_settings where org_id = ${w.orgId}`).toHaveLength(1);
  });

  it('refuses a run and a wipe while the actor has a PIN, a live session, a firebase login, or is not active; allows them again once clean', async () => {
    const w = await world();
    const ports = livePorts({ lister: lister([]) });
    const actor = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    const bothRefuse = async () => {
      await expect(replayRun(input(w), ports)).rejects.toBeInstanceOf(RefusalError);
      await expect(wipeReplay(input(w), ports)).rejects.toBeInstanceOf(RefusalError);
    };
    const [pin] = await sql<{ id: string }[]>`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash) values (${actor.personId}, 'pin', ${w.storeId}, 'x', ${uid('lk')}) returning id`;
    await bothRefuse();
    await sql`update person_credentials set revoked_at = now(), revoke_reason = 'test' where id = ${pin!.id}`;
    const [fb] = await sql<{ id: string }[]>`insert into person_credentials (person_id, kind, external_id) values (${actor.personId}, 'firebase', ${uid('fb')}) returning id`;
    await bothRefuse();
    await sql`update person_credentials set revoked_at = now(), revoke_reason = 'test' where id = ${fb!.id}`;
    const [ses] = await sql<{ id: string }[]>`insert into sessions (token_hash, person_id, credential_id, credential_kind, expires_at) values (${uid('tok')}, ${actor.personId}, ${pin!.id}, 'pin', now() + interval '1 hour') returning id`;
    await bothRefuse();
    await sql`update sessions set ended_at = now(), ended_reason = 'revoked' where id = ${ses!.id}`;
    await sql`update persons set account_status = 'suspended' where id = ${actor.personId}`;
    await bothRefuse();
    await sql`update persons set account_status = 'active' where id = ${actor.personId}`;
    expect((await replayRun(input(w), ports)).status).toBe('succeeded');
    expect((await wipeReplay(input(w), ports)).status).toBe('succeeded');
  });
});

describe('T-725 L3 refusals end to end', () => {
  it('a voided, a no-home and an unknown-field day are each refused with a reason; no sales day is made; a second run keeps one link each', async () => {
    const w = await world();
    const docs = [
      doc('2026-12-01', { status: 'voided', voidReason: 'duplicate', totalSales: 100 }),
      doc('2026-12-02', { status: 'remitted', totalSales: 200, less: 50 }),
      doc('2026-12-03', { status: 'open', totalSales: 300, surprise: 'x' }),
    ];
    const ports = livePorts({ lister: lister(docs), lastDay: async () => null });
    const r1 = await replayRun(input(w), ports);
    expect(r1.counts).toMatchObject({ seen: 3, refused: 3, landed: 0, errors: 0 });
    const links = await linksOf(w);
    expect(links.map((l) => l.state)).toEqual(['refused', 'refused', 'refused']);
    expect(links[0]!.reason).toContain('voided in v1');
    expect(links[1]!.reason).toContain('no v2 home for less');
    expect(links[2]!.reason).toContain('surprise');
    const [made] = await sql<{ n: number }[]>`select count(*)::int as n from sales_days where org_id = ${w.orgId}`;
    expect(made!.n).toBe(0);
    await replayRun(input(w), ports);
    expect(await linksOf(w)).toHaveLength(3);
    const [run] = await sql<{ status: string; counts: { refused: number } }[]>`select status, counts from v1_replay_runs where org_id = ${w.orgId} order by started_at limit 1`;
    expect(run!.status).toBe('succeeded');
    expect(run!.counts.refused).toBe(3);
  });
});

describe('T-725 L4 the link table keeps its shape', () => {
  it('refuses a landed link with no v2 id, a refused link with one, and a second link for the same v1 record', async () => {
    const w = await world();
    const [run] = await sql<{ id: string }[]>`insert into v1_replay_runs (org_id, started_by, kinds, store_ids, date_from, date_to, mode) values (${w.orgId}, ${w.adminId}, ${['sales_day']}, ${[]}, '2026-12-01', '2026-12-02', 'replay') returning id`;
    const ins = (path: string, state: string, v2Id: string | null, reason: string | null) =>
      sql`insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, v2_table, v2_id, reason) values (${w.orgId}, ${run!.id}, 'sales_day', ${w.storeId}, '2026-12-01', ${path}, 'h', ${state}, ${v2Id ? 'sales_days' : null}, ${v2Id}, ${reason})`;
    await expect(ins('p1', 'landed', null, null)).rejects.toThrow();
    await expect(ins('p2', 'refused', w.adminId, 'x')).rejects.toThrow();
    await expect(ins('p3', 'refused', null, null)).rejects.toThrow();
    await ins('p4', 'refused', null, 'no home');
    await expect(ins('p4', 'refused', null, 'again')).rejects.toThrow();
  });
});

describe('T-725 L5 wipe takes back only what the replay made', () => {
  it('voids the replay actor\'s day and clears its link; leaves a person\'s day and keeps that link; forgets refused links', async () => {
    const w = await world();
    const actor = await withOrgPrincipal(w.orgId, (tx) => ensureReplayActor(tx, w.orgId, w.adminId));
    const mkDay = async (date: string, by: string) => (await insertDerivedSalesDayRow(sql, { orgId: w.orgId, storeId: w.storeId, businessDate: date, createdBy: by })).id;
    const mine = await mkDay('2026-12-01', actor.personId);
    const theirs = await mkDay('2026-12-02', w.adminId);
    const [run] = await sql<{ id: string }[]>`insert into v1_replay_runs (org_id, started_by, kinds, store_ids, date_from, date_to, mode) values (${w.orgId}, ${w.adminId}, ${['sales_day']}, ${[]}, '2026-12-01', '2026-12-03', 'replay') returning id`;
    const link = (path: string, date: string, state: string, v2: string | null, reason: string | null) =>
      sql`insert into v1_replay_links (org_id, run_id, kind, store_id, business_date, v1_path, v1_hash, state, v2_table, v2_id, reason) values (${w.orgId}, ${run!.id}, 'sales_day', ${w.storeId}, ${date}, ${path}, 'h', ${state}, ${v2 ? 'sales_days' : null}, ${v2}, ${reason})`;
    await link('stores/V1LIPA/salesDays/2026-12-01', '2026-12-01', 'landed', mine, null);
    await link('stores/V1LIPA/salesDays/2026-12-02', '2026-12-02', 'landed', theirs, null);
    await link('stores/V1LIPA/salesDays/2026-12-03', '2026-12-03', 'refused', null, 'no home');
    const r = await wipeReplay(input(w), livePorts({ lister: lister([]) }));
    expect(r.counts).toMatchObject({ wiped: 1, refused: 1, errors: 1 });
    expect(r.status).toBe('failed');
    const days = await sql<{ id: string; status: string }[]>`select id, status from sales_days where org_id = ${w.orgId}`;
    expect(days.find((d) => d.id === mine)!.status).toBe('voided');
    expect(days.find((d) => d.id === theirs)!.status).toBe('open');
    expect((await linksOf(w)).map((l) => l.v1_path)).toEqual(['stores/V1LIPA/salesDays/2026-12-02']);
    const audits = await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'replay.wiped'`;
    expect(audits).toHaveLength(1);
  });
});

describe('T-725 L6 isolation', () => {
  it('another organisation reads none of this org\'s links or runs', async () => {
    const w = await world();
    const other = await world();
    await replayRun(input(w), livePorts({ lister: lister([doc('2026-12-01', { status: 'voided', totalSales: 1 })]), lastDay: async () => null }));
    const seen = await withOrgPrincipal(other.orgId, async (tx) => ({
      links: await tx.execute(dsql`select id from v1_replay_links`),
      runs: await tx.execute(dsql`select id from v1_replay_runs`),
    }));
    const n = (r: unknown) => (Array.isArray(r) ? r.length : ((r as { rows?: unknown[] }).rows?.length ?? 0));
    expect(n(seen.links)).toBe(0);
    expect(n(seen.runs)).toBe(0);
  });
});

describe('T-725 L7 the store cut-off', () => {
  it('replays nothing after the store\'s last day on v1', async () => {
    const w = await world();
    const docs = [doc('2026-12-05', { status: 'voided', totalSales: 1 }), doc('2026-12-20', { status: 'voided', totalSales: 1 })];
    const r = await replayRun(input(w), livePorts({ lister: lister(docs), lastDay: async () => '2026-12-10' }));
    expect(r.counts.seen).toBe(1);
    expect((await linksOf(w)).map((l) => l.v1_path)).toEqual(['stores/V1LIPA/salesDays/2026-12-05']);
  });
});

/** The store gets what a real import needs: the books, open months, a wallet account and the POS tenders. */
async function richen(w: World) {
  await seedChartOfAccounts(sql, w.orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${w.orgId}, '2026-12-01', '2026-12-31', 'open')`;
  const [gcash] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian) values (${w.orgId}, ${w.storeId}, 'GCash - Lipa', 'ewallet', '1140', 'cashier') returning id`;
  await seedTestTenders(sql, { orgId: w.orgId, storeId: w.storeId, walletAccountId: gcash!.id });
}
const ctxOf = (o: Parameters<typeof stubFetchers>[0] = {}) => ({ fetchers: { ...stubFetchers(o).fetchers, v1Erp: null } });
const replayActorId = async (w: World) => (await sql<{ id: string }[]>`select id from persons where org_id = ${w.orgId} and display_name = ${REPLAY_ACTOR_NAME}`)[0]!.id;

describe('T-725 L8 the landing path, through the real importSalesDay (fake POS)', () => {
  it('lands a clean v1 day as the replay actor with its link and audit row; the match is green; a re-run adds nothing; a changed v1 day is red and not re-landed', async () => {
    const w = await world();
    await richen(w);
    const docs = [doc('2026-12-05', { status: 'open', totalSales: 1100 })];
    const ports = livePorts({ lister: lister(docs), lastDay: async () => null, ctx: ctxOf() });
    const r1 = await replayRun(input(w), ports);
    expect(r1.counts).toMatchObject({ seen: 1, landed: 1, refused: 0, errors: 0 });
    const actorId = await replayActorId(w);
    const days = await sql<{ id: string; created_by: string; status: string; total_sales: string }[]>`select id, created_by, status, total_sales from sales_days where org_id = ${w.orgId}`;
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ created_by: actorId, status: 'open', total_sales: '1100.00' });
    const links = await linksOf(w);
    expect(links).toEqual([{ v1_path: 'stores/V1LIPA/salesDays/2026-12-05', state: 'landed', reason: null, v2_id: days[0]!.id }]);
    const audits = await sql<{ entity_id: string }[]>`select entity_id from audit_log where org_id = ${w.orgId} and action = 'replay.sales_day_landed'`;
    expect(audits.map((a) => a.entity_id)).toEqual([days[0]!.id]);

    const admin = { orgId: w.orgId, personId: w.adminId };
    const match = await withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin, { from: '2026-12-01', to: '2026-12-31' }));
    expect(match).toHaveLength(1);
    expect(match[0]).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1, v1Amount: '1100.00', v2Amount: '1100.00', refused: 0 });

    const r2 = await replayRun(input(w), ports);
    expect(r2.counts).toMatchObject({ landed: 0, alreadyLanded: 1 });
    expect(await sql`select 1 from sales_days where org_id = ${w.orgId}`).toHaveLength(1);

    docs[0] = doc('2026-12-05', { status: 'open', totalSales: 1200 });
    const r3 = await replayRun(input(w), ports);
    expect(r3.counts).toMatchObject({ changedInV1: 1, landed: 0 });
    expect(await sql`select 1 from sales_days where org_id = ${w.orgId}`).toHaveLength(1);
    const red = await withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, admin, { from: '2026-12-01', to: '2026-12-31' }));
    expect(red[0]).toMatchObject({ state: 'red', changed: 1 });
  });

  it('a wipe voids the replay day and clears its link, and the same date can then be replayed again (a fresh day beside the voided one)', async () => {
    const w = await world();
    await richen(w);
    const ports = livePorts({ lister: lister([doc('2026-12-05', { status: 'open', totalSales: 1100 })]), lastDay: async () => null, ctx: ctxOf() });
    await replayRun(input(w), ports);
    const wiped = await wipeReplay(input(w), ports);
    expect(wiped.counts).toMatchObject({ wiped: 1, errors: 0 });
    expect(await linksOf(w)).toHaveLength(0);
    const r = await replayRun(input(w), ports);
    expect(r.counts).toMatchObject({ landed: 1, refused: 0, errors: 0 });
    const days = await sql<{ status: string }[]>`select status from sales_days where org_id = ${w.orgId} order by created_at`;
    expect(days.map((d) => d.status)).toEqual(['voided', 'open']);
  });

  it("never adopts a person's day: the v1 record is refused, the day is untouched and no link owns it", async () => {
    const w = await world();
    await richen(w);
    const { id } = await insertDerivedSalesDayRow(sql, { orgId: w.orgId, storeId: w.storeId, businessDate: '2026-12-06', createdBy: w.adminId });
    const r = await replayRun(input(w), livePorts({ lister: lister([doc('2026-12-06', { status: 'open', totalSales: 1100 })]), lastDay: async () => null, ctx: ctxOf() }));
    expect(r.counts).toMatchObject({ refused: 1, landed: 0 });
    const links = await linksOf(w);
    expect(links[0]).toMatchObject({ state: 'refused', v2_id: null });
    expect(links[0]!.reason).toContain('v2 already has a sales day');
    const [day] = await sql<{ status: string; created_by: string }[]>`select status, created_by from sales_days where id = ${id}`;
    expect(day).toMatchObject({ status: 'open', created_by: w.adminId });
  });

  it('POS having no sales for the date is a refusal with the domain sentence, and nothing is left behind', async () => {
    const w = await world();
    await richen(w);
    const closed = { fetchers: { sales: async () => ({ body: '{"found":false}', payload: { found: false } }), soldItems: async () => ({ body: '{"found":false}', payload: { found: false } }), v1Erp: null } };
    const r = await replayRun(input(w), livePorts({ lister: lister([doc('2026-12-07', { status: 'open', totalSales: 0.01 })]), lastDay: async () => null, ctx: closed }));
    expect(r.counts).toMatchObject({ refused: 1, landed: 0, errors: 0 });
    expect(await sql`select 1 from sales_days where org_id = ${w.orgId}`).toHaveLength(0);
  });
});
