/**
 * T-734 S5 - the loyalty replay kinds against real Postgres (TEST_DATABASE_URL). docs/tasks/734-loyalty-c8.md "S5 - Replay kinds", "S0 answers", "Ian's ruling, 16 Dec 2026".
 * The v1 reader is INJECTED: nothing here touches Firestore. Every case names the mutant it kills.
 *
 *  A1 landing ............ mutant: a kind lands through another path (no replay actor / no link), a phone stored in a link path, the balance counted twice (opening + ledger), a refusal that writes a row
 *  A2 settle + amber ..... mutant: no v1_sync row for a balance v1 moved without an entry; amber shown as green or the sync row hidden
 *  A3 mutable ............ mutant: a changed v1 member / reward / code re-landed as a second record, or flagged red instead of updated
 *  A4 match in points .... mutant: points compared as pesos (formatted with a peso sign / two decimals), or a green row with a refused record
 *  A5 org-wide ........... mutant: a store's "Last day on v1" or the date range cuts loyalty; loyalty in the default kinds
 *  A6 wipe ............... mutant: wipe out of reverse order, a person with another role touched, wipe allowed once v2 holds its own loyalty rows, a re-replay that does not equal v1 again
 *  A7 privacy ............ mutant: a phone in a link path, an audit row or an error note
 *  A8 no reader .......... mutant: the kinds run without a reader (writes nothing, says so in a sentence)
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb, withOrgPrincipal } from '@shareat/db';
import { DEFAULT_REPLAY_KINDS, livePorts, loadMatch, replayRun, wipeReplay, type LoyaltyV1Reader, type V1Doc } from '../../src/replay';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${Date.now().toString(36)}${++seq}`;
let phoneSeq = 0;
/** A unique, valid Philippine mobile number (person_identities is unique across the whole database). */
const phone = () => `0917${String((Date.now() % 1_000_000) * 7 + ++phoneSeq).padStart(7, '0').slice(-7)}`;
const plus63 = (p: string) => `+63${p.slice(1)}`;

const LOYALTY = ['loyalty_reward', 'loyalty_member', 'loyalty_ledger', 'loyalty_redemption', 'loyalty_log'];
const HOUR = 3_600_000;

async function world(opts: { lastDay?: string } = {}) {
  const code = uid('t734s5');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('S')}, 'Lipa') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Alice Admin') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
  const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
  const erpId = uid('V1LIPA');
  const posId = uid('POS1');
  await sql`
    insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by, v1_last_day)
    values (${orgId}, ${storeId}, ${posId}, 'POS store', ${ch!.id}, 'vat_inclusive', ${erpId}, ${p!.id}, ${opts.lastDay ?? null})`;
  return { orgId, storeId, adminId: p!.id, erpId, posId };
}
type World = Awaited<ReturnType<typeof world>>;

const nowMs = () => Date.now();
const d = (path: string, data: Record<string, unknown>): V1Doc => ({ path, data });
/** A Firestore Timestamp as the admin SDK hands it over once serialised: `{ _seconds, _nanoseconds }`. */
const ts = (ms: number) => ({ _seconds: Math.floor(ms / 1000), _nanoseconds: (ms % 1000) * 1_000_000 });

interface Fake {
  rewards: V1Doc[];
  members: V1Doc[];
  legacy: V1Doc[];
  ledger: Record<string, V1Doc[]>;
  /** customers/{phone}/secrets/auth, by phone id. */
  secrets: Record<string, V1Doc>;
  redemptions: V1Doc[];
  logs: V1Doc[];
}
const emptyFake = (): Fake => ({ rewards: [], members: [], legacy: [], ledger: {}, secrets: {}, redemptions: [], logs: [] });
const readerOf = (f: Fake): LoyaltyV1Reader => ({
  rewards: async () => f.rewards,
  members: async () => f.members,
  legacyMembers: async () => f.legacy,
  ledgerOf: async (p) => f.ledger[p] ?? [],
  secretOf: async (p) => f.secrets[p] ?? null,
  redemptions: async () => f.redemptions,
  logs: async () => f.logs,
});
const ports = (f: Fake) => livePorts({ lister: { list: async () => [] }, ctx: { loyaltyReader: readerOf(f) } });
const input = (w: World, kinds: string[] = LOYALTY) => ({ orgId: w.orgId, operatorId: w.adminId, kinds, from: '2026-12-01', to: '2026-12-31' });

const member = (id: string, data: Record<string, unknown> = {}): V1Doc => d(`customers/${id}`, { name: 'Mia Member', pointsBalance: 0, ...data });
const entry = (member: string, id: string, data: Record<string, unknown>): V1Doc => d(`customers/${member}/pointsLedger/${id}`, data);

const balanceOf = async (orgId: string, p: string): Promise<number> =>
  Number(
    (
      await sql<{ b: string }[]>`select coalesce(sum(g.points), 0) b from loyalty_ledger g join loyalty_members m on m.id = g.member_id join person_identities pi on pi.person_id = m.person_id
        where g.org_id = ${orgId} and pi.kind = 'phone' and pi.value = ${plus63(p)}`
    )[0]!.b,
  );
const matchOf = (w: World, kinds = LOYALTY) =>
  withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, { orgId: w.orgId, personId: w.adminId }, { from: '2026-12-01', to: '2026-12-31', kinds }));

/** A tidy v1: one reward, two members (one with a bcrypt hash), ledger entries, two codes. Everything lands. */
function tidy(w: World, pa: string, pb: string): Fake {
  const f = emptyFake();
  f.rewards = [
    d('loyaltyRewards/rw1', { name: '50 pesos off', pointsCost: 60, type: 'fixed', value: 50, isActive: true, applicableStoreIds: [w.erpId] }),
    d('loyaltyRewards/rw2', { name: '10% off', pointsCost: 40, type: 'percent', value: 10, isActive: true }),
  ];
  f.members = [
    member(pa, { name: 'Mia', email: 'mia@example.com', pointsBalance: 100, bday: '1990-05-06' }),
    member(pb, { name: 'Ben', pointsBalance: 5 }),
  ];
  f.secrets[pa] = d(`customers/${pa}/secrets/auth`, { passwordHash: '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234' });
  f.ledger[pa] = [
    entry(pa, 'e1', { type: 'earn', points: 30, receiptId: `RC-A-${w.erpId}`, storeId: w.erpId, createdAt: ts(Date.UTC(2026, 10, 20)) }),
    entry(pa, 'e2', { type: 'earn', points: 20, receiptId: `RC-B-${w.erpId}`, createdAt: ts(Date.UTC(2026, 10, 21)) }),
    entry(pa, 'e3', { type: 'redeem', points: 60, createdAt: ts(Date.UTC(2026, 10, 22)) }),
  ];
  f.ledger[pb] = [entry(pb, 'f1', { type: 'earn', points: 3, createdAt: ts(Date.UTC(2026, 10, 23)) })];
  f.redemptions = [
    d('loyaltyRedemptions/c1', { code: 'ABCDEF', phone: pa, rewardId: 'rw1', pointsCost: 60, status: 'active', createdAtClientMs: nowMs(), expiresAtMs: nowMs() + HOUR, appliedStoreId: w.erpId, appliedSessionId: 'SESS-1' }),
    d('loyaltyRedemptions/c2', {
      code: 'GHJKMN', phone: pa, rewardId: 'rw2', pointsCost: 40, status: 'applied', createdAtClientMs: nowMs() - 2 * HOUR, expiresAtMs: nowMs() - HOUR, appliedAtMs: nowMs() - HOUR,
      appliedStoreId: w.posId, appliedSessionId: 'SESS-2', appliedReceiptId: 'RC-PAID',
    }),
  ];
  f.logs = [d('loyaltyLogs/l1', { type: 'login', createdAt: ts(nowMs() - 24 * HOUR), phone: pa })];
  return f;
}

describe('T-734 S5 A1 landing: every kind through the replay actor, one link each, nothing counted twice', () => {
  it('lands rewards, members, ledger, codes and logs; the balance equals v1 with NO v1_sync; the opening is only what the entries do not explain', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    const r = await replayRun(input(w), ports(f));
    expect(r.counts.errorNotes).toEqual([]);
    expect(r.status).toBe('succeeded');
    expect(r.counts.refused).toBe(0);
    expect(r.counts.landed).toBe(2 + 2 + 4 + 2 + 1);
    // Mia: v1 balance 100; the entries explain 30+20-60 = -10, so the opening is 110 and the sum is exactly 100. Ben: 5 - 3 = 2.
    expect(await balanceOf(w.orgId, pa)).toBe(100);
    expect(await balanceOf(w.orgId, pb)).toBe(5);
    const opening = await sql<{ points: number }[]>`select points from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_opening' order by points desc`;
    expect(opening.map((o) => o.points)).toEqual([110, 2]);
    expect(await sql`select 1 from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_sync'`).toHaveLength(0);
    // The ledger rows are the replay's: its actor, v1's own time, a store mapped through the link, a negative redeem.
    const actor = (await sql<{ actor_person_id: string }[]>`select s.actor_person_id from v1_replay_settings s join loyalty_ledger g on g.actor_person_id = s.actor_person_id where s.org_id = ${w.orgId} limit 1`)[0];
    expect(actor).toBeDefined();
    const e1 = (await sql<{ points: number; created_at: Date; store_id: string | null; replay_link_id: string | null }[]>`select points, created_at, store_id, replay_link_id from loyalty_ledger where org_id = ${w.orgId} and kind = 'earn' and points = 30`)[0]!;
    expect(e1.created_at.toISOString()).toBe(new Date(Date.UTC(2026, 10, 20)).toISOString());
    expect(e1.store_id).toBe(w.storeId);
    expect(e1.replay_link_id).not.toBeNull();
    expect(Number((await sql<{ p: number }[]>`select points p from loyalty_ledger where org_id = ${w.orgId} and kind = 'redeem'`)[0]!.p)).toBe(-60);
    // The link id stamped on the rows IS the link row's id.
    const stamped = await sql`select 1 from loyalty_ledger g join v1_replay_links l on l.id = g.replay_link_id where g.org_id = ${w.orgId} and g.kind = 'earn' and g.points = 30 and l.kind = 'loyalty_ledger'`;
    expect(stamped).toHaveLength(1);
    // The v1 bcrypt hash is carried (never a v2 password), and the member has no consent yet.
    const login = await sql<{ v1: string | null; pw: string | null }[]>`select l.v1_bcrypt_hash v1, l.password_hash pw from loyalty_member_logins l where l.org_id = ${w.orgId}`;
    expect(login).toHaveLength(1);
    expect(login[0]!.v1).toMatch(/^\$2b\$/);
    expect(login[0]!.pw).toBeNull();
    const m = await sql<{ source: string; consented_at: Date | null; email: string | null; birthday: string }[]>`select source, consented_at, email, birthday::text from loyalty_members where org_id = ${w.orgId} and display_name = 'Mia'`;
    expect(m[0]).toMatchObject({ source: 'v1_replay', consented_at: null, email: 'mia@example.com', birthday: '1990-05-06' });
    // A reward: allow-list through the store link; a percent reward with no list = every store.
    const rw = await sql<{ name: string; n: number }[]>`select r.name, (select count(*) from loyalty_reward_stores s where s.reward_id = r.id)::int n from loyalty_rewards r where r.org_id = ${w.orgId} order by r.name`;
    expect(rw).toEqual([{ name: '10% off', n: 0 }, { name: '50 pesos off', n: 1 }]);
    // Codes: the active one is held; the applied one with a v1 receipt is applied AND spent; the store comes through the POS id.
    const codes = await sql<{ status: string; spent: boolean; store_id: string; discount_centavos: number | null }[]>`select status, (spent_at is not null) spent, store_id, discount_centavos from loyalty_redemptions where org_id = ${w.orgId} order by code`;
    expect(codes).toEqual([
      { status: 'held', spent: false, store_id: w.storeId, discount_centavos: null },
      { status: 'applied', spent: true, store_id: w.storeId, discount_centavos: 0 },
    ]);
    // One link per record, none with a store or a date.
    const links = await sql<{ kind: string; store_id: string | null; business_date: string | null }[]>`select kind, store_id, business_date::text from v1_replay_links where org_id = ${w.orgId}`;
    expect(links).toHaveLength(11);
    expect(links.every((l) => l.store_id === null && l.business_date === null)).toBe(true);
  });

  it('refuses with a plain reason and writes nothing for the record: bad type, unlinked store, bad phone, unknown ledger type, code for a missing reward', async () => {
    const w = await world();
    const [pa] = [phone()];
    const f = emptyFake();
    f.rewards = [
      d('loyaltyRewards/bad', { name: 'Weird', pointsCost: 10, type: 'bogof', value: 1 }),
      d('loyaltyRewards/nostore', { name: 'Elsewhere', pointsCost: 10, type: 'fixed', value: 5, applicableStoreIds: ['NOPE'] }),
      d('loyaltyRewards/ok', { name: 'Fine', pointsCost: 10, type: 'fixed', value: 5 }),
    ];
    f.members = [member(pa, { pointsBalance: 4 }), member('abc')];
    f.ledger[pa] = [entry(pa, 'x', { type: 'mystery', points: 4 })];
    f.redemptions = [d('loyaltyRedemptions/z', { code: 'ABCDEF', phone: pa, rewardId: 'gone', pointsCost: 10, status: 'cancelled', createdAtClientMs: nowMs(), expiresAtMs: nowMs() + HOUR, appliedStoreId: w.erpId })];
    const r = await replayRun(input(w), ports(f));
    expect(r.counts.refused).toBe(5);
    expect(r.counts.landed).toBe(2); // the one good reward and the one good member
    const refused = await sql<{ kind: string; reason: string; v2_id: string | null }[]>`select kind, reason, v2_id from v1_replay_links where org_id = ${w.orgId} and state = 'refused' order by kind, reason`;
    const text = refused.map((x) => x.reason).join(' | ');
    expect(text).toContain('bogof');
    expect(text).toContain('store not linked');
    expect(text).toContain('Philippine mobile number');
    expect(text).toContain('mystery');
    expect(text).toContain('replay the loyalty rewards first');
    expect(refused.every((x) => x.v2_id === null)).toBe(true);
    expect(await sql`select 1 from loyalty_rewards where org_id = ${w.orgId}`).toHaveLength(1);
    expect(await sql`select 1 from loyalty_redemptions where org_id = ${w.orgId}`).toHaveLength(0);
    // The ledger has only the member's opening (the unknown entry is not "explained", so all 4 points are opening).
    expect(await balanceOf(w.orgId, pa)).toBe(4);
  });
});

describe('T-734 S5 A2 settle: what the v1 ledger cannot explain becomes one v1_sync row, amber', () => {
  it('a balance v1 moved without an entry adds ONE v1_sync of exactly the difference; a second run adds nothing; the match is amber, not green and not red', async () => {
    const w = await world();
    const pa = phone();
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 50 })];
    f.ledger[pa] = [entry(pa, 'e1', { type: 'earn', points: 10, createdAt: ts(nowMs()) })];
    await replayRun(input(w, ['loyalty_member', 'loyalty_ledger']), ports(f));
    expect(await balanceOf(w.orgId, pa)).toBe(50);
    f.members = [member(pa, { pointsBalance: 58 })]; // +8 with no ledger entry
    const r = await replayRun(input(w, ['loyalty_member', 'loyalty_ledger']), ports(f));
    expect(r.status).toBe('succeeded');
    const sync = await sql<{ points: number; reason: string }[]>`select points, reason from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_sync'`;
    expect(sync).toEqual([{ points: 8, reason: 'v1 ledger does not explain +8 points' }]);
    expect(await balanceOf(w.orgId, pa)).toBe(58);
    await replayRun(input(w, ['loyalty_member', 'loyalty_ledger']), ports(f));
    expect(await sql`select 1 from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_sync'`).toHaveLength(1);
    const rows = await matchOf(w, ['loyalty_member']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'loyalty_member', storeId: null, unit: 'points', v1Amount: '58', v2Amount: '58', v1Count: 1, v2Count: 1, synced: 1, state: 'amber', difference: '0' });
  });
});

describe('T-734 S5 A3 mutable: a changed v1 document is an UPDATE, never a second record and never red', () => {
  it('a member profile, a reward and a code change in place; the link stays landed; counts do not grow', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    await replayRun(input(w), ports(f));
    f.members[0] = member(pa, { name: 'Mia Renamed', pointsBalance: 100, email: 'new@example.com' });
    f.rewards[0] = d('loyaltyRewards/rw1', { name: '50 pesos off', pointsCost: 70, type: 'fixed', value: 50, isActive: true, applicableStoreIds: [w.erpId] });
    f.redemptions[0] = d('loyaltyRedemptions/c1', {
      code: 'ABCDEF', phone: pa, rewardId: 'rw1', pointsCost: 60, status: 'cancelled', createdAtClientMs: nowMs(), expiresAtMs: nowMs() + HOUR, appliedStoreId: w.erpId, appliedSessionId: 'SESS-1',
    });
    const r = await replayRun(input(w), ports(f));
    expect(r.status).toBe('succeeded');
    expect(r.counts.changedInV1).toBe(0);
    expect(r.counts.refused).toBe(0);
    expect(r.counts.landed).toBe(3); // the three updated records
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId}`).toHaveLength(2);
    expect(await sql`select 1 from loyalty_rewards where org_id = ${w.orgId}`).toHaveLength(2);
    expect(await sql`select 1 from loyalty_redemptions where org_id = ${w.orgId}`).toHaveLength(2);
    expect((await sql<{ display_name: string; email: string }[]>`select display_name, email from loyalty_members where org_id = ${w.orgId} and email = 'new@example.com'`)[0]!.display_name).toBe('Mia Renamed');
    expect((await sql<{ points_cost: number }[]>`select points_cost from loyalty_rewards where org_id = ${w.orgId} and name = '50 pesos off'`)[0]!.points_cost).toBe(70);
    expect((await sql<{ status: string }[]>`select status from loyalty_redemptions where org_id = ${w.orgId} and code = 'ABCDEF'`)[0]!.status).toBe('cancelled');
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId} and reason is not null`).toHaveLength(0);
    // The held code is gone from the match's held points: 0 held now except the applied-and-paid one (not held).
    const rows = await matchOf(w, ['loyalty_redemption']);
    expect(rows[0]).toMatchObject({ v1Amount: '0', v2Amount: '0', state: 'green' });
  });

  it('a change v2 cannot apply (the v1 member now has a bad balance) is RED with the old v2 record kept', async () => {
    const w = await world();
    const pa = phone();
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 5 })];
    await replayRun(input(w, ['loyalty_member']), ports(f));
    f.members = [member(pa, { pointsBalance: -3 })];
    const r = await replayRun(input(w, ['loyalty_member']), ports(f));
    expect(r.counts.changedInV1).toBe(1);
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId} and reason = 'changed in v1'`).toHaveLength(1);
    expect(await balanceOf(w.orgId, pa)).toBe(5);
    expect((await matchOf(w, ['loyalty_member']))[0]!.state).toBe('red');
  });
});

describe('T-734 S5 A4 the match speaks points and compares whole numbers', () => {
  it('green only when equal AND nothing refused; a refused record makes it red with a plain reason', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    await replayRun(input(w), ports(f));
    const rows = await matchOf(w);
    const byKind = Object.fromEntries(rows.map((r) => [r.kind, r]));
    expect(rows.every((r) => r.unit === 'points' && r.storeId === null)).toBe(true);
    expect(byKind['loyalty_reward']).toMatchObject({ v1Count: 2, v2Count: 2, v1Amount: '100', v2Amount: '100', state: 'green' });
    expect(byKind['loyalty_member']).toMatchObject({ v1Count: 2, v2Count: 2, v1Amount: '105', v2Amount: '105', state: 'green' });
    expect(byKind['loyalty_ledger']).toMatchObject({ v1Count: 4, v2Count: 4, v1Amount: '-7', v2Amount: '-7', state: 'green' });
    expect(byKind['loyalty_redemption']).toMatchObject({ v1Count: 2, v2Count: 2, v1Amount: '60', v2Amount: '60', state: 'green' });
    expect(byKind['loyalty_log']).toMatchObject({ v1Count: 1, v2Count: 1, state: 'green' });
    // A refused record: that kind goes red.
    f.rewards.push(d('loyaltyRewards/bad', { name: '', pointsCost: 10, type: 'fixed', value: 1 }));
    await replayRun(input(w), ports(f));
    const after = Object.fromEntries((await matchOf(w)).map((r) => [r.kind, r]));
    expect(after['loyalty_reward']).toMatchObject({ v1Count: 3, v2Count: 2, refused: 1, state: 'red' });
    expect(after['loyalty_member']!.state).toBe('green');
  });

  it('a v2 point off is red, to the point (not rounded like pesos)', async () => {
    const w = await world();
    const pa = phone();
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 12 })];
    await replayRun(input(w, ['loyalty_member']), ports(f));
    await sql`insert into loyalty_ledger (org_id, member_id, kind, points, reason, actor_person_id, replay_link_id)
      select m.org_id, m.id, 'v1_sync', 1, 'tamper', null, gen_random_uuid() from loyalty_members m where m.org_id = ${w.orgId}`;
    const [row] = await matchOf(w, ['loyalty_member']);
    expect(row).toMatchObject({ v1Amount: '12', v2Amount: '13', difference: '1' });
    expect(row!.state).toBe('red'); // 1 point out, and the sync row is amber-worthy but the figures differ
  });
});

describe('T-734 S5 A5 loyalty is org-wide: no store cut, no date cut, not in the defaults', () => {
  it("a store's Last day on v1 in the past and a date range far away do not stop loyalty; the default kinds are sales_day only", async () => {
    const w = await world({ lastDay: '2020-01-01' });
    const pa = phone();
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 9 })];
    const r = await replayRun({ ...input(w, ['loyalty_member']), from: '2020-02-01', to: '2020-02-02' }, ports(f));
    expect(r.counts.landed).toBe(1);
    expect(await balanceOf(w.orgId, pa)).toBe(9);
    expect([...DEFAULT_REPLAY_KINDS]).toEqual(['sales_day']);
    const rows = await withOrgPrincipal(w.orgId, (tx) => loadMatch(tx, { orgId: w.orgId, personId: w.adminId }, { from: '2026-12-01', to: '2026-12-31' }));
    expect(rows.filter((x) => x.kind.startsWith('loyalty'))).toEqual([]);
  });
});

describe('T-734 S5 A6 wipe: reverse order, soft, refused once v2 has loyalty records of its own, and a re-replay equals v1 again', () => {
  it('wipes members, anonymises them, compensates the ledger, withdraws rewards; re-replay lands fresh and the balance equals v1', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    await replayRun(input(w), ports(f));
    const w1 = await wipeReplay(input(w), ports(f));
    expect(w1.counts.errorNotes).toEqual([]);
    expect(w1.status).toBe('succeeded');
    expect(w1.counts.wiped).toBe(11);
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId} and status = 'active'`).toHaveLength(0);
    expect(await sql`select 1 from person_identities pi join persons p on p.id = pi.person_id where p.org_id = ${w.orgId} and pi.kind = 'phone'`).toHaveLength(0);
    expect(await sql`select 1 from loyalty_rewards where org_id = ${w.orgId} and active`).toHaveLength(0);
    expect(await sql`select 1 from loyalty_redemptions where org_id = ${w.orgId} and status in ('held')`).toHaveLength(0);
    // The ledger was compensated while the members were still live (order 3 before 2): every replay row has an opposite row.
    const comp = await sql<{ n: number }[]>`select count(*)::int n from loyalty_ledger where org_id = ${w.orgId} and kind = 'adjust' and reason = 'Withdrawn by the v1 replay wipe'`;
    expect(comp[0]!.n).toBe(4);
    // Re-replay: new members, a withdrawn reward reused, balance equals v1 again.
    const rewardsBefore = (await sql`select 1 from loyalty_rewards where org_id = ${w.orgId}`).length;
    const again = await replayRun(input(w), ports(f));
    expect(again.status).toBe('succeeded');
    expect(again.counts.refused).toBe(0);
    expect(await balanceOf(w.orgId, pa)).toBe(100);
    expect(await balanceOf(w.orgId, pb)).toBe(5);
    expect((await sql`select 1 from loyalty_rewards where org_id = ${w.orgId}`).length).toBe(rewardsBefore);
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId} and status = 'active'`).toHaveLength(2);
  });

  it('is REFUSED once v2 holds a loyalty row of its own (nothing is touched), and never anonymises a person who also holds a role', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    await replayRun(input(w), ports(f));
    // A person with another role: Mia's person becomes a manager.
    const mia = (await sql<{ person_id: string }[]>`select person_id from loyalty_members where org_id = ${w.orgId} and display_name = 'Mia'`)[0]!;
    const ben = (await sql<{ id: string }[]>`select id from loyalty_members where org_id = ${w.orgId} and display_name = 'Ben'`)[0]!;
    await sql`insert into person_roles (person_id, org_id, role) values (${mia.person_id}, ${w.orgId}, 'manager')`;
    const partial = await wipeReplay(input(w, ['loyalty_member']), ports(f));
    expect(partial.status).toBe('failed');
    expect(partial.counts.errorNotes.join(' ')).toContain('also holds a role');
    expect((await sql<{ status: string }[]>`select status from loyalty_members where person_id = ${mia.person_id}`)[0]!.status).toBe('active');
    expect((await sql<{ status: string }[]>`select status from loyalty_members where id = ${ben.id}`)[0]!.status).toBe('deleted');
    // Now v2 writes a row of its own: a manual adjustment (no replay link).
    await sql`insert into loyalty_ledger (org_id, member_id, kind, points, reason, actor_person_id) select org_id, id, 'adjust', 5, 'gift by hand', null from loyalty_members where person_id = ${mia.person_id}`;
    const before = await sql`select (select count(*) from loyalty_ledger where org_id = ${w.orgId}) l, (select count(*) from v1_replay_links where org_id = ${w.orgId}) k`;
    const blocked = await wipeReplay(input(w), ports(f));
    expect(blocked.status).toBe('failed');
    expect(blocked.counts.wiped).toBe(0);
    expect(blocked.counts.errorNotes.join(' ')).toContain('real earnings');
    const after = await sql`select (select count(*) from loyalty_ledger where org_id = ${w.orgId}) l, (select count(*) from v1_replay_links where org_id = ${w.orgId}) k`;
    expect(after).toEqual(before);
  });
});

describe('T-734 S5 A7 privacy: no phone in a link, an audit row or a note', () => {
  it('links store a keyed hash; audit and run notes carry no phone; login-failure logs older than 90 days are not archived', async () => {
    const w = await world();
    const [pa, pb] = [phone(), phone()];
    const f = tidy(w, pa, pb);
    f.logs = [
      d('loyaltyLogs/l1', { type: 'login', createdAt: ts(nowMs() - 24 * HOUR), phone: pa }),
      d('loyaltyLogs/l2', { type: 'login_failed', createdAt: ts(nowMs() - 100 * 24 * HOUR), phone: pa }),
      d('loyaltyLogs/l3', { type: 'login_failed', createdAt: ts(nowMs() - 10 * 24 * HOUR), phone: pb }),
    ];
    const r = await replayRun(input(w), ports(f));
    const links = await sql<{ v1_path: string }[]>`select v1_path from v1_replay_links where org_id = ${w.orgId}`;
    const everything = JSON.stringify(links) + JSON.stringify(r.counts) + JSON.stringify(await sql`select after from audit_log where org_id = ${w.orgId} and action = 'replay.loyalty_log_archived'`);
    for (const p of [pa, pb, plus63(pa), plus63(pb), pa.slice(1), pb.slice(1)]) expect(everything).not.toContain(p);
    expect(links.filter((l) => l.v1_path.startsWith('customers/h:'))).toHaveLength(2 + 4);
    expect(await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'replay.loyalty_log_archived'`).toHaveLength(2); // l1 and l3; l2 is past 90 days
    // Landing the logs again (even after a wipe) writes no second audit row.
    await wipeReplay(input(w, ['loyalty_log']), ports(f));
    await replayRun(input(w, ['loyalty_log']), ports(f));
    expect(await sql`select 1 from audit_log where org_id = ${w.orgId} and action = 'replay.loyalty_log_archived'`).toHaveLength(2);
  });
});

describe('T-734 S5 A8 the v1 reader is injected: none connected means nothing is written', () => {
  it('fails with one plain sentence and writes no link', async () => {
    const w = await world();
    const r = await replayRun(input(w), livePorts({ lister: { list: async () => [] } }));
    expect(r.status).toBe('failed');
    expect(r.counts.errorNotes.join(' ')).toContain('v1 loyalty reader is not connected');
    expect(await sql`select 1 from v1_replay_links where org_id = ${w.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId}`).toHaveLength(0);
  });
});

describe('T-734 S5b where the v1 password hash is read from', () => {
  const H_SECRET = '$2b$10$' + 'a'.repeat(53);
  const H_LEGACY = '$2b$10$' + 'b'.repeat(53);

  it('customers/{phone}/secrets/auth wins; the legacy field on the customer doc is the fallback; a member with neither has no login row [kills: reading only one place]', async () => {
    const w = await world();
    const [pa, pb, pc] = [phone(), phone(), phone()];
    const f = emptyFake();
    f.members = [member(pa, { passwordHash: H_LEGACY }), member(pb, { passwordHash: H_LEGACY }), member(pc)];
    f.secrets[pa] = d(`customers/${pa}/secrets/auth`, { passwordHash: H_SECRET });
    const r = await replayRun(input(w, ['loyalty_member']), ports(f));
    expect(r.counts.errorNotes).toEqual([]);
    const rows = await sql<{ v1: string; phone: string }[]>`select l.v1_bcrypt_hash v1, pi.value phone from loyalty_member_logins l join loyalty_members m on m.id = l.member_id join person_identities pi on pi.person_id = m.person_id where l.org_id = ${w.orgId} order by pi.value`;
    const by = Object.fromEntries(rows.map((x) => [x.phone, x.v1]));
    expect(by[plus63(pa)]).toBe(H_SECRET);
    expect(by[plus63(pb)]).toBe(H_LEGACY);
    expect(by[plus63(pc)]).toBeUndefined();
  });
});

describe('T-734 S5c a parked legacy record lands with balance = newPoints (v1 legacy claim transfers newPoints only)', () => {
  it('lands source v1_legacy_unclaimed, no login, opening = newPoints (not legacyPoints, not pointsBalance), and the match is green [kills: refusing parked records; reading legacyPoints]', async () => {
    const w = await world();
    const pa = phone();
    const f = emptyFake();
    f.legacy = [d('legacyLoyaltyCustomers/L1', { id: 'L1', name: 'Old Mia', legacyIds: ['L-9', pa], legacyPoints: 90, newPoints: 45, pointsBalance: 7, status: 'parked', source: 'legacy' })];
    const r = await replayRun(input(w, ['loyalty_member']), ports(f));
    expect(r.counts.errorNotes).toEqual([]);
    expect(r.counts.refused).toBe(0);
    expect(r.counts.landed).toBe(1);
    expect(await balanceOf(w.orgId, pa)).toBe(45);
    const m = await sql<{ source: string }[]>`select source from loyalty_members where org_id = ${w.orgId}`;
    expect(m).toEqual([{ source: 'v1_legacy_unclaimed' }]);
    expect(await sql`select 1 from loyalty_member_logins where org_id = ${w.orgId}`).toHaveLength(0);
    const rows = await matchOf(w, ["loyalty_member"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'green', v1Amount: '45', v2Amount: '45', v1Count: 1, v2Count: 1 });
  });
});

describe('T-734 S5d audit C1: a parked record that was CLAIMED in v1 does not land again', () => {
  it('a claimed record is skipped (grey, with its reason) and a parked one lands; the claimer keeps the points they got, so nothing is counted twice [kills: a claimed record replaying newPoints as a second parked member]', async () => {
    const w = await world();
    const [pa, pb, pc] = [phone(), phone(), phone()];
    const f = emptyFake();
    f.legacy = [
      d('legacyLoyaltyCustomers/L1', { id: 'L1', name: 'Parked Pat', legacyIds: [pa], newPoints: 45, status: 'parked' }),
      d('legacyLoyaltyCustomers/L2', { id: 'L2', name: 'Claimed Cat', legacyIds: [pc], newPoints: 30, status: 'claimed', claimedPhone: pb }),
    ];
    f.members = [member(pb, { name: 'Claimer', pointsBalance: 30 })]; // v1's claim moved L2's 30 points to this customer
    const r = await replayRun(input(w, ['loyalty_member']), ports(f));
    expect(r.counts.errorNotes).toEqual([]);
    expect(r.counts.landed).toBe(2);
    expect(r.counts.refused).toBe(1);
    expect(await balanceOf(w.orgId, pa)).toBe(45);
    expect(await balanceOf(w.orgId, pb)).toBe(30);
    expect(await balanceOf(w.orgId, pc)).toBe(0);
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId}`).toHaveLength(2);
    const skipped = await sql<{ reason: string }[]>`select reason from v1_replay_links where org_id = ${w.orgId} and state = 'refused'`;
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toMatch(/^claimed in v1/);
    const rows = await matchOf(w, ['loyalty_member']);
    expect(rows[0]).toMatchObject({ state: 'green', v1Amount: '75', v2Amount: '75', v1Count: 2, v2Count: 2 });
  });

  it('a record that is parked when first read and claimed later is not applied: the link is flagged "changed in v1" (red) and the landed member is left as it was [kills: a silent re-land or a silent zero]', async () => {
    const w = await world();
    const pa = phone();
    const f = emptyFake();
    f.legacy = [d('legacyLoyaltyCustomers/L1', { id: 'L1', name: 'Parked Pat', legacyIds: [pa], newPoints: 45, status: 'parked' })];
    await replayRun(input(w, ['loyalty_member']), ports(f));
    f.legacy = [d('legacyLoyaltyCustomers/L1', { id: 'L1', name: 'Parked Pat', legacyIds: [pa], newPoints: 45, status: 'claimed', claimedPhone: pa })];
    const r = await replayRun(input(w, ['loyalty_member']), ports(f));
    expect(r.counts.changedInV1).toBe(1);
    expect(await balanceOf(w.orgId, pa)).toBe(45);
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId}`).toHaveLength(1);
  });
});

describe('T-734 S5d audit C2: v2\'s own points are never offset by the settle step', () => {
  it('replayed at 100, +50 earned in v2, a re-run with v1 still 100 adds nothing (150); v1 moves to 120 and ONE +20 v1_sync is added (170) [kills: settle against the whole balance]', async () => {
    const w = await world();
    const pa = phone();
    const kinds = ['loyalty_member', 'loyalty_ledger'];
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 100 })];
    await replayRun(input(w, kinds), ports(f));
    expect(await balanceOf(w.orgId, pa)).toBe(100);
    const [m] = await sql<{ id: string }[]>`select id from loyalty_members where org_id = ${w.orgId}`;
    await sql`insert into loyalty_ledger (org_id, member_id, kind, points, reason) values (${w.orgId}, ${m!.id}, 'adjust', 50, 'earned in v2')`;
    expect(await balanceOf(w.orgId, pa)).toBe(150);
    const again = await replayRun(input(w, kinds), ports(f));
    expect(again.counts.errorNotes).toEqual([]);
    expect(await sql`select 1 from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_sync'`).toHaveLength(0);
    expect(await balanceOf(w.orgId, pa)).toBe(150);
    f.members = [member(pa, { pointsBalance: 120 })];
    await replayRun(input(w, kinds), ports(f));
    const sync = await sql<{ points: number }[]>`select points from loyalty_ledger where org_id = ${w.orgId} and kind = 'v1_sync'`;
    expect(sync).toEqual([{ points: 20 }]);
    expect(await balanceOf(w.orgId, pa)).toBe(170);
    // The match compares v1 with what the replay wrote (120), not with v2's own earnings.
    const rows = await matchOf(w, ['loyalty_member']);
    expect(rows[0]).toMatchObject({ v1Amount: '120', v2Amount: '120' });
  });
});

describe('T-734 S5d audit C3: a v1 ledger entry lands only on the member the replay landed from that customer', () => {
  it('a native v2 member on the same phone is left alone: the member is refused, and so is every ledger entry [kills: landing v1 points on a member v2 made itself]', async () => {
    const w = await world();
    const pa = phone();
    const [per] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Native Nell') returning id`;
    await sql`insert into person_identities (person_id, kind, value) values (${per!.id}, 'phone', ${plus63(pa)})`;
    const [nm] = await sql<{ id: string }[]>`insert into loyalty_members (org_id, person_id, display_name, source) values (${w.orgId}, ${per!.id}, 'Native Nell', 'app') returning id`;
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: 10 })];
    f.ledger[pa] = [entry(pa, 'e1', { type: 'earn', points: 10, createdAt: ts(nowMs()) })];
    const r = await replayRun(input(w, ['loyalty_member', 'loyalty_ledger']), ports(f));
    expect(r.counts.refused).toBe(2);
    expect(r.counts.landed).toBe(0);
    expect(await sql`select 1 from loyalty_ledger where member_id = ${nm!.id}`).toHaveLength(0);
    const reasons = await sql<{ kind: string; reason: string }[]>`select kind, reason from v1_replay_links where org_id = ${w.orgId} and state = 'refused' order by kind`;
    expect(reasons.find((x) => x.kind === 'loyalty_ledger')!.reason).toContain('not landed from this v1 customer');
  });
});

describe('T-734 S5d audit C4: a number that is not a whole int4 is refused with a reason, once, and the run does not fail', () => {
  it('"1e3", "0x10", 3e9, a string balance and a 3e9 ledger entry are refused (deterministic, never an error that repeats) [kills: Number("1e3"), an int4 overflow reaching Postgres]', async () => {
    const w = await world();
    const [pa, pb, pc, pd] = [phone(), phone(), phone(), phone()];
    const f = emptyFake();
    f.members = [member(pa, { pointsBalance: '1e3' }), member(pb, { pointsBalance: '0x10' }), member(pc, { pointsBalance: 3e9 }), member(pd, { pointsBalance: 5 })];
    f.ledger[pd] = [entry(pd, 'x', { type: 'earn', points: 3e9 }), entry(pd, 'y', { type: 'earn', points: '5' })];
    for (let i = 0; i < 2; i++) {
      const r = await replayRun(input(w, ['loyalty_member', 'loyalty_ledger']), ports(f));
      expect(r.status).toBe('succeeded');
      expect(r.counts.errorNotes).toEqual([]);
      expect(r.counts.errors).toBe(0);
      expect(r.counts.landed).toBe(i === 0 ? 1 : 0);
      expect(r.counts.refused).toBe(5);
    }
    expect(await sql`select 1 from loyalty_members where org_id = ${w.orgId}`).toHaveLength(1);
    expect(await balanceOf(w.orgId, pd)).toBe(5);
  });
});
