/**
 * T-734 S4 - the till's loyalty button: find a member, link their card to the open bill (earn only), put a reward code on the bill as a bill-level discount, take it off again.
 * docs/tasks/734-loyalty-c8.md S4. The rules live in loyalty/redeem.ts and loyalty/bill.ts (S1); this file only joins them to the BILL: it reads what the table still owes (so a percent
 * reward is worked out on the remaining amount, after the line discounts and any earlier reward, F13), and bumps the state version so every tablet sees the new line at its next read.
 * Every function returns the table's loyalty bill as it stands now. Online only: a code is checked against the one shared list.
 */
import { money, toCentavos } from '@shareat/core/money';
import { type Actor } from '@shareat/auth';
import { posV2Repo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { applyRedemptionCode, issueLoyaltyCardCode, linkCardByCashier, lookupMembersForCashier, type IssuedCardCode, type MemberHit } from '../loyalty/redeem';
import { loyaltyBillOf, removeLoyaltyCard, removeLoyaltyReward, type LoyaltyBill } from '../loyalty/bill';
import { LOYALTY_SENTENCES as S } from '../loyalty/refusal';
import { getSessionBill } from './sale';
import { uuidInput, type PosDeps } from './shared';

export const LOYALTY_EMPTY_BILL = 'There is nothing on this bill to take a reward off yet.';

async function fresh(tx: Tx, actor: Actor, storeId: string, sessionId: string, deps?: PosDeps): Promise<LoyaltyBill> {
  const bill = await getSessionBill(tx, actor, { storeId, sessionId }, deps);
  return loyaltyBillOf(tx, actor.orgId, sessionId, bill.pricing, storeId);
}

export async function readLoyaltyBill(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }, deps?: PosDeps): Promise<LoyaltyBill> {
  return fresh(tx, actor, input.storeId, uuidInput(input.sessionId, 'The table id'), deps);
}

/** F16: a phone, a name of at least 2 letters, or the card's QR (the bare phone). Needs `record_sale` at the store; phones come back masked. */
export function findLoyaltyMembers(tx: Tx, actor: Actor, input: { storeId: string; query: string }): Promise<MemberHit[]> {
  return lookupMembersForCashier(tx, actor, input);
}

/** T-758 (S-09): the card code for the phone number the cashier typed. `record_sale` at the store; a manager for an old card with points. The secret comes from the caller (the ERP action), never from the domain. */
export function issueCardCodeAtTill(tx: Tx, actor: Actor, input: { storeId: string; phone: string }, deps: { secret: string | null; now?: () => number }): Promise<IssuedCardCode> {
  return issueLoyaltyCardCode(tx, actor, input, deps);
}

export async function linkLoyaltyCard(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; memberId: string }, deps?: PosDeps): Promise<LoyaltyBill> {
  const sessionId = uuidInput(input.sessionId, 'The table id');
  await linkCardByCashier(tx, actor, { storeId: input.storeId, sessionId, memberId: input.memberId });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return fresh(tx, actor, input.storeId, sessionId, deps);
}

/** Puts a reward code on the bill. The discount is worked out on what the bill still owes, after the line discounts and any reward already on it. */
export async function applyLoyaltyCodeToBill(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; code: string }, deps?: PosDeps): Promise<LoyaltyBill> {
  const sessionId = uuidInput(input.sessionId, 'The table id');
  await posV2Repo.lockSession(tx, actor.orgId, input.storeId, sessionId); // audit C1: the table first, then read what it owes (a sale or a void in between would change it)
  const bill = await getSessionBill(tx, actor, { storeId: input.storeId, sessionId }, deps);
  if (bill.session.status !== 'open') throw refuse('loyalty: table not open', S.TABLE_NOT_OPEN);
  const remaining = Number(toCentavos(money(bill.pricing.total)));
  if (remaining <= 0) throw refuse('loyalty: nothing to take off', LOYALTY_EMPTY_BILL);
  await applyRedemptionCode(tx, actor, { storeId: input.storeId, sessionId, code: input.code, remainingCentavos: remaining });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return fresh(tx, actor, input.storeId, sessionId, deps);
}

export async function removeLoyaltyRewardFromBill(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; redemptionId: string }, deps?: PosDeps): Promise<LoyaltyBill> {
  const sessionId = uuidInput(input.sessionId, 'The table id');
  await removeLoyaltyReward(tx, actor, { storeId: input.storeId, sessionId, redemptionId: input.redemptionId });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return fresh(tx, actor, input.storeId, sessionId, deps);
}

export async function removeLoyaltyCardFromBill(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }, deps?: PosDeps): Promise<LoyaltyBill> {
  const sessionId = uuidInput(input.sessionId, 'The table id');
  await removeLoyaltyCard(tx, actor, { storeId: input.storeId, sessionId });
  await posV2Repo.bumpStateVersion(tx, actor.orgId, input.storeId);
  return fresh(tx, actor, input.storeId, sessionId, deps);
}
