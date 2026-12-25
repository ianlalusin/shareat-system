import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-734 S1 - loyalty on real PostgreSQL: the ledger, held codes, the card on a bill, earn and refund, sign-in lockout, and the three capabilities.
 * docs/tasks/734-loyalty-c8.md "Tests". Raw SQL is the oracle for what was written. Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { AuthorizationError, grantCapabilityAsActor } from '@shareat/auth';
import { RefusalError, withDinerMemberPrincipal, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import {
  adjustPoints, applyRedemptionCode, cancelRedemptionCode, changeMemberPassword, loadMemberCard, loyaltyKeyHash, normalizePhone, createRedemptionCode, deleteLoyaltyMember, finalizeLoyaltyForSale, linkCardByCashier, linkCardByDiner, loadLoyaltyAdmin,
  loadLoyaltyMember, lookupMembersForCashier, openStand, releaseLoyaltyForVoidedSession, resetMemberPassword, reverseLoyaltyForRefund, saveLoyaltyReward, searchLoyaltyMembers,
  setLoyaltyStoreSwitch, signInMember, LOYALTY_SENTENCES as S,
} from '../../src';
import { signUpGood } from './_fixtures/t758-card-code';
import { actorOf, asOrg, closeAll, sql, uuid, world, type World } from './_fixtures/t531-day-close';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
let phoneSeq = 0;
const newPhone = () => `09${String(170_000_000 + Date.now() % 1_000_000 * 10 + ++phoneSeq).slice(0, 9)}`;

async function rule(f: World, key: string, value: string) {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', ${f.adminId}, 'test')`;
}

/** A live world with loyalty ON (rule + store switch), an owner, one reward (60 points = 50 pesos off), and a table. */
async function loyal(o: { on?: boolean; reward?: Partial<Parameters<typeof saveLoyaltyReward>[2]> } = {}) {
  const f = await world('live', TODAY);
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Olive Owner') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'super_admin')`;
  const owner = actorOf(f.orgId, p!.id);
  if (o.on !== false) {
    await rule(f, 'loyalty.enabled', '1');
    await asOrg(f.orgId, (tx) => setLoyaltyStoreSwitch(tx, f.admin, { storeId: f.storeId, enabled: true }));
  }
  const { id: rewardId } = await asOrg(f.orgId, (tx) =>
    saveLoyaltyReward(tx, f.admin, { name: '50 pesos off', pointsCost: 60, kind: 'fixed', value: '50', active: true, maxPerVisit: 1, ...o.reward }),
  );
  return { f, owner, rewardId };
}
type L = Awaited<ReturnType<typeof loyal>>;

/** Sign-up / sign-in run AS the diner role in sign-in mode, as the routes do: the SECURITY DEFINER functions of migration 0336 are granted to that role only. */
const asAuth = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => withDinerMemberPrincipal(orgId, { mode: 'auth' }, fn);
/** The member's password epoch as the cookie would carry it. */
const epochOf = async (memberId: string) => (await sql<{ e: string }[]>`select ((extract(epoch from set_at) * 1000000)::bigint)::text e from loyalty_member_logins where member_id = ${memberId}`)[0]!.e;
const whoM = async (l: { f: { orgId: string } }, memberId: string) => ({ orgId: l.f.orgId, memberId, epoch: await epochOf(memberId) });

async function member(l: L, points = 0, name = 'Mia Member') {
  const phone = newPhone();
  const { memberId } = await asAuth(l.f.orgId, (tx) =>
    signUpGood(tx, { orgId: l.f.orgId, ipHash: 'ip-test' }, { phone, name, password: 'correct horse', consentAccepted: true, consentVersion: 'v1' }),
  );
  if (points) await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId, points, reason: 'test opening points' }));
  return { memberId, phone };
}
async function openTable(l: L, storeId = l.f.storeId): Promise<string> {
  const stand = await l.f.stand();
  const sessionId = uuid();
  await asOrg(l.f.orgId, (tx) =>
    openStand(tx, l.f.counter, { storeId, pairingId: l.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: new Date().toISOString() }),
  );
  return sessionId;
}
const dinerLink = (l: L, memberId: string, sessionId: string) => asOrg(l.f.orgId, async (tx) => linkCardByDiner(tx, await whoM(l, memberId), { storeId: l.f.storeId, sessionId }));
const makeCode = (l: L, memberId: string, sessionId: string, rewardId = l.rewardId) =>
  asOrg(l.f.orgId, async (tx) => createRedemptionCode(tx, await whoM(l, memberId), { storeId: l.f.storeId, sessionId, rewardId }));
const apply = (l: L, sessionId: string, code: string, remaining = 100_000, who = l.f.counter) =>
  asOrg(l.f.orgId, (tx) => applyRedemptionCode(tx, who, { storeId: l.f.storeId, sessionId, code, remainingCentavos: remaining }));
const settle = async (l: L, sessionId: string, receiptId: string, total: number) => {
  // the sale prices the codes it sees and passes their ids (audit C1): here that is the applied codes of the table
  const pricedRedemptionIds = (await sql<{ id: string }[]>`select id from loyalty_redemptions where session_id = ${sessionId} and status = 'applied'`).map((r) => r.id);
  return asOrg(l.f.orgId, (tx) => finalizeLoyaltyForSale(tx, l.f.counter, { storeId: l.f.storeId, sessionId, receiptId, totalCentavos: total, pricedRedemptionIds }));
};
const balance = async (memberId: string) => Number((await sql<{ b: string }[]>`select coalesce(sum(points), 0) b from loyalty_ledger where member_id = ${memberId}`)[0]!.b);
const ledger = (memberId: string) => sql<{ kind: string; points: number; reason: string | null }[]>`select kind, points, reason from loyalty_ledger where member_id = ${memberId} order by created_at, id`;

async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
/** A wrong sign-in is a RETURNED answer (so the miss counters commit); this reads its sentence. */
async function missOf(p: Promise<{ ok: boolean; sentence?: string }>): Promise<string> {
  const r = await p;
  expect(r.ok, 'expected a wrong-sign-in answer').toBe(false);
  return r.sentence as string;
}
async function denied(p: Promise<unknown>): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected the capability to refuse').toBeInstanceOf(AuthorizationError);
}

describe('T-734 the ledger', () => {
  it('there is no balance column anywhere; the balance is the SUM of the ledger and it moves with an adjustment [kills: a stored balance]', async () => {
    const cols = await sql<{ table_name: string; column_name: string }[]>`select table_name, column_name from information_schema.columns where table_name like 'loyalty_%' and column_name ~ 'balance|reserved|claims_by'`;
    expect(cols).toEqual([]);
    const l = await loyal();
    const m = await member(l, 150);
    expect(await balance(m.memberId)).toBe(150);
    const r = await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: -20, reason: 'fix a typo in points' }));
    expect(r.balance).toBe(130);
    expect(await balance(m.memberId)).toBe(130);
  });

  it('the ledger is append-only: UPDATE and DELETE are refused, and a wrong-signed row never gets in [kills: a ledger that can be rewritten; no sign CHECK]', async () => {
    const l = await loyal();
    const m = await member(l, 10);
    await expect(sql`update loyalty_ledger set points = 999 where member_id = ${m.memberId}`).rejects.toThrow(/append-only/);
    await expect(sql`delete from loyalty_ledger where member_id = ${m.memberId}`).rejects.toThrow(/append-only/);
    await expect(sql`insert into loyalty_ledger (org_id, member_id, kind, points) values (${l.f.orgId}, ${m.memberId}, 'earn', -5)`).rejects.toThrow(/loyalty_ledger_sign_check/);
    await expect(sql`insert into loyalty_ledger (org_id, member_id, kind, points) values (${l.f.orgId}, ${m.memberId}, 'redeem', 5)`).rejects.toThrow(/loyalty_ledger_sign_check/);
    await expect(sql`insert into loyalty_ledger (org_id, member_id, kind, points, reason) values (${l.f.orgId}, ${m.memberId}, 'adjust', 5, null)`).rejects.toThrow(/loyalty_ledger_adjust_reason_check/);
  });

  it('a manual adjustment needs a reason and cannot take a member below the points held for a live code [kills: no reason; a hold that can be adjusted away]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: 5, reason: 'x' })))).toBe(S.ADJUST_REASON);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: 0, reason: 'zero move' })))).toBe(S.ADJUST_ZERO);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    await makeCode(l, m.memberId, t);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: -50, reason: 'try to drain it' })))).toBe(S.ADJUST_HELD(60));
  });
});

describe('T-734 holding points', () => {
  it('a code holds its points until it expires, then they are free again - derived from the clock, no sweep [kills: a hold that never ends; a stored expiry flag]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c1 = await makeCode(l, m.memberId, t);
    expect(c1.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    // 100 points, 60 held: a second 60 does not fit (a different reward so the per-visit limit is not what refuses it)
    const { id: r2 } = await asOrg(l.f.orgId, (tx) => saveLoyaltyReward(tx, l.f.admin, { name: '10 percent off', pointsCost: 60, kind: 'percent', value: '10', active: true, maxPerVisit: 1 }));
    expect(await sentenceOf(makeCode(l, m.memberId, t, r2.toString()))).toBe(S.BALANCE(40, 60));
    await sql`update loyalty_redemptions set expires_at = now() - interval '1 minute' where id = ${c1.redemptionId}`;
    const c2 = await makeCode(l, m.memberId, t, r2.toString());
    expect(c2.redemptionId).not.toBe(c1.redemptionId);
    expect(await sentenceOf(apply(l, t, c1.code))).toMatch(/ran out at/);
  });

  it('the code lasts loyalty.code_minutes, read from the rule not a literal [kills: a hard-coded 60 minutes]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.code_minutes', '5');
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    const [row] = await sql<{ mins: number }[]>`select extract(epoch from (expires_at - created_at)) / 60 as mins from loyalty_redemptions where id = ${c.redemptionId}`;
    expect(Math.round(Number(row!.mins))).toBe(5);
  });

  it('a held code can be cancelled by its member and the points are free at once; nobody else can cancel it [kills: a cancel of someone else\'s code]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const other = await member(l, 100, 'Other One');
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    expect(await sentenceOf(asOrg(l.f.orgId, async (tx) => cancelRedemptionCode(tx, await whoM(l, other.memberId), { redemptionId: c.redemptionId })))).toBe(S.UNKNOWN);
    await asOrg(l.f.orgId, async (tx) => cancelRedemptionCode(tx, await whoM(l, m.memberId), { redemptionId: c.redemptionId }));
    expect(await sentenceOf(apply(l, t, c.code))).toBe(S.CANCELLED);
    const c2 = await makeCode(l, m.memberId, t); // the per-visit count and the hold both let go
    expect(c2.redemptionId).toBeTruthy();
  });

  it('the database refuses two HELD codes with the same text in one organisation, and allows the text again once it is not held [kills: no unique index; a unique index over every status]', async () => {
    const l = await loyal();
    const m = await member(l, 200);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    const dup = (code: string) => sql`insert into loyalty_redemptions (org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, code, store_id, session_id, expires_at)
      values (${l.f.orgId}, ${m.memberId}, ${l.rewardId}, 'x', 60, 'fixed', '50', ${code}, ${l.f.storeId}, ${t}, now() + interval '1 hour')`;
    await expect(dup(c.code)).rejects.toThrow(/loyalty_redemptions_live_code_key/);
    await asOrg(l.f.orgId, async (tx) => cancelRedemptionCode(tx, await whoM(l, m.memberId), { redemptionId: c.redemptionId }));
    await dup(c.code);
  });
});

describe('T-734 limits and offers', () => {
  it('per visit: a reward with maxPerVisit 1 is refused the second time on one table, allowed on another [kills: no per-visit limit]', async () => {
    const l = await loyal();
    const m = await member(l, 300);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    await makeCode(l, m.memberId, t);
    expect(await sentenceOf(makeCode(l, m.memberId, t))).toBe(S.PER_VISIT(1));
    const t2 = await openTable(l);
    await dinerLink(l, m.memberId, t2);
    await makeCode(l, m.memberId, t2);
  });

  it('the store cap counts held and applied codes at that store [kills: a cap that counts neither; a cap that counts only paid ones]', async () => {
    const l = await loyal({ reward: { maxClaimsPerStore: 1 } });
    const a = await member(l, 100, 'Ann A');
    const b = await member(l, 100, 'Bob B');
    const t1 = await openTable(l);
    const t2 = await openTable(l);
    await dinerLink(l, a.memberId, t1);
    await dinerLink(l, b.memberId, t2);
    await makeCode(l, a.memberId, t1);
    expect(await sentenceOf(makeCode(l, b.memberId, t2))).toBe(S.STORE_CAP);
  });

  it('a reward on an allow-list of another store, or opted out at this one, is not offered here [kills: no per-store offer]', async () => {
    const l = await loyal();
    const m = await member(l, 300);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const { id: onlyOther } = await asOrg(l.f.orgId, (tx) => saveLoyaltyReward(tx, l.f.admin, { name: 'Other store only', pointsCost: 10, kind: 'fixed', value: '10', active: true, maxPerVisit: 1, onlyAtStoreIds: [l.f.store2Id] }));
    expect(await sentenceOf(makeCode(l, m.memberId, t, onlyOther))).toBe(S.NOT_AT_STORE);
    const { id: optedOut } = await asOrg(l.f.orgId, (tx) => saveLoyaltyReward(tx, l.f.admin, { name: 'Opted out here', pointsCost: 10, kind: 'fixed', value: '10', active: true, maxPerVisit: 1, optedOutStoreIds: [l.f.storeId] }));
    expect(await sentenceOf(makeCode(l, m.memberId, t, optedOut))).toBe(S.NOT_AT_STORE);
    const { id: everywhere } = await asOrg(l.f.orgId, (tx) => saveLoyaltyReward(tx, l.f.admin, { name: 'Everywhere', pointsCost: 10, kind: 'fixed', value: '10', active: true, maxPerVisit: 1 }));
    expect((await makeCode(l, m.memberId, t, everywhere)).redemptionId).toBeTruthy();
  });

  it('an inactive reward cannot be claimed [kills: no active check]', async () => {
    const l = await loyal({ reward: { active: false } });
    const m = await member(l, 300);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    expect(await sentenceOf(makeCode(l, m.memberId, t))).toBe(S.REWARD_OFF);
  });
});

describe('T-734 the card on a bill', () => {
  it('a card the CASHIER linked earns points but can neither make nor use a spending code [kills: a cashier card that can spend]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId }));
    expect(await sentenceOf(makeCode(l, m.memberId, t))).toBe(S.CARD_BY_CASHIER);
    const sold = await settle(l, t, uuid(), 123_456); // 1,234.56 pesos at 100 pesos a point
    expect(sold.earned).toBe(12);
    expect(await balance(m.memberId)).toBe(112);
  });

  it('a second member cannot take the table; the same card again is fine [kills: two cards on one bill]', async () => {
    const l = await loyal();
    const a = await member(l, 0, 'Ann A');
    const b = await member(l, 0, 'Bob B');
    const t = await openTable(l);
    await dinerLink(l, a.memberId, t);
    await dinerLink(l, a.memberId, t);
    expect(await sentenceOf(dinerLink(l, b.memberId, t))).toBe(S.ALREADY_CARD);
  });

  it('a code made for one table is refused on another, and a code for a different member than the card is refused [kills: a code usable at any table]', async () => {
    const l = await loyal();
    const m = await member(l, 200);
    const t = await openTable(l);
    const t2 = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await dinerLink(l, m.memberId, t2);
    expect(await sentenceOf(apply(l, t2, c.code))).toBe(S.OTHER_TABLE);
    // the code is not usable at a store the cashier does not work at either (the store comes from the session, never the request)
    await denied(asOrg(l.f.orgId, (tx) => applyRedemptionCode(tx, l.f.counter, { storeId: l.f.store2Id, sessionId: t, code: c.code, remainingCentavos: 100_000 })));
  });

  it('a voucher-shaped code (8 characters) in the loyalty dialog is sent to Voucher; junk is unknown [kills: loyalty reading voucher codes]', async () => {
    const l = await loyal();
    const t = await openTable(l);
    expect(await sentenceOf(apply(l, t, 'ABCDEFGH'))).toBe(S.IS_VOUCHER);
    expect(await sentenceOf(apply(l, t, 'ZZZZZZ'))).toBe(S.UNKNOWN);
    expect(await sentenceOf(apply(l, t, ''))).toBe(S.NO_CODE);
  });

  it('the cashier finds a member by phone, or by name from 2 characters, and sees the phone masked [kills: a phone shown to the cashier]', async () => {
    const l = await loyal();
    const m = await member(l, 0, 'Zelda Findme');
    const byPhone = await asOrg(l.f.orgId, (tx) => lookupMembersForCashier(tx, l.f.counter, { storeId: l.f.storeId, query: m.phone }));
    expect(byPhone.map((h) => h.id)).toEqual([m.memberId]);
    expect(byPhone[0]!.maskedPhone).toMatch(/^\+63 9•• ••• \d{4}$/);
    const byName = await asOrg(l.f.orgId, (tx) => lookupMembersForCashier(tx, l.f.counter, { storeId: l.f.storeId, query: 'zelda' }));
    expect(byName.map((h) => h.id)).toEqual([m.memberId]);
    expect(await asOrg(l.f.orgId, (tx) => lookupMembersForCashier(tx, l.f.counter, { storeId: l.f.storeId, query: 'z' }))).toEqual([]);
  });
});

describe('T-734 spend, earn, void and refund', () => {
  it('apply -> pay: the reward value is the bill discount, the points are spent as their own ledger row, and the bill earns separately [kills: spend and earn in one row; earn on the pre-discount total]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    const a = await apply(l, t, c.code, 100_000);
    expect(a.discountCentavos).toBe(5_000);
    expect(a.pointsCost).toBe(60);
    const receipt = uuid();
    const done = await settle(l, t, receipt, 95_000); // 1,000 - 50 off = 950 paid
    expect(done).toMatchObject({ earned: 9, spent: 60, memberId: m.memberId });
    expect(await ledger(m.memberId)).toEqual([
      { kind: 'adjust', points: 100, reason: 'test opening points' },
      { kind: 'redeem', points: -60, reason: null },
      { kind: 'earn', points: 9, reason: null },
    ]);
    expect(await balance(m.memberId)).toBe(49);
    // scanning it again is refused; finalising twice adds nothing
    expect(await sentenceOf(apply(l, t, c.code))).toBe(S.USED);
    expect(await settle(l, t, receipt, 95_000)).toMatchObject({ earned: 0, spent: 0 });
    expect(await balance(m.memberId)).toBe(49);
  });

  it('a percent reward is a percent of what is still owed, rounded to the centavo half-up [kills: percent of the gross; truncation]', async () => {
    const l = await loyal({ reward: { kind: 'percent', value: '10', name: '10 percent off' } });
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    expect((await apply(l, t, c.code, 33_335)).discountCentavos).toBe(3_334); // 333.35 x 10% = 33.335 -> 33.34
  });

  it('two cashiers typing the same code at once: exactly one wins, the other is told it was used [kills: a double apply]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    const results = await Promise.allSettled([apply(l, t, c.code), apply(l, t, c.code, 100_000, l.f.admin)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as RefusalError).userMessage).toBe(S.USED);
    const [n] = await sql<{ n: number }[]>`select count(*)::int n from loyalty_redemptions where id = ${c.redemptionId} and status = 'applied'`;
    expect(n!.n).toBe(1);
  });

  it('voiding the unpaid bill releases the code, nothing was spent, and the card is detached [kills: a void that keeps the hold or spends the points]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await apply(l, t, c.code);
    const r = await asOrg(l.f.orgId, (tx) => releaseLoyaltyForVoidedSession(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t }));
    expect(r.released).toBe(1);
    expect(await balance(m.memberId)).toBe(100);
    const [row] = await sql<{ status: string }[]>`select status from loyalty_redemptions where id = ${c.redemptionId}`;
    expect(row!.status).toBe('released');
    expect(await sql`select 1 from loyalty_session_links where session_id = ${t}`).toHaveLength(0);
    const detail = await asOrg(l.f.orgId, (tx) => loadLoyaltyMember(tx, l.f.admin, m.memberId));
    expect(detail!.held).toBe(0);
  });

  it('a FULL refund takes back the earned points and returns the redeemed ones; repeating it adds nothing [kills: no return of redeemed points; a non-idempotent refund]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await apply(l, t, c.code);
    const receipt = uuid();
    await settle(l, t, receipt, 95_000); // earns 9, spends 60 -> 49
    const refund = () => asOrg(l.f.orgId, (tx) => reverseLoyaltyForRefund(tx, l.f.counter, { storeId: l.f.storeId, receiptId: receipt, refundedToDateCentavos: 95_000, receiptTotalCentavos: 95_000 }));
    expect(await refund()).toMatchObject({ tookBack: 9, returned: 60, shortfall: 0 });
    expect(await balance(m.memberId)).toBe(100);
    expect(await refund()).toMatchObject({ tookBack: 0, returned: 0 });
    expect(await balance(m.memberId)).toBe(100);
  });

  it('a PARTIAL refund takes back earned points in proportion, rounded down, and returns nothing [kills: a partial refund that returns redeemed points; a rounding up]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await apply(l, t, c.code);
    const receipt = uuid();
    await settle(l, t, receipt, 95_000); // earned 9
    const part = (cum: number) => asOrg(l.f.orgId, (tx) => reverseLoyaltyForRefund(tx, l.f.counter, { storeId: l.f.storeId, receiptId: receipt, refundedToDateCentavos: cum, receiptTotalCentavos: 95_000 }));
    expect(await part(47_500)).toMatchObject({ tookBack: 4, returned: 0 }); // floor(9 x 475/950) = 4
    expect(await part(47_500)).toMatchObject({ tookBack: 0 }); // the same cumulative refund again: nothing
    expect(await part(71_250)).toMatchObject({ tookBack: 2, returned: 0 }); // floor(9 x 0.75) = 6, already 4
    expect(await balance(m.memberId)).toBe(100 - 60 + 9 - 6);
  });

  it('a take-back never drives the balance below what is held; the shortfall is written on the row [kills: a negative balance]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    const t = await openTable(l);
    await asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId }));
    const receipt = uuid();
    await settle(l, t, receipt, 50_000); // earns 5
    await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: -3, reason: 'spent elsewhere in v1' }));
    const r = await asOrg(l.f.orgId, (tx) => reverseLoyaltyForRefund(tx, l.f.counter, { storeId: l.f.storeId, receiptId: receipt, refundedToDateCentavos: 50_000, receiptTotalCentavos: 50_000 }));
    expect(r).toMatchObject({ tookBack: 2, shortfall: 3 });
    expect(await balance(m.memberId)).toBe(0);
    const rows = await ledger(m.memberId);
    expect(rows.at(-1)).toMatchObject({ kind: 'reverse_earn', points: -2 });
    expect(rows.at(-1)!.reason).toMatch(/short by 3 points/);
  });

  it('with the master rule off, or this store\'s switch off, a paid bill earns nothing and nobody can link or make a code [kills: earning while off]', async () => {
    const l = await loyal({ on: false });
    const m = await member(l, 100);
    const t = await openTable(l);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId })))).toBe(S.OFF);
    await rule(l.f, 'loyalty.enabled', '1'); // master on, store switch still off
    expect(await sentenceOf(dinerLink(l, m.memberId, t))).toBe(S.OFF);
    await asOrg(l.f.orgId, (tx) => setLoyaltyStoreSwitch(tx, l.f.admin, { storeId: l.f.storeId, enabled: true }));
    await dinerLink(l, m.memberId, t);
    await asOrg(l.f.orgId, (tx) => setLoyaltyStoreSwitch(tx, l.f.admin, { storeId: l.f.storeId, enabled: false }));
    expect((await settle(l, t, uuid(), 200_000)).earned).toBe(0);
    expect(await balance(m.memberId)).toBe(100);
  });

  it('the earn rate is the rule: 100 pesos a point by default, 50 when the rule says so [kills: a hard-coded rate]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    const t = await openTable(l);
    await asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId }));
    await rule(l.f, 'loyalty.pesos_per_point', '50');
    expect((await settle(l, t, uuid(), 29_999)).earned).toBe(5); // 299.99 / 50 -> 5 (at 100 it would be 2)
  });
});

describe('T-734 sign up and sign in', () => {
  const who = (l: L, ip = 'ip-a') => ({ orgId: l.f.orgId, ipHash: ip });

  it('the phone is the identity: normalised, never stored twice, and the sign-up audit carries no phone or password [kills: a duplicate member; PII in the log]', async () => {
    const l = await loyal();
    const phone = newPhone();
    const { memberId } = await asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone, name: 'Pia Phone', password: 'pw-for-pia-1', consentAccepted: true, consentVersion: 'v1' }));
    const [id] = await sql<{ value: string }[]>`select value from person_identities pi join loyalty_members m on m.person_id = pi.person_id where m.id = ${memberId} and pi.kind = 'phone'`;
    expect(id!.value).toMatch(/^\+639\d{9}$/);
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone, name: 'Pia Again', password: 'another-pw-1', consentAccepted: true, consentVersion: 'v1' })))).toBe(S.PHONE_TAKEN);
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone: '12345', name: 'x', password: 'another-pw-1', consentAccepted: true, consentVersion: 'v1' })))).toBe(S.PHONE_BAD);
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone: newPhone(), name: 'x', password: 'short', consentAccepted: true, consentVersion: 'v1' })))).toBe(S.PASSWORD_SHORT);
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone: newPhone(), name: 'x', password: 'long-enough-1', consentAccepted: false, consentVersion: 'v1' })))).toBe(S.CONSENT);
    const audit = JSON.stringify(await sql`select before, after from audit_log where org_id = ${l.f.orgId}`);
    expect(audit).not.toContain(phone.slice(-7));
    expect(audit).not.toContain('pw-for-pia-1');
  });

  it('a parked v1 record is claimed by signing up on the same phone; one that can already sign in is not [kills: a claim that takes over a live card]', async () => {
    const l = await loyal();
    const tail = String(Date.now() % 100_000_000).padStart(8, '0');
    const phone = `+6391${tail}`.slice(0, 13);
    const typed = `0${phone.slice(3)}`;
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.f.orgId}, 'Legacy Lola') returning id`;
    await sql`insert into person_identities (person_id, kind, value) values (${p!.id}, 'phone', ${phone})`;
    const [m] = await sql<{ id: string }[]>`insert into loyalty_members (org_id, person_id, display_name, source) values (${l.f.orgId}, ${p!.id}, 'Legacy Lola', 'v1_legacy_unclaimed') returning id`;
    await sql`insert into loyalty_ledger (org_id, member_id, kind, points) values (${l.f.orgId}, ${m!.id}, 'v1_opening', 40)`;
    const r = await asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone: typed, name: 'Lola', password: 'claim-pw-123', consentAccepted: true, consentVersion: 'v1' }));
    expect(r).toMatchObject({ memberId: m!.id, claimed: true, epoch: await epochOf(m!.id) });
    expect(await balance(m!.id)).toBe(40);
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { phone, name: 'Thief', password: 'thief-pw-123', consentAccepted: true, consentVersion: 'v1' })))).toBe(S.PHONE_TAKEN);
  });

  it('sign-in: right password works; wrong phone and wrong password give the SAME sentence [kills: telling a stranger which phones are members]', async () => {
    const l = await loyal();
    const m = await member(l);
    const ok = await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-ok'), { phone: m.phone, password: 'correct horse' }));
    expect(ok).toMatchObject({ ok: true, memberId: m.memberId, mustChange: false, needsConsent: false });
    const wrongPw = await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-1'), { phone: m.phone, password: 'wrong one 1' })));
    const wrongPhone = await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-2'), { phone: '09179999999', password: 'wrong one 1' })));
    expect(wrongPw).toBe(S.WRONG);
    expect(wrongPhone).toBe(wrongPw);
  });

  it('after the allowed wrong tries (a rule) the PHONE is paused, and from one address EVERY phone is paused, even with the right password; the pause is never extended [kills: no lockout; lockout per phone only; a literal 5]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.login_max_tries', '3');
    const m = await member(l);
    const other = await member(l, 0, 'Other Person');
    const bad = (ip: string, phone = m.phone) => asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, ip), { phone, password: 'not the password' }));
    for (let i = 0; i < 3; i++) expect(await missOf(bad('ip-lock-' + i))).toBe(S.WRONG); // three different addresses: the PHONE trips
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-fresh'), { phone: m.phone, password: 'correct horse' })))).toMatch(/Too many tries\. Try again in \d+ minutes?\./);
    const [first] = await sql<{ locked_until: Date }[]>`select locked_until from loyalty_login_attempts where org_id = ${l.f.orgId} and kind = 'phone' and locked_until is not null`;
    await sentenceOf(bad('ip-fresh'));
    const [again] = await sql<{ locked_until: Date }[]>`select locked_until from loyalty_login_attempts where org_id = ${l.f.orgId} and kind = 'phone' and locked_until is not null`;
    expect(again!.locked_until.getTime()).toBe(first!.locked_until.getTime());
    // one address, three different phones: the ADDRESS trips and the other member is paused too
    for (let i = 0; i < 3; i++) await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-same'), { phone: `0917000000${i}`, password: 'not the password' })));
    expect(await sentenceOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-same'), { phone: other.phone, password: 'correct horse' })))).toMatch(/Too many tries/);
  });

  it('the attempt table never holds a phone number [kills: a phone in the counters]', async () => {
    const l = await loyal();
    const m = await member(l);
    await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l), { phone: m.phone, password: 'wrong one 1' })));
    const rows = JSON.stringify(await sql`select key_hash from loyalty_login_attempts where org_id = ${l.f.orgId}`);
    expect(rows).not.toContain(m.phone.slice(-7));
    expect(rows).toMatch(/[0-9a-f]{64}/);
  });

  it('a manager\'s reset sets a one-time temporary password: the old one stops, the new one works and forces a change [kills: a reset that leaves the old password]', async () => {
    const l = await loyal();
    const m = await member(l);
    const { temporaryPassword } = await asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.admin, m.memberId));
    expect(temporaryPassword).toHaveLength(10);
    await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-r1'), { phone: m.phone, password: 'correct horse' })));
    const ok = await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-r2'), { phone: m.phone, password: temporaryPassword }));
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.mustChange).toBe(true);
    const audit = JSON.stringify(await sql`select before, after from audit_log where org_id = ${l.f.orgId} and action = 'loyalty.member_temp_password_set'`);
    expect(audit).not.toContain(temporaryPassword);
  });

  it('deleting a member removes the phone, the profile and the sign-in, cancels a live code, and keeps the points as numbers [kills: PII left behind; a delete that erases the ledger]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await asOrg(l.f.orgId, (tx) => deleteLoyaltyMember(tx, l.f.admin, m.memberId));
    expect(await sql`select 1 from person_identities pi join loyalty_members lm on lm.person_id = pi.person_id where lm.id = ${m.memberId}`).toHaveLength(0);
    const [row] = await sql<{ status: string; display_name: string; email: string | null }[]>`select status, display_name, email from loyalty_members where id = ${m.memberId}`;
    expect(row).toMatchObject({ status: 'deleted', display_name: '', email: null });
    expect(await sql`select 1 from loyalty_member_logins where member_id = ${m.memberId}`).toHaveLength(0);
    const [rd] = await sql<{ status: string }[]>`select status from loyalty_redemptions where id = ${c.redemptionId}`;
    expect(rd!.status).toBe('cancelled');
    expect(await balance(m.memberId)).toBe(100);
    await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-del'), { phone: m.phone, password: 'correct horse' })));
    const [pn] = await sql<{ display_name: string }[]>`select p.display_name from persons p join loyalty_members lm on lm.person_id = p.id where lm.id = ${m.memberId}`;
    expect(pn!.display_name).toBe('Deleted member');
  });

  it('deleting a member who has a code on an open bill is refused [kills: a delete that strands a discount]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    await apply(l, t, (await makeCode(l, m.memberId, t)).code);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => deleteLoyaltyMember(tx, l.f.admin, m.memberId)))).toBe(S.DELETE_ON_BILL);
  });
});

describe('T-734 capabilities: every yes has its no', () => {
  it('manage_loyalty: an admin may; a manager and a cashier are refused every rewards, switch and settings function [kills: a manager editing rewards]', async () => {
    const l = await loyal();
    const reward = { name: 'Nope', pointsCost: 10, kind: 'fixed' as const, value: '5', active: true, maxPerVisit: 1 };
    for (const who of [l.f.manager, l.f.counter]) {
      await denied(asOrg(l.f.orgId, (tx) => saveLoyaltyReward(tx, who, reward)));
      await denied(asOrg(l.f.orgId, (tx) => setLoyaltyStoreSwitch(tx, who, { storeId: l.f.storeId, enabled: true })));
      await denied(asOrg(l.f.orgId, (tx) => loadLoyaltyAdmin(tx, who)));
    }
    const view = await asOrg(l.f.orgId, (tx) => loadLoyaltyAdmin(tx, l.f.admin));
    expect(view.rewards.map((r) => r.name)).toContain('50 pesos off');
    expect(view.rules).toMatchObject({ enabled: true, pesosPerPoint: 100, codeMinutes: 60 });
    expect(view.stores.find((s) => s.id === l.f.storeId)!.enabled).toBe(true);
  });

  it('view_loyalty_members: an admin may; a manager and a cashier are refused the list, a member page, a reset and a delete [kills: a manager reading phones]', async () => {
    const l = await loyal();
    const m = await member(l, 10, 'Vera Visible');
    for (const who of [l.f.manager, l.f.counter]) {
      await denied(asOrg(l.f.orgId, (tx) => searchLoyaltyMembers(tx, who, '')));
      await denied(asOrg(l.f.orgId, (tx) => loadLoyaltyMember(tx, who, m.memberId)));
      await denied(asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, who, m.memberId)));
      await denied(asOrg(l.f.orgId, (tx) => deleteLoyaltyMember(tx, who, m.memberId)));
    }
    const list = await asOrg(l.f.orgId, (tx) => searchLoyaltyMembers(tx, l.f.admin, 'vera'));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: m.memberId, balance: 10 });
    expect(list[0]!.phone).toMatch(/^\+639\d{9}$/);
    const byPhone = await asOrg(l.f.orgId, (tx) => searchLoyaltyMembers(tx, l.f.admin, m.phone.slice(-7)));
    expect(byPhone.map((r) => r.id)).toEqual([m.memberId]);
    const detail = await asOrg(l.f.orgId, (tx) => loadLoyaltyMember(tx, l.f.admin, m.memberId));
    expect(detail!.ledger).toHaveLength(1);
  });

  it('adjust_loyalty_points: ONLY the owner; an admin, a manager and a cashier are refused [kills: an admin moving points by hand]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    for (const who of [l.f.admin, l.f.manager, l.f.counter]) {
      await denied(asOrg(l.f.orgId, (tx) => adjustPoints(tx, who, { memberId: m.memberId, points: 10, reason: 'should not work' })));
    }
    expect(await balance(m.memberId)).toBe(0);
    await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: 10, reason: 'the owner may' }));
    expect(await balance(m.memberId)).toBe(10);
  });

  it('linking a card and applying a code need only record_sale: a cashier can, a person with no sale right cannot [kills: a loyalty capability on the till]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    const t = await openTable(l);
    const [kp] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.f.orgId}, 'No Role') returning id`;
    await denied(asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, actorOf(l.f.orgId, kp!.id), { storeId: l.f.storeId, sessionId: t, memberId: m.memberId })));
    await asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId }));
  });
});

describe('T-734 the audit trail', () => {
  it('rewards, switches, codes and settlements are audited with ids and numbers, and never a code or a phone [kills: unaudited mutations; a code in the log]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t);
    await apply(l, t, c.code);
    await settle(l, t, uuid(), 95_000);
    const actions = (await sql<{ action: string }[]>`select distinct action from audit_log where org_id = ${l.f.orgId} and action like 'loyalty.%'`).map((r) => r.action).sort();
    expect(actions).toEqual(['loyalty.card_linked', 'loyalty.code_applied', 'loyalty.code_created', 'loyalty.member_points_adjusted', 'loyalty.member_signed_up', 'loyalty.reward_saved', 'loyalty.sale_settled', 'loyalty.store_switched']);
    const everything = JSON.stringify(await sql`select before, after from audit_log where org_id = ${l.f.orgId}`);
    expect(everything.includes(c.code), 'a code leaked into the activity log').toBe(false);
    expect(everything).not.toContain(m.phone.slice(-7));
  });
});

describe('T-734 audit fixes (PR #529)', () => {
  const who = (l: L, ip = 'ip-a') => ({ orgId: l.f.orgId, ipHash: ip });

  it('reset password and delete need manage_loyalty: a person who can only VIEW members is refused both [kills: view_loyalty_members taking over a card]', async () => {
    const l = await loyal();
    const m = await member(l, 10);
    // the manager is given ONLY the viewing right (the way an area manager is, by a grant) - not manage_loyalty
    await asOrg(l.f.orgId, (tx) => grantCapabilityAsActor(tx, l.owner, { personId: l.f.manager.personId, capability: 'view_loyalty_members' }));
    expect(await asOrg(l.f.orgId, (tx) => searchLoyaltyMembers(tx, l.f.manager, ''))).not.toHaveLength(0); // the view right works
    await denied(asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.manager, m.memberId)));
    await denied(asOrg(l.f.orgId, (tx) => deleteLoyaltyMember(tx, l.f.manager, m.memberId)));
    expect(await sql`select 1 from loyalty_member_logins where member_id = ${m.memberId} and must_change = false`).toHaveLength(1);
    await asOrg(l.f.orgId, (tx) => grantCapabilityAsActor(tx, l.owner, { personId: l.f.manager.personId, capability: 'manage_loyalty' }));
    await asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.manager, m.memberId)); // with the right it works
  });

  it('a take-back that could not take everything records its SHORTFALL: the same refund is never retried, a larger one takes only the new share [kills: a retried take-back after the member earns again]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    const t = await openTable(l);
    await asOrg(l.f.orgId, (tx) => linkCardByCashier(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t, memberId: m.memberId }));
    const receipt = uuid();
    await settle(l, t, receipt, 100_000); // earns 10
    await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: -10, reason: 'spent elsewhere in v1' })); // balance 0
    const refund = (cum: number) => asOrg(l.f.orgId, (tx) => reverseLoyaltyForRefund(tx, l.f.counter, { storeId: l.f.storeId, receiptId: receipt, refundedToDateCentavos: cum, receiptTotalCentavos: 100_000 }));
    expect(await refund(50_000)).toMatchObject({ tookBack: 0, shortfall: 5 }); // nothing available: clamped to 0
    const marker = (await ledger(m.memberId)).filter((r) => r.kind === 'reverse_earn');
    expect(marker).toEqual([expect.objectContaining({ points: 0 })]); // a zero-point marker row carries the shortfall
    expect(await sql`select 1 from loyalty_ledger where member_id = ${m.memberId} and kind = 'reverse_earn' and shortfall = 5`).toHaveLength(1);
    await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId: m.memberId, points: 20, reason: 'earned again later' }));
    expect(await refund(50_000)).toMatchObject({ tookBack: 0, shortfall: 0 }); // the same refund again: NOT taken now that points exist
    expect(await balance(m.memberId)).toBe(20);
    expect(await refund(100_000)).toMatchObject({ tookBack: 5, shortfall: 0 }); // the larger refund takes only the new share (10 - 5 already counted)
    expect(await balance(m.memberId)).toBe(15);
  });

  it('a burst of wrong passwords on one phone gets at most the allowed guesses, then the phone is locked [kills: a read-then-write race on the attempt counter]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.login_max_tries', '3');
    const m = await member(l);
    const runs = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, `ip-burst-${i}`), { phone: m.phone, password: `wrong one ${i}` }))),
    );
    const counted = runs.filter((r) => r.status === 'fulfilled' && !(r.value as { ok: boolean }).ok).length;
    const paused = runs.filter((r) => r.status === 'rejected').length;
    expect(counted).toBe(3);
    expect(paused).toBe(5);
    const [row] = await sql<{ fail_count: number; locked: boolean }[]>`select fail_count, locked_until is not null as locked from loyalty_login_attempts where org_id = ${l.f.orgId} and kind = 'phone' and key_hash = ${loyaltyKeyHash(l.f.orgId, normalizePhone(m.phone)!)}`;
    expect(row).toEqual({ fail_count: 3, locked: true });
  });

  it('sign-up has the same limiter: after the allowed tries one address / one phone is paused, and sign-in is not touched [kills: unlimited sign-up]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.login_max_tries', '3');
    const up = (ip: string, phone = newPhone()) => asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l, ip), { phone, name: 'Sign Up', password: 'correct horse', consentAccepted: true, consentVersion: 'v1' }));
    for (let i = 0; i < 3; i++) await up('ip-signup');
    expect(await sentenceOf(up('ip-signup'))).toMatch(/Too many tries/);
    await up('ip-other'); // another address is not paused
    const existing = await member(l, 0, 'Existing');
    expect(await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-signup'), { phone: existing.phone, password: 'correct horse' }))).toMatchObject({ ok: true }); // sign-in keys are separate
  });

  it('two codes racing for the last claim under a store cap: exactly one is made [kills: an unlocked reward read]', async () => {
    const l = await loyal({ reward: { maxClaimsPerStore: 2 } });
    const m0 = await member(l, 100);
    const m1 = await member(l, 100);
    const m2 = await member(l, 100);
    const [t0, t1, t2] = [await openTable(l), await openTable(l), await openTable(l)] as [string, string, string];
    for (const [m, t] of [[m0, t0], [m1, t1], [m2, t2]] as const) await dinerLink(l, m.memberId, t);
    await makeCode(l, m0.memberId, t0); // cap 2, one used: one left
    const runs = await Promise.allSettled([makeCode(l, m1.memberId, t1), makeCode(l, m2.memberId, t2)]);
    expect(runs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = runs.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((lost.reason as RefusalError).userMessage).toBe(S.STORE_CAP);
  });

  it('voiding a table also cancels the HELD codes (not yet on the bill), freeing their points [kills: points held until the code times out]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    await dinerLink(l, m.memberId, t);
    const c = await makeCode(l, m.memberId, t); // held, never applied
    expect((await asOrg(l.f.orgId, (tx) => loadLoyaltyMember(tx, l.f.admin, m.memberId)))!.held).toBe(60);
    const r = await asOrg(l.f.orgId, (tx) => releaseLoyaltyForVoidedSession(tx, l.f.counter, { storeId: l.f.storeId, sessionId: t }));
    expect(r.released).toBe(1);
    const [row] = await sql<{ status: string }[]>`select status from loyalty_redemptions where id = ${c.redemptionId}`;
    expect(row!.status).toBe('cancelled');
    expect((await asOrg(l.f.orgId, (tx) => loadLoyaltyMember(tx, l.f.admin, m.memberId)))!.held).toBe(0);
  });

  it('a receipt can have only ONE earn row, in the database itself [kills: a double earn from a race]', async () => {
    const l = await loyal();
    const m = await member(l, 0);
    const receipt = uuid();
    await sql`insert into loyalty_ledger (org_id, member_id, kind, points, receipt_id) values (${l.f.orgId}, ${m.memberId}, 'earn', 5, ${receipt})`;
    await expect(sql`insert into loyalty_ledger (org_id, member_id, kind, points, receipt_id) values (${l.f.orgId}, ${m.memberId}, 'earn', 5, ${receipt})`).rejects.toThrow(/loyalty_ledger_one_earn_per_receipt_key/);
  });

  it('a member on a temporary password can do nothing but set their own: card, link and code refuse until then [kills: a card that opens on a temporary password]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const t = await openTable(l);
    const { temporaryPassword } = await asOrg(l.f.orgId, (tx) => resetMemberPassword(tx, l.f.admin, m.memberId));
    const signed = await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-tmp'), { phone: m.phone, password: temporaryPassword }));
    expect(signed).toMatchObject({ ok: true, mustChange: true });
    const me = await whoM(l, m.memberId);
    expect(signed).toMatchObject({ epoch: me.epoch });
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => loadMemberCard(tx, me, null)))).toBe('Set a new password first.');
    expect(await sentenceOf(dinerLink(l, m.memberId, t))).toBe('Set a new password first.');
    expect(await sentenceOf(makeCode(l, m.memberId, t))).toBe('Set a new password first.');
    // bad choices are refused and nothing changes
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: temporaryPassword, newPassword: 'short' })))).toBe(S.PASSWORD_SHORT);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: temporaryPassword, newPassword: temporaryPassword })))).toBe(S.SAME_PASSWORD);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => loadMemberCard(tx, me, null)))).toBe('Set a new password first.');
    // the temporary password must be typed again: a stolen cookie alone cannot take the card over
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: 'a wrong guess 12', newPassword: 'my own new password' })))).toBe(S.CURRENT_WRONG);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: '', newPassword: 'my own new password' })))).toBe(S.CURRENT_WRONG);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => loadMemberCard(tx, me, null)))).toBe('Set a new password first.'); // nothing changed
    const changed = await asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: temporaryPassword, newPassword: 'my own new password' }));
    expect(changed.epoch).not.toBe(me.epoch);
    // the cookie issued before the change is dead: card, link, code and cancel all say "Please sign in again."
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => loadMemberCard(tx, me, null)))).toBe(S.SIGN_IN_AGAIN);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => linkCardByDiner(tx, me, { storeId: l.f.storeId, sessionId: t })))).toBe(S.SIGN_IN_AGAIN);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => cancelRedemptionCode(tx, me, { redemptionId: uuid() })))).toBe(S.SIGN_IN_AGAIN);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, me, { currentPassword: 'my own new password', newPassword: 'another password 1' })))).toBe(S.SIGN_IN_AGAIN);
    const mine = await whoM(l, m.memberId);
    expect(mine.epoch).toBe(changed.epoch); // the fresh cookie carries the new epoch
    expect((await asOrg(l.f.orgId, (tx) => loadMemberCard(tx, mine, null))).balance).toBe(100);
    await dinerLink(l, m.memberId, t);
    await makeCode(l, m.memberId, t);
    // the temporary password is dead; the new one signs in with no further change
    await missOf(asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-tmp2'), { phone: m.phone, password: temporaryPassword })));
    expect(await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-tmp3'), { phone: m.phone, password: 'my own new password' }))).toMatchObject({ ok: true, mustChange: false });
    // nothing pending any more: a second call is refused
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => changeMemberPassword(tx, mine, { currentPassword: 'my own new password', newPassword: 'another password 1' })))).toBe(S.NOTHING_TO_CHANGE);
    const audit = JSON.stringify(await sql`select action, before, after from audit_log where org_id = ${l.f.orgId} and action = 'loyalty.member_password_changed'`);
    expect(audit).toContain('loyalty.member_password_changed');
    expect(audit).not.toContain('my own new password');
    expect(audit).not.toContain(temporaryPassword);
  });
});
