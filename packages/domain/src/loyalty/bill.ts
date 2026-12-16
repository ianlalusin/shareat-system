/**
 * T-734 S4 - the loyalty side of ONE bill, for the till: the card linked to the table and the rewards applied to it (read), taking a reward or the card back off an unpaid bill (write),
 * and what a saved receipt shows (the reward line, the points earned, the balance after). docs/tasks/734-loyalty-c8.md S4, S0 (d), v1 void-session.ts:158-164.
 *
 * No money rule lives here: the reward's value is priced by `priceSession` (the one arithmetic function), the points move in settle.ts. The code text is never returned or audited.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, loyaltyRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { maskPhone } from './codes';
import { LOYALTY_SENTENCES as S } from './refusal';
import { lockOpenTable } from './redeem';
import { loyaltyOnAtStore, readLoyaltyRules } from './rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (raw: unknown, what: string): string => {
  if (typeof raw !== 'string' || !UUID.test(raw)) throw refuse(`loyalty: ${what} is not an id`, `${what} is not valid.`);
  return raw.toLowerCase();
};

export interface LoyaltyBillCard {
  readonly memberId: string;
  readonly name: string;
  /** Always masked at the till. */
  readonly maskedPhone: string;
  readonly linkedBy: 'diner' | 'cashier';
  /** A card the cashier added earns points only; it cannot spend (F15). */
  readonly earnOnly: boolean;
}
export interface LoyaltyBillReward {
  readonly redemptionId: string;
  readonly rewardName: string;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  readonly value: string;
  /** What this reward takes off the bill now, centavos-exact pesos text ('50.00'), from the one pricing function. */
  readonly amount: string;
}
/** What the till needs to print the points on its own receipt before the server has seen the sale: the card's ledger balance now (held codes are not yet taken off it), the earn rate, and whether the store earns at all. */
export interface LoyaltyBillPoints {
  readonly balance: number;
  readonly pesosPerPoint: number;
  readonly earning: boolean;
}
export interface LoyaltyBill {
  readonly card: LoyaltyBillCard | null;
  readonly rewards: LoyaltyBillReward[];
  /** null without a linked card. */
  readonly points: LoyaltyBillPoints | null;
}

/** The card and the rewards on a table, as the till's bill shows them. `priced.loyalty` is the pricing function's own answer for the same rows (the amounts are never recomputed here). */
export async function loyaltyBillOf(tx: Tx, orgId: string, sessionId: string, priced: { loyalty: readonly { redemptionId: string; amount: string }[] }, storeId?: string): Promise<LoyaltyBill> {
  const link = await loyaltyRepo.getLinkOfSession(tx, orgId, sessionId);
  const applied = await loyaltyRepo.appliedOfSession(tx, orgId, sessionId);
  if (!link && applied.length === 0) return { card: null, rewards: [], points: null };
  const amountOf = new Map(priced.loyalty.map((l) => [l.redemptionId, String(l.amount)]));
  let card: LoyaltyBillCard | null = null;
  if (link) {
    const m = await loyaltyRepo.getMember(tx, orgId, link.memberId);
    if (m) card = { memberId: m.id, name: m.displayName, maskedPhone: maskPhone(m.phone), linkedBy: link.linkedBy, earnOnly: link.linkedBy !== 'diner' };
  }
  let points: LoyaltyBillPoints | null = null;
  if (card) {
    const rules = await readLoyaltyRules(tx, orgId);
    points = { balance: await loyaltyRepo.balanceOf(tx, orgId, card.memberId), pesosPerPoint: rules.pesosPerPoint, earning: storeId ? await loyaltyOnAtStore(tx, orgId, storeId, rules) : false };
  }
  return {
    card,
    points,
    rewards: applied.map((r) => ({ redemptionId: r.id, rewardName: r.rewardName, pointsCost: r.pointsCost, kind: r.rewardKind, value: r.rewardValue, amount: amountOf.get(r.id) ?? '0.00' })),
  };
}

/**
 * The cashier takes a reward off an UNPAID bill: the code is released (it cannot be used again; the member makes a new one) and the held points are free at once. Nothing was spent.
 * Needs `record_sale` at the store. A paid bill never reaches here (a reward on a paid bill comes back only through a full refund).
 */
export async function removeLoyaltyReward(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; redemptionId: string }): Promise<void> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  await authorize(tx, actor, 'record_sale', { storeId });
  await lockOpenTable(tx, actor.orgId, storeId, sessionId); // audit C1: the table first, like the sale
  const r = await loyaltyRepo.getRedemption(tx, actor.orgId, id(input.redemptionId, 'The reward'), true);
  if (!r || r.sessionId !== sessionId || r.storeId !== storeId) throw refuse('loyalty: remove a reward that is not on this table', S.UNKNOWN);
  if (r.status !== 'applied' || r.spentAt !== null) throw refuse('loyalty: remove a reward that is not on the bill', 'That reward is not on this bill.');
  if (!(await loyaltyRepo.markReleased(tx, actor.orgId, r.id))) return;
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId, action: 'loyalty.sale_reversed', storeId, entityId: sessionId, before: null, after: { kind: 'line_removed', released: 1, redemptionId: r.id }, source: 'pos' });
}

/** The cashier takes the card off an unpaid bill (a wrong member was linked). Refused while a reward of that member's is on the bill: take the reward off first. */
export async function removeLoyaltyCard(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }): Promise<void> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  await authorize(tx, actor, 'record_sale', { storeId });
  await lockOpenTable(tx, actor.orgId, storeId, sessionId); // audit C1: the table first, like the sale
  const link = await loyaltyRepo.getLinkOfSession(tx, actor.orgId, sessionId, true);
  if (!link) return;
  if (link.linkedBy !== 'cashier') throw refuse('loyalty: remove the diner own card', 'The member linked this card in the app. Only a card the cashier added can be taken off here.');
  if ((await loyaltyRepo.appliedOfSession(tx, actor.orgId, sessionId)).length > 0) throw refuse('loyalty: card has a reward on the bill', 'Take the reward off the bill first.');
  await loyaltyRepo.deleteLink(tx, actor.orgId, sessionId);
  await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId, action: 'loyalty.sale_reversed', storeId, entityId: sessionId, before: null, after: { kind: 'card_removed', cardDetached: true, memberId: link.memberId }, source: 'pos' });
}

export interface LoyaltyReceipt {
  /** Masked (audit LOW): a receipt is handed over and photographed; it never carries the member's name. */
  readonly maskedPhone: string;
  readonly rewards: { name: string; pointsCost: number }[];
  readonly pointsSpent: number;
  readonly pointsEarned: number;
  /** The balance right after THIS sale (never today's), null when the sale moved no points. */
  readonly balanceAfter: number | null;
}

/** What a saved receipt shows of loyalty: the member, the rewards used, the points earned and the balance after. null when the sale had no card and no reward. */
export async function loyaltyOfReceipt(tx: Tx, orgId: string, receiptId: string): Promise<LoyaltyReceipt | null> {
  const spent = await loyaltyRepo.redemptionsOfReceipt(tx, orgId, receiptId);
  const earn = await loyaltyRepo.earnRowForReceipt(tx, orgId, receiptId);
  const memberId = spent[0]?.memberId ?? earn?.memberId ?? null;
  if (!memberId) return null;
  const m = await loyaltyRepo.getMember(tx, orgId, memberId);
  if (!m) return null;
  return {
    maskedPhone: maskPhone(m.phone),
    rewards: spent.map((r) => ({ name: r.rewardName, pointsCost: r.pointsCost })),
    pointsSpent: spent.reduce((a, r) => a + r.pointsCost, 0),
    pointsEarned: earn?.points ?? 0,
    balanceAfter: await loyaltyRepo.balanceAfterReceipt(tx, orgId, memberId, receiptId),
  };
}
