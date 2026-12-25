'use server';

/**
 * T-734 S4 - the till's "Loyalty" button: find a member, link their card (earn only), put a reward code on the bill, take it off again. Online only: a code is checked against the one
 * shared list so it can never be spent twice. Every call is the domain's (`record_sale` at the store FIRST, every rule and sentence there); nothing is decided here. A refusal comes
 * back as a RESULT, never a thrown error. Each answer carries the table's loyalty bill as it stands, so the dialog shows the new line at once; the tablets' bills follow at their next state read.
 * The code the cashier types is never echoed back and never logged.
 */
import { applyLoyaltyCodeToBill, findLoyaltyMembers, issueCardCodeAtTill, t760RateLimiters, linkLoyaltyCard, readLoyaltyBill, removeLoyaltyCardFromBill, removeLoyaltyRewardFromBill, type IssuedCardCode, type LoyaltyBill, type MemberHit } from '@shareat/domain';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { withOrgPrincipal } from '../../expenses/lib';
import { actionStore } from '../_shell/action-store';

const ROUTE = '/pos';
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export type LoyaltyBillResult = { ok: true; bill: LoyaltyBill } | { ok: false; error: string };
export type CardCodeResult = { ok: true; code: IssuedCardCode } | { ok: false; error: string };
export type FindMembersResult = { ok: true; members: MemberHit[] } | { ok: false; error: string };

export async function readLoyaltyBillAction(input: { storeId: string; sessionId: string }): Promise<LoyaltyBillResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, bill: await withOrgPrincipal(actor.orgId, (tx) => readLoyaltyBill(tx, actor, { storeId: store.storeId, sessionId: text(input?.sessionId) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'readLoyaltyBillAction') };
  }
}

export async function findLoyaltyMembersAction(input: { storeId: string; query: string }): Promise<FindMembersResult> {
  const actor = await requireActor(ROUTE);
  // T-760 S-22: 30 look-ups a minute per signed-in person (a search is how a member's name and masked phone are read, so it is bounded like a sign-in try).
  if (!t760RateLimiters().memberLookup.allow(actor.personId)) return { ok: false, error: 'Too many searches. Wait a minute.' };
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, members: await withOrgPrincipal(actor.orgId, (tx) => findLoyaltyMembers(tx, actor, { storeId: store.storeId, query: text(input?.query) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'findLoyaltyMembersAction') };
  }
}

export async function linkLoyaltyCardAction(input: { storeId: string; sessionId: string; memberId: string }): Promise<LoyaltyBillResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, bill: await withOrgPrincipal(actor.orgId, (tx) => linkLoyaltyCard(tx, actor, { storeId: store.storeId, sessionId: text(input?.sessionId), memberId: text(input?.memberId) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'linkLoyaltyCardAction') };
  }
}

export async function applyLoyaltyCodeAction(input: { storeId: string; sessionId: string; code: string }): Promise<LoyaltyBillResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, bill: await withOrgPrincipal(actor.orgId, (tx) => applyLoyaltyCodeToBill(tx, actor, { storeId: store.storeId, sessionId: text(input?.sessionId), code: text(input?.code) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'applyLoyaltyCodeAction') };
  }
}

export async function removeLoyaltyRewardAction(input: { storeId: string; sessionId: string; redemptionId: string }): Promise<LoyaltyBillResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, bill: await withOrgPrincipal(actor.orgId, (tx) => removeLoyaltyRewardFromBill(tx, actor, { storeId: store.storeId, sessionId: text(input?.sessionId), redemptionId: text(input?.redemptionId) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'removeLoyaltyRewardAction') };
  }
}

export async function removeLoyaltyCardAction(input: { storeId: string; sessionId: string }): Promise<LoyaltyBillResult> {
  const actor = await requireActor(ROUTE);
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    return { ok: true, bill: await withOrgPrincipal(actor.orgId, (tx) => removeLoyaltyCardFromBill(tx, actor, { storeId: store.storeId, sessionId: text(input?.sessionId) })) };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'removeLoyaltyCardAction') };
  }
}

/**
 * T-758 (audit S-09): the card code for the phone number the customer gave at the counter. The secret is read here from the environment (the same DINER_JOIN_SECRET that signs the table QR links),
 * never in the domain. `record_sale` at the store; a manager for an old card with points. The phone and the code are never logged.
 */
export async function issueCardCodeAction(input: { storeId: string; phone: string }): Promise<CardCodeResult> {
  const actor = await requireActor(ROUTE);
  // DEF-1060: one count with the member search, so codes cannot be used to go round its limit.
  if (!t760RateLimiters().memberLookup.allow(actor.personId)) return { ok: false, error: 'Too many tries. Wait a minute.' };
  try {
    const store = await actionStore(actor, input?.storeId);
    if ('error' in store) return { ok: false, error: store.error };
    const code = await withOrgPrincipal(actor.orgId, (tx) => issueCardCodeAtTill(tx, actor, { storeId: store.storeId, phone: text(input?.phone) }, { secret: process.env.DINER_JOIN_SECRET ?? null }));
    return { ok: true, code };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'issueCardCodeAction') };
  }
}
