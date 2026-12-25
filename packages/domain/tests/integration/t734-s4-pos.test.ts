import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-734 S4 - the POS side of loyalty on real PostgreSQL: a reward on the bill is a bill-level discount that posts to 4910, a paid sale spends the code and earns inside the sale's own
 * transaction, a void gives the code back, a refund returns points per S0 (c)-(d). docs/tasks/734-loyalty-c8.md S4. Sales go through the REAL `completeSale` (t531 fixture, `sell` with the
 * `afterLines` hook); raw SQL is the oracle for what was written. Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { RefusalError, withDinerMemberPrincipal, withDinerPrincipal, type Tx } from '@shareat/db';
import {
  addLineDiscount, addLines, adjustPoints, applyLoyaltyCodeToBill, finalizeLoyaltyForSale, createRedemptionCode, linkCardByDiner, linkLoyaltyCard, openStand, readLoyaltyBill, recordRefund, removeLoyaltyCardFromBill, removeLoyaltyRewardFromBill,
  saveLoyaltyReward, setLoyaltyStoreSwitch, verifySalesDay, voidUnpaidSession, LOYALTY_SENTENCES as S,
} from '../../src';
import { signUpGood } from './_fixtures/t758-card-code';
import { effectiveNets } from '../../src/pos/refund';
import { issueDinerJoinCode, joinTableByCode, loadDinerBill } from '../../src/diner';
import { getSessionBill } from '../../src/pos';
import { D1, RATES, actorOf, asOrg, close, closeAll, journalLines, manila, pinOf, salesDaysOf, sell, sql, uuid, world, type World } from './_fixtures/t531-day-close';
import { clearTable } from './_fixtures/t787-clear-table';

afterAll(closeAll);

const AT = manila(D1, '12:00');
const CLOSE_AT = manila(D1, '22:30');
const deps = { ...RATES, now: () => AT };
let phoneSeq = 0;
const newPhone = () => `09${String(180_000_000 + (Date.now() % 1_000_000) * 10 + ++phoneSeq).slice(0, 9)}`;

async function rule(f: World, key: string, value: string) {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', ${f.adminId}, 'test')`;
}
/** A live world with loyalty ON (rule + store switch) unless `on: false`, an owner, one reward (60 points = 50 pesos off). */
async function loyal(o: { on?: boolean; reward?: Partial<Parameters<typeof saveLoyaltyReward>[2]> } = {}) {
  const f = await world('live', D1);
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Olive Owner') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'super_admin')`;
  const owner = actorOf(f.orgId, p!.id);
  await rule(f, 'loyalty.enabled', '1');
  if (o.on !== false) await asOrg(f.orgId, (tx) => setLoyaltyStoreSwitch(tx, f.admin, { storeId: f.storeId, enabled: true }));
  const { id: rewardId } = await asOrg(f.orgId, (tx) => saveLoyaltyReward(tx, f.admin, { name: '50 pesos off', pointsCost: 60, kind: 'fixed', value: '50', active: true, maxPerVisit: 1, ...o.reward }));
  return { f, owner, rewardId };
}
type L = Awaited<ReturnType<typeof loyal>>;
const asAuth = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => withDinerMemberPrincipal(orgId, { mode: 'auth' }, fn);
const epochOf = async (memberId: string) => (await sql<{ e: string }[]>`select ((extract(epoch from set_at) * 1000000)::bigint)::text e from loyalty_member_logins where member_id = ${memberId}`)[0]!.e;
const whoM = async (l: L, memberId: string) => ({ orgId: l.f.orgId, memberId, epoch: await epochOf(memberId) });
async function member(l: L, points = 0) {
  const { memberId } = await asAuth(l.f.orgId, (tx) =>
    signUpGood(tx, { orgId: l.f.orgId, ipHash: 'ip-test' }, { phone: newPhone(), name: 'Mia Member', password: 'correct horse', consentAccepted: true, consentVersion: 'v1' }),
  );
  if (points) await asOrg(l.f.orgId, (tx) => adjustPoints(tx, l.owner, { memberId, points, reason: 'test opening points' }));
  return memberId;
}
const dinerLink = (l: L, memberId: string, sessionId: string) => asOrg(l.f.orgId, async (tx) => linkCardByDiner(tx, await whoM(l, memberId), { storeId: l.f.storeId, sessionId }));
const makeCode = (l: L, memberId: string, sessionId: string) => asOrg(l.f.orgId, async (tx) => createRedemptionCode(tx, await whoM(l, memberId), { storeId: l.f.storeId, sessionId, rewardId: l.rewardId }));
const applyOnBill = (l: L, sessionId: string, code: string) => asOrg(l.f.orgId, (tx) => applyLoyaltyCodeToBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId, code }, deps));
const ledger = (memberId: string) => sql<{ kind: string; points: number; reason: string | null }[]>`select kind, points, reason from loyalty_ledger where member_id = ${memberId} order by created_at, id`;
const balance = async (memberId: string) => Number((await sql<{ b: string }[]>`select coalesce(sum(points), 0) b from loyalty_ledger where member_id = ${memberId}`)[0]!.b);
const redemption = async (sessionId: string) => (await sql<{ status: string; spent_at: Date | null; receipt_id: string | null }[]>`select status, spent_at, receipt_id from loyalty_redemptions where session_id = ${sessionId}`)[0];
const receiptRow = async (receiptId: string) => (await sql<{ subtotal: string; discount_total: string; loyalty_discount: string; total: string }[]>`select subtotal::text, discount_total::text, loyalty_discount::text, total::text from pos_sales_receipts where id = ${receiptId}`)[0]!;

/** 4 pork = 1,000.00; the member (100 points) links as a diner, makes the 60-point code, the cashier applies it (-50.00), 950.00 cash. */
async function thousandWithReward(l: L, o: { at?: Date; pay?: string; offline?: boolean; afterComplete?: () => Promise<void>; points?: number; linkBy?: 'diner' | 'cashier' } = {}) {
  const memberId = await member(l, o.points ?? 100);
  const sale = await sell(l.f, {
    at: o.at ?? AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, offline: o.offline, afterComplete: o.afterComplete,
    pay: [{ tenderId: l.f.cash, amount: o.pay ?? '950.00' }],
    afterLines: async (sessionId) => {
      if (o.linkBy === 'cashier') {
        await asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId, memberId }, deps));
        return;
      }
      await dinerLink(l, memberId, sessionId);
      const c = await makeCode(l, memberId, sessionId);
      await applyOnBill(l, sessionId, c.code);
    },
  });
  return { memberId, ...sale };
}
async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}

describe('T-734 S4 - the reward is a bill-level discount that posts to 4910', () => {
  it('a 1,000.00 sale with a 50.00 reward: receipt 950.00, then the day posts Dr 1110 950 / Dr 4910 50 / Cr 4150 1,000 and NOTHING on 4900, 4950, 6650 or the stock accounts [kills: the reward in other_discount (4900), or in 4950, or untaken]', async () => {
    const l = await loyal();
    const s = await thousandWithReward(l);
    expect(await receiptRow(s.receiptId)).toEqual({ subtotal: '1000.00', discount_total: '0.00', loyalty_discount: '50.00', total: '950.00' });
    // earning posts nothing: the member earned floor(95000 / 10000) = 9 points, spent 60
    expect(await ledger(s.memberId)).toEqual([
      { kind: 'adjust', points: 100, reason: 'test opening points' },
      { kind: 'redeem', points: -60, reason: null },
      { kind: 'earn', points: 9, reason: null },
    ]);
    expect(await balance(s.memberId)).toBe(49);
    expect(await redemption(s.sessionId)).toMatchObject({ status: 'applied', receipt_id: s.receiptId });

    await close(l.f, CLOSE_AT, await pinOf(l.f, l.f.managerId));
    const [day] = await salesDaysOf(l.f);
    const dayRow = (await sql<{ loyalty_discount: string; senior_discount: string; pwd_discount: string; other_discount: string; total_sales: string; refunds: string; comps: string }[]>`
      select loyalty_discount::text, senior_discount::text, pwd_discount::text, other_discount::text, total_sales::text, refunds::text, comps::text from sales_days where id = ${day!.id}`)[0]!;
    expect(dayRow).toMatchObject({ loyalty_discount: '50.00', senior_discount: '0.00', pwd_discount: '0.00', other_discount: '0.00', total_sales: '1000.00', refunds: '0.00', comps: '0.00' });
    // the Z itself carries the figure (written at the close), and it is the one the sales day holds [kills: a Z without its loyalty column; a day figure not from the Z]
    const z = (await sql<{ loyalty_discount: string; gross_total: string }[]>`select loyalty_discount::text, gross_total::text from pos_day_closes where id = (select pos_day_close_id from sales_days where id = ${day!.id})`)[0]!;
    expect(z).toEqual({ loyalty_discount: '50.00', gross_total: '950.00' });
    expect(z.loyalty_discount).toBe(dayRow.loyalty_discount);
    await expect(sql`update pos_day_closes set loyalty_discount = 0 where id = (select pos_day_close_id from sales_days where id = ${day!.id})`, 'the Z is append-only').rejects.toThrow();
    const res = await asOrg(l.f.orgId, (tx) => verifySalesDay(tx, l.f.manager, day!.id));
    expect((await journalLines(res.journalEntryId)).map((x) => [x.code, x.debit, x.credit])).toEqual([
      ['1110', '950.00', '0.00'],
      ['4150', '0.00', '1000.00'],
      ['4910', '50.00', '0.00'],
    ]);
  });

  it('the reward never digs into more than the bill: a 500-peso reward on a 250.00 bill takes 250.00 and the bill is 0.00 [kills: a negative total]', async () => {
    const l = await loyal({ reward: { value: '500', pointsCost: 10 } });
    const m = await member(l, 100);
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 1 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '0.01' }],
      afterLines: async (sessionId) => {
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
      },
    });
    // the total is 0.00: a payment of 0.01 is more than zero and the sale is recorded with the 0.01 given back as change
    expect(await receiptRow(sale.receiptId)).toMatchObject({ subtotal: '250.00', loyalty_discount: '250.00', total: '0.00' });
  });

  it('percent rewards are worked out on what is still owed AFTER the line discounts, half-up to the centavo [kills: percent on the gross]', async () => {
    const l = await loyal({ reward: { kind: 'percent', value: '10', pointsCost: 10 } });
    const m = await member(l, 100);
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 2 }], heads: 2, deps: RATES,
      discounts: [{ lineIndex: 0, kind: 'preset', qty: 1, presetId: l.f.emp10 }], // 250.00 x 10% = 25.00 off one pork: 475.00 owed
      afterLines: async (sessionId) => {
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
      },
      pay: [{ tenderId: l.f.cash, amount: '500.00' }],
    });
    // 10% of 475.00 = 47.50 (not 10% of 500.00 = 50.00)
    expect(await receiptRow(sale.receiptId)).toMatchObject({ subtotal: '500.00', discount_total: '25.00', loyalty_discount: '47.50', total: '427.50' });
  });
});

describe('T-734 S4 - earning runs inside the sale', () => {
  it('a cashier-linked card earns and spends nothing; the earn row is written in the sale transaction, so a rollback leaves no points [kills: earn after the commit]', async () => {
    const l = await loyal();
    const memberId = await member(l, 0);
    const boom = new Error('rolled back on purpose');
    const rolled = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => { await asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId, memberId }, deps)); },
      afterComplete: async () => { throw boom; },
    }).then(() => null, (e: unknown) => e);
    expect(rolled).toBe(boom);
    expect(await ledger(memberId), 'the rolled-back sale earned nothing').toEqual([]);
    const ok = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => { await asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId, memberId }, deps)); },
    });
    expect(await ledger(memberId)).toEqual([{ kind: 'earn', points: 10, reason: null }]); // floor(100000 / 10000)
    expect(await receiptRow(ok.receiptId)).toMatchObject({ loyalty_discount: '0.00', total: '1000.00' });
  });

  it('a cashier-linked card cannot spend: the reward code of a cashier-linked member is refused at apply [kills: cashier card spends]', async () => {
    const l = await loyal();
    const memberId = await member(l, 100);
    let said = '';
    await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 1 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '250.00' }],
      afterLines: async (sessionId) => {
        await asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId, memberId }, deps));
        // the member makes a code at the same table, but the card on the bill was added by the cashier
        await sql`insert into loyalty_redemptions (org_id, member_id, reward_id, reward_name, points_cost, reward_kind, reward_value, store_id, session_id, code, status, expires_at)
          select ${l.f.orgId}, ${memberId}, ${l.rewardId}, '50 pesos off', 60, 'fixed', 50, ${l.f.storeId}, ${sessionId}, 'ABCDEF', 'held', now() + interval '1 hour'`;
        said = await sentenceOf(applyOnBill(l, sessionId, 'ABCDEF'));
      },
    });
    expect(said).toBe(S.CARD_BY_CASHIER);
  });

  it('the store switch off: no earn, but the reward already on the bill is still spent [kills: earn without the switch; a discount given but the points kept]', async () => {
    const l = await loyal();
    const memberId = await member(l, 100);
    const s = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '950.00' }],
      afterLines: async (sessionId) => {
        await dinerLink(l, memberId, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, memberId, sessionId)).code);
        await asOrg(l.f.orgId, (tx) => setLoyaltyStoreSwitch(tx, l.f.admin, { storeId: l.f.storeId, enabled: false }));
      },
    });
    expect(await ledger(memberId)).toEqual([{ kind: 'adjust', points: 100, reason: 'test opening points' }, { kind: 'redeem', points: -60, reason: null }]);
    expect(await receiptRow(s.receiptId)).toMatchObject({ loyalty_discount: '50.00', total: '950.00' });
  });

  it('a sale from the tablet outbox (offline = true, queued) earns on arrival in the same transaction [kills: earn only on the online path]', async () => {
    const l = await loyal();
    const memberId = await member(l, 0);
    const s = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, offline: true, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => { await asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId, memberId }, deps)); },
    });
    expect(await ledger(memberId)).toEqual([{ kind: 'earn', points: 10, reason: null }]);
    expect((await sql<{ offline: boolean }[]>`select offline from pos_sales_receipts where id = ${s.receiptId}`)[0]!.offline).toBe(true);
  });
});

describe('T-734 S4 - the bill: remove the line, void, and the till reads', () => {
  it('removing the reward line gives the code back, frees the held points, and the bill is priced without it; the card can be taken off only when no reward is on [kills: a reward that cannot be removed]', async () => {
    const l = await loyal();
    const memberId = await member(l, 100);
    const sessionId = uuid();
    const stand = await l.f.stand();
    await asOrg(l.f.orgId, (tx) => openStand(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: AT.toISOString() }));
    await asOrg(l.f.orgId, (tx) => addLines(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, lines: [{ lineId: uuid(), menuItemId: l.f.menu.pork.itemId, variantId: l.f.menu.pork.variantId, qty: 4, addedAtDevice: AT.toISOString() }] }));
    await dinerLink(l, memberId, sessionId);
    const c = await makeCode(l, memberId, sessionId);
    let bill = await asOrg(l.f.orgId, (tx) => readLoyaltyBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId }, deps));
    expect(bill.card).toMatchObject({ linkedBy: 'diner', earnOnly: false });
    expect(bill.points, 'the till gets the balance and the rate so its own print can show the points').toMatchObject({ balance: 100, earning: true });
    expect(bill.points!.pesosPerPoint).toBeGreaterThan(0);
    expect(bill.rewards).toEqual([]);
    await applyOnBill(l, sessionId, c.code);
    bill = await asOrg(l.f.orgId, (tx) => readLoyaltyBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId }, deps));
    expect(bill.rewards).toHaveLength(1);
    const held = async () => Number((await sql<{ h: string }[]>`select coalesce(sum(points_cost), 0) h from loyalty_redemptions where member_id = ${memberId} and ((status = 'held' and expires_at > now()) or (status = 'applied' and spent_at is null))`)[0]!.h);
    expect(await held()).toBe(60);
    bill = await asOrg(l.f.orgId, (tx) => removeLoyaltyRewardFromBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId, redemptionId: bill.rewards[0]!.redemptionId }, deps));
    expect(bill.rewards).toEqual([]);
    expect(await held(), 'the held points are free again').toBe(0);
    expect(await redemption(sessionId)).toMatchObject({ status: 'released' });
    expect(await sentenceOf(applyOnBill(l, sessionId, c.code))).toBe(S.RELEASED);
    // a diner-linked card is the member's own: the cashier cannot take it off
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => removeLoyaltyCardFromBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId }, deps)))).toMatch(/linked this card in the app/);
  });

  it('T-733 phone bill: a reward on the table shows as its own line, and the phone total equals the till total [kills: a phone bill that ignores the reward]', async () => {
    const l = await loyal();
    await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${l.f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'test')`;
    await sql`update pos_stores set diner_app_enabled = true where org_id = ${l.f.orgId} and store_id = ${l.f.storeId}`;
    const memberId = await member(l, 100);
    const sessionId = uuid();
    const stand = await l.f.stand();
    await asOrg(l.f.orgId, (tx) => openStand(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: AT.toISOString() }));
    await asOrg(l.f.orgId, (tx) => addLines(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, lines: [{ lineId: uuid(), menuItemId: l.f.menu.pork.itemId, variantId: l.f.menu.pork.variantId, qty: 4, addedAtDevice: AT.toISOString() }] } as never));
    const issued = await asOrg(l.f.orgId, (tx) => issueDinerJoinCode(tx, l.f.counter, { storeId: l.f.storeId, sessionId, pairingId: null }, { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' }));
    const seat = await withDinerPrincipal(l.f.orgId, (tx) => joinTableByCode(tx, { orgId: l.f.orgId, deviceHash: 'phone-a', ipHash: 'ip' }, issued.code));
    const phone = () => withDinerPrincipal(l.f.orgId, (tx) => loadDinerBill(tx, { orgId: l.f.orgId, sessionId, participantId: seat.participantId, version: seat.version }));
    const before = await phone();
    expect(before.loyalty).toEqual([]);
    await dinerLink(l, memberId, sessionId);
    const c = await makeCode(l, memberId, sessionId);
    await applyOnBill(l, sessionId, c.code);
    const till = await asOrg(l.f.orgId, (tx) => getSessionBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId }, deps));
    const after = await phone();
    expect(after.loyalty).toEqual([{ name: '50 pesos off', amount: '50.00' }]);
    expect(after.total).toBe(String(till.pricing.total));
    expect(after.amountDue).toBe(String(till.pricing.amountDue));
    expect(Number(before.total) - Number(after.total), 'the reward comes off the total').toBe(50);
    expect(after.discountTotal, 'a reward is not a line discount').toBe(before.discountTotal);
  });

  it('voiding an UNPAID bill releases the applied code and the held points and detaches the card; nothing was spent [kills: a voided bill that keeps the points held]', async () => {
    const l = await loyal();
    const memberId = await member(l, 100);
    let sid = '';
    const stand = await l.f.stand();
    sid = uuid();
    await asOrg(l.f.orgId, (tx) => openStand(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId: sid, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: AT.toISOString() }));
    await dinerLink(l, memberId, sid);
    const c = await makeCode(l, memberId, sid);
    // an applied code needs a bill with something on it: put a line on the table through the real domain
    await asOrg(l.f.orgId, (tx) => addLines(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId: sid, lines: [{ lineId: uuid(), menuItemId: l.f.menu.pork.itemId, variantId: l.f.menu.pork.variantId, qty: 2, addedAtDevice: AT.toISOString() }] }));
    await applyOnBill(l, sid, c.code);
    expect(await redemption(sid)).toMatchObject({ status: 'applied', spent_at: null });
    await clearTable(sql, sid);
    await asOrg(l.f.orgId, (tx) => voidUnpaidSession(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId: sid, reason: 'Customer left', voidedAtDevice: AT.toISOString(), offline: false }));
    expect(await redemption(sid)).toMatchObject({ status: 'released', spent_at: null });
    expect(Number((await sql<{ n: number }[]>`select count(*)::int n from loyalty_session_links where session_id = ${sid}`)[0]!.n)).toBe(0);
    expect((await ledger(memberId)).map((r) => r.kind), 'no spend and no earn on a void').toEqual(['adjust']);
  });
});

describe('T-734 S4 - refunds of a paid loyalty bill (S0 c, d)', () => {
  async function refundOf(l: L, s: Awaited<ReturnType<typeof thousandWithReward>>, amount: string, qty: number) {
    const lines = await sql<{ id: string; qty: number; net: string }[]>`select id, qty, net::text from pos_sales_receipt_lines where receipt_id = ${s.receiptId} order by line_no`;
    const pays = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${s.receiptId} order by id`;
    return asOrg(l.f.orgId, (tx) =>
      recordRefund(tx, l.f.manager, {
        storeId: l.f.storeId, pairingId: l.f.pairingId, requestId: uuid(), receiptId: s.receiptId,
        lines: [{ receiptLineId: lines[0]!.id, qty }], payments: [{ paymentId: pays[0]!.id, amount }], reason: 'Customer returned it',
      }),
    );
  }

  it('a FULL refund gives back 950.00 (what was paid, never the 4910 part), returns the 60 redeemed points and takes back the 9 earned [kills: a refund of 1,000.00; points not returned]', async () => {
    const l = await loyal();
    const s = await thousandWithReward(l);
    const r = await refundOf(l, s, '950.00', 4);
    expect(r.total).toBe('950.00');
    expect((await ledger(s.memberId)).map((x) => [x.kind, x.points])).toEqual([['adjust', 100], ['redeem', -60], ['earn', 9], ['reverse_earn', -9], ['return_redeem', 60]]);
    expect(await balance(s.memberId)).toBe(100);
    expect(await redemption(s.sessionId)).toMatchObject({ status: 'released' });
  });

  it('a PARTIAL refund takes back earned points in proportion (rounded down) and returns NOTHING [kills: a partial refund that returns the redeemed points]', async () => {
    const l = await loyal();
    const s = await thousandWithReward(l);
    const r = await refundOf(l, s, '237.50', 1); // 1 of 4 pork: (1000 - 50 share) / 4 = 237.50
    expect(r.total).toBe('237.50');
    // floor(9 x 23750 / 95000) = floor(2.25) = 2 points taken back; the 60 redeemed points stay spent
    expect((await ledger(s.memberId)).map((x) => [x.kind, x.points])).toEqual([['adjust', 100], ['redeem', -60], ['earn', 9], ['reverse_earn', -2]]);
    expect(await redemption(s.sessionId)).toMatchObject({ status: 'applied' });
  });

  it('effectiveNets shares the reward over the lines in proportion, to the centavo, so every unit refunded sums to the total paid [kills: a share that loses or invents a centavo]', () => {
    const lines = [{ id: 'a', net: '333.33' }, { id: 'b', net: '666.67' }];
    const eff = effectiveNets(lines, '50.00');
    expect([...eff.values()].reduce((x, y) => x + y, 0n)).toBe(95000n);
    expect(eff.get('a')).toBe(33333n - 1667n); // 50.00 x 333.33 / 1000.00 = 16.6665 -> 1667 centavos (largest remainder)
    expect(effectiveNets(lines, '0.00').get('a')).toBe(33333n);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Audit C1 (16 Dec): everything that changes what is on a bill takes the table lock FIRST, like the sale
// ---------------------------------------------------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const STOP = new Error('scenario finished: stop the sale here');
const tracked = (p: Promise<unknown>) => {
  let done = false;
  const safe = p.then(() => undefined, (e: unknown) => e).then((e) => { done = true; return e; });
  return { isDone: () => done, outcome: () => safe };
};
const statusOf = async (sessionId: string) => (await sql<{ status: string; spent_at: Date | null; id: string }[]>`select status, spent_at, id from loyalty_redemptions where session_id = ${sessionId}`)[0]!;

describe('T-734 audit C1 - one lock order: table, then member, then code', () => {
  it('an APPLY that arrives while the sale holds the table WAITS, then is refused (the table is paid): the code stays held, no points spent, no discount [kills: apply that does not lock the table]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let sid = '';
    let code = '';
    let attempt: ReturnType<typeof tracked> | undefined;
    let waitedWhileSaleOpen = false;
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => { sid = sessionId; await dinerLink(l, m, sessionId); code = (await makeCode(l, m, sessionId)).code; },
      afterComplete: async () => { attempt = tracked(applyOnBill(l, sid, code)); await sleep(500); waitedWhileSaleOpen = !attempt.isDone(); },
    });
    expect(waitedWhileSaleOpen, 'the apply queued behind the sale instead of racing it').toBe(true);
    const err = await attempt!.outcome();
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toBe(S.TABLE_NOT_OPEN);
    expect(await statusOf(sid)).toMatchObject({ status: 'held', spent_at: null });
    expect((await ledger(m)).map((x) => x.kind)).toEqual(['adjust', 'earn']); // earned on the paid bill, never spent
    expect(await receiptRow(sale.receiptId)).toMatchObject({ loyalty_discount: '0.00', total: '1000.00' });
  });

  it('a SALE that arrives while an apply holds the table WAITS and prices the code it applied: the discount and the spent points go together [kills: a sale that prices without the table lock]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let applied = false;
    let holder: Promise<unknown> | undefined;
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => {
        await dinerLink(l, m, sessionId);
        const c = await makeCode(l, m, sessionId);
        holder = asOrg(l.f.orgId, async (tx) => { await applyLoyaltyCodeToBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId, code: c.code }, deps); applied = true; await sleep(700); });
        while (!applied) await sleep(20); // the apply holds the table, uncommitted
      },
    });
    await holder;
    expect(await receiptRow(sale.receiptId)).toMatchObject({ loyalty_discount: '50.00', total: '950.00' });
    expect((await ledger(m)).map((x) => [x.kind, x.points])).toEqual([['adjust', 100], ['redeem', -60], ['earn', 9]]);
    expect(await statusOf(sale.sessionId)).toMatchObject({ status: 'applied' });
  });

  it('a REMOVE that arrives while the sale holds the table WAITS, then is refused: the reward the sale priced is the reward it spent [kills: remove that does not lock the table]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let sid = '';
    let redemptionId = '';
    let attempt: ReturnType<typeof tracked> | undefined;
    let waitedWhileSaleOpen = false;
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '950.00' }],
      afterLines: async (sessionId) => {
        sid = sessionId;
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
        redemptionId = (await statusOf(sessionId)).id;
      },
      afterComplete: async () => {
        attempt = tracked(asOrg(l.f.orgId, (tx) => removeLoyaltyRewardFromBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId: sid, redemptionId }, deps)));
        await sleep(500);
        waitedWhileSaleOpen = !attempt.isDone();
      },
    });
    expect(waitedWhileSaleOpen).toBe(true);
    const err = await attempt!.outcome();
    expect((err as RefusalError).userMessage).toBe(S.TABLE_NOT_OPEN);
    expect(await receiptRow(sale.receiptId)).toMatchObject({ loyalty_discount: '50.00', total: '950.00' });
    expect(await statusOf(sid)).toMatchObject({ status: 'applied' });
    expect(await statusOf(sid)).not.toMatchObject({ spent_at: null });
    expect((await ledger(m)).map((x) => [x.kind, x.points])).toEqual([['adjust', 100], ['redeem', -60], ['earn', 9]]);
  });

  it('a SALE that arrives while a remove holds the table WAITS and prices WITHOUT the reward: no discount and no points spent [kills: a sale that prices a reward the cashier is taking off]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let removed = false;
    let holder: Promise<unknown> | undefined;
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => {
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
        const redemptionId = (await statusOf(sessionId)).id;
        holder = asOrg(l.f.orgId, async (tx) => { await removeLoyaltyRewardFromBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId, redemptionId }, deps); removed = true; await sleep(700); });
        while (!removed) await sleep(20);
      },
    });
    await holder;
    expect(await receiptRow(sale.receiptId)).toMatchObject({ loyalty_discount: '0.00', total: '1000.00' });
    expect(await statusOf(sale.sessionId)).toMatchObject({ status: 'released', spent_at: null });
    expect((await ledger(m)).map((x) => x.kind)).toEqual(['adjust', 'earn']);
  });

  it('an APPLY racing a VOID waits for it and is refused: the code is cancelled with the table, never left "applied" on a void table [kills: apply after void keeps points held forever]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let sid = '';
    let voided = false;
    let attempt: ReturnType<typeof tracked> | undefined;
    let holder: Promise<unknown> | undefined;
    const spent = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => {
        sid = sessionId;
        await dinerLink(l, m, sessionId);
        const c = await makeCode(l, m, sessionId);
        await clearTable(sql, sessionId);
        holder = asOrg(l.f.orgId, async (tx) => {
          await voidUnpaidSession(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, sessionId, reason: 'customer left', voidedAtDevice: AT, offline: false });
          voided = true;
          await sleep(700);
        });
        while (!voided) await sleep(20);
        attempt = tracked(applyOnBill(l, sessionId, c.code));
        await sleep(300);
        expect(attempt.isDone(), 'the apply queued behind the void').toBe(false);
        await holder;
        throw STOP;
      },
    }).then(() => null, (e: unknown) => e);
    expect(spent).toBe(STOP);
    expect(((await attempt!.outcome()) as RefusalError).userMessage).toBe(S.TABLE_NOT_OPEN);
    expect(await statusOf(sid)).toMatchObject({ status: 'cancelled' });
    // and long after the void the same refusal, with no wait
    expect(await sentenceOf(applyOnBill(l, sid, 'ABCDEF'))).toBe(S.TABLE_NOT_OPEN);
    expect(await sentenceOf(asOrg(l.f.orgId, (tx) => linkLoyaltyCard(tx, l.f.counter, { storeId: l.f.storeId, sessionId: sid, memberId: m }, deps)))).toBe(S.TABLE_NOT_OPEN);
  });

  it('settling a sale whose priced codes differ from the applied codes is refused and writes nothing (the whole sale would roll back) [kills: spend with no discount, discount with no spend]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let sid = '';
    const out = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => {
        sid = sessionId;
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
        const applied = (await statusOf(sessionId)).id;
        for (const priced of [[], [applied, uuid()], [uuid()]]) {
          const said = await sentenceOf(asOrg(l.f.orgId, (tx) => finalizeLoyaltyForSale(tx, l.f.counter, { storeId: l.f.storeId, sessionId, receiptId: uuid(), totalCentavos: 95_000, pricedRedemptionIds: priced })));
          expect(said).toMatch(/reward on this bill changed/);
        }
        throw STOP;
      },
    }).then(() => null, (e: unknown) => e);
    expect(out).toBe(STOP);
    expect(await statusOf(sid)).toMatchObject({ status: 'applied', spent_at: null });
    expect((await ledger(m)).map((x) => x.kind)).toEqual(['adjust']);
  });
});

describe('T-734 audit LOW - the bill is the cashier\'s, and the paper carries no name', () => {
  it('the kitchen (no record_sale) cannot read a bill or the loyalty bill: it would show the member, masked phone and balance [kills: store scope alone]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let sid = '';
    const out = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 1 }], deps: RATES, pay: [{ tenderId: l.f.cash, amount: '250.00' }],
      afterLines: async (sessionId) => {
        sid = sessionId;
        await dinerLink(l, m, sessionId);
        await asOrg(l.f.orgId, async (tx) => { expect((await getSessionBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId }, deps)).loyalty.card?.memberId).toBe(m); });
        await expect(asOrg(l.f.orgId, (tx) => getSessionBill(tx, l.f.kitchen, { storeId: l.f.storeId, sessionId }, deps))).rejects.toBeInstanceOf(Error);
        await expect(asOrg(l.f.orgId, (tx) => readLoyaltyBill(tx, l.f.kitchen, { storeId: l.f.storeId, sessionId }, deps))).rejects.toBeInstanceOf(Error);
        throw STOP;
      },
    }).then(() => null, (e: unknown) => e);
    expect(out).toBe(STOP);
    expect(sid).not.toBe('');
  });
});

describe('T-734 D1 (Ian, 16 Dec) - a reward and a senior/PWD discount never share a bill', () => {
  it('a code is refused on a bill that has a senior discount; the points stay free and the code stays held [kills: a reward on a senior bill, points spent for 0.00]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let said = '';
    let sid = '';
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 2 }], heads: 2, deps: RATES, discounts: [{ lineIndex: 0, kind: 'senior', qty: 1, dinerNo: 1 }], pay: [{ tenderId: l.f.cash, amount: '1000.00' }],
      afterLines: async (sessionId) => {
        sid = sessionId;
        await dinerLink(l, m, sessionId);
        said = await sentenceOf(applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code));
      },
    });
    expect(said).toBe("A reward can't be used on a senior or PWD bill.");
    expect(await statusOf(sid)).toMatchObject({ status: 'held' });
    expect(await receiptRow(sale.receiptId)).toMatchObject({ loyalty_discount: '0.00' });
    expect((await ledger(m)).map((x) => x.kind)).toEqual(['adjust', 'earn']); // no redeem row
  });

  it('a senior discount is refused on a bill that already has a reward: remove the reward first [kills: the other half of the rule]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    let said = '';
    await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 2 }], heads: 2, deps: RATES, pay: [{ tenderId: l.f.cash, amount: '450.00' }],
      afterLines: async (sessionId) => {
        await dinerLink(l, m, sessionId);
        await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code);
        const [line] = await sql<{ id: string }[]>`select id from table_session_lines where session_id = ${sessionId}`;
        said = await sentenceOf(asOrg(l.f.orgId, (tx) => addLineDiscount(tx, l.f.counter, { storeId: l.f.storeId, pairingId: l.f.pairingId, discountId: uuid(), lineId: line!.id, kind: 'senior', qty: 1, dinerNo: 1, appliedAtDevice: AT.toISOString() }, deps)));
        // taking the reward off first lets the senior discount in (and the reward cannot come back on)
        const redemptionId = (await statusOf(sessionId)).id;
        await asOrg(l.f.orgId, (tx) => removeLoyaltyRewardFromBill(tx, l.f.counter, { storeId: l.f.storeId, sessionId, redemptionId }, deps));
        throw STOP;
      },
    }).then(() => null, (e: unknown) => e);
    expect(said).toBe("This bill has a reward on it, and a reward can't be used with a senior or PWD discount. Remove the reward first.");
  });
});

describe('T-734 D2 (Ian, 16 Dec) - a reward worth more than the bill closes the table at 0.00', () => {
  it('a 2,000.00 reward on a 1,000.00 bill: no payment, receipt total 0.00, the full 60 points spent, 4910 = 1,000.00 (the bill, not the face value), and the Z adds up [kills: an unclosable table; 4910 at face value]', async () => {
    const l = await loyal({ reward: { value: '2000', pointsCost: 60 } });
    const m = await member(l, 100);
    const sale = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [],
      afterLines: async (sessionId) => { await dinerLink(l, m, sessionId); await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code); },
    });
    expect(await receiptRow(sale.receiptId)).toEqual({ subtotal: '1000.00', discount_total: '0.00', loyalty_discount: '1000.00', total: '0.00' });
    expect(await sql`select id from pos_sales_receipt_payments where receipt_id = ${sale.receiptId}`).toHaveLength(0);
    expect((await ledger(m)).map((x) => [x.kind, x.points])).toEqual([['adjust', 100], ['redeem', -60]]); // all 60 points spent; 0.00 paid earns nothing
    await close(l.f, CLOSE_AT, await pinOf(l.f, l.f.managerId));
    const [day] = await salesDaysOf(l.f);
    const res = await asOrg(l.f.orgId, (tx) => verifySalesDay(tx, l.f.manager, day!.id));
    expect((await journalLines(res.journalEntryId)).map((x) => [x.code, x.debit, x.credit])).toEqual([['4150', '0.00', '1000.00'], ['4910', '1000.00', '0.00']]);
    const z = (await sql<{ loyalty_discount: string; gross_total: string }[]>`select loyalty_discount::text, gross_total::text from pos_day_closes where id = (select pos_day_close_id from sales_days where id = ${day!.id})`)[0]!;
    expect(z).toEqual({ loyalty_discount: '1000.00', gross_total: '0.00' });
  });

  it('a payment is still required when something is left to pay: a 50.00 reward on 1,000.00 with no payment is refused [kills: dropping the payment rule for every sale]', async () => {
    const l = await loyal();
    const m = await member(l, 100);
    const out = await sell(l.f, {
      at: AT, items: [{ item: l.f.menu.pork, qty: 4 }], deps: RATES, pay: [],
      afterLines: async (sessionId) => { await dinerLink(l, m, sessionId); await applyOnBill(l, sessionId, (await makeCode(l, m, sessionId)).code); },
    }).then(() => null, (e: unknown) => e);
    expect(out).toBeInstanceOf(RefusalError);
    expect((out as RefusalError).userMessage).toMatch(/Take between 1 and 20 payments/);
  });
});
