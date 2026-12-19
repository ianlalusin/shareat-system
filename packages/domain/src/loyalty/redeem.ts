/**
 * T-734 S1 - the card on a bill and the reward code: link a card, make a code (diner), cancel it, apply it (cashier). docs/tasks/734-loyalty-c8.md rulings 7, 8, 10 and S0 (f), (g).
 *
 * HOLD, THEN SPEND. The diner makes a six-character code from a reward and the points are HELD (balance - held must cover the cost); the cashier APPLIES the code to the bill; the
 * points are SPENT when the bill is paid (settle.ts). A card the CASHIER linked earns points only: it cannot make or use a spending code (F15). The store comes from the table
 * session, never from the request. The code text is never logged or audited; audits carry ids.
 *
 * `applyRedemptionCode` returns the discount in centavos; putting it on the bill as a bill-level discount line is the POS slice (S4).
 */
import { authorize, can, type Actor } from '@shareat/auth';
import { auditLogRepo, loyaltyRepo, posV2Repo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { loadLiveLines } from '../pos/shared';
import { secretUsable } from '../diner/qr';
import { cleanLoyaltyCode, deriveCardCode, LOYALTY_CODE_SHAPE, maskPhone, newLoyaltyCode, normalizePhone, rewardDiscountCentavos, VOUCHER_CODE_SHAPE_LIKE } from './codes';
import { LOYALTY_SENTENCES as S } from './refusal';
import { requireCurrentSession, requirePasswordSet } from './members';
import { loyaltyOnAtStore, readLoyaltyRules } from './rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_ATTEMPTS = 25;

function id(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !UUID.test(raw)) throw refuse(`loyalty: ${what} is not an id`, `${what} is not valid.`);
  return raw.toLowerCase();
}

async function requireOn(tx: Tx, orgId: string, storeId: string): Promise<void> {
  if (!(await loyaltyOnAtStore(tx, orgId, storeId))) throw refuse('loyalty: off at this store', S.OFF);
}

async function requireOpenTable(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<void> {
  if (!(await loyaltyRepo.openSessionOfStore(tx, orgId, storeId, sessionId))) throw refuse('loyalty: table not open', S.TABLE_NOT_OPEN);
}

/**
 * Audit C1: the table's row is locked FIRST by everything that changes what is on a bill (link, apply, remove) - the same lock `completeSale` and `voidUnpaidSession` take, in the same
 * order (table, then member, then code). So a sale never prices one set of codes and settles another, and nothing is applied to a table that was paid or voided in between. The status is read AFTER the lock.
 */
export async function lockOpenTable(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<void> {
  const s = await posV2Repo.lockSession(tx, orgId, storeId, sessionId);
  if (!s || s.status !== 'open') throw refuse('loyalty: table not open', S.TABLE_NOT_OPEN);
}

// ---------------------------------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------------------------------
export interface MemberHit {
  readonly id: string;
  readonly name: string;
  /** Always masked for the cashier. */
  readonly maskedPhone: string;
  readonly balance: number;
}

/**
 * The cashier's lookup (F16): a query of digits and punctuation is a PHONE, anything else a name search of at least 2 characters; the card QR is the bare phone. Needs `record_sale` at
 * the store. Returns at most 8, phone masked.
 */
export async function lookupMembersForCashier(tx: Tx, actor: Actor, input: { storeId: string; query: string }): Promise<MemberHit[]> {
  const storeId = id(input.storeId, 'The store');
  await authorize(tx, actor, 'record_sale', { storeId });
  await requireOn(tx, actor.orgId, storeId);
  const q = typeof input.query === 'string' ? input.query.trim().slice(0, 80) : '';
  if (q === '') return [];
  if (/^[\d\s()+.-]+$/.test(q)) {
    const phone = normalizePhone(q);
    const m = phone ? await loyaltyRepo.findMemberByPhone(tx, actor.orgId, phone) : undefined;
    return m && m.status === 'active' ? [{ id: m.id, name: m.displayName, maskedPhone: maskPhone(m.phone), balance: await loyaltyRepo.balanceOf(tx, actor.orgId, m.id) }] : [];
  }
  if (q.length < 2) return [];
  const rows = (await loyaltyRepo.searchMembers(tx, actor.orgId, q, 8)).filter((r) => r.member.status === 'active');
  return rows.map((r) => ({ id: r.member.id, name: r.member.displayName, maskedPhone: maskPhone(r.member.phone), balance: r.balance }));
}

export interface IssuedCardCode {
  /** Shown to the cashier once, on the till. Never logged, never audited. */
  readonly code: string;
  /** What the rule says: the code is good for between one and two of these. */
  readonly minutes: number;
  /** The number matches an old v1 card with points: the dialog tells the manager to check the customer is its owner. */
  readonly parked: boolean;
}

/**
 * T-758 (audit S-09): the cashier gives a customer the CARD CODE for the phone number they typed. The code is derived (codes.ts), not stored, and works for that number only. Needs `record_sale`
 * at the store; for an OLD v1 card with points (parked, no sign-in) it also needs `approve_pos_correction` at the store (a manager, as v1 asked). Refused when the number already signs in.
 * Audited without the phone and without the code (the member's id when parked, and the flag).
 */
export async function issueLoyaltyCardCode(tx: Tx, actor: Actor, input: { storeId: string; phone: string }, deps: { secret: string | null; now?: () => number }): Promise<IssuedCardCode> {
  const storeId = id(input.storeId, 'The store');
  await authorize(tx, actor, 'record_sale', { storeId });
  await requireOn(tx, actor.orgId, storeId);
  const phone = normalizePhone(input.phone);
  if (!phone) throw refuse('loyalty: bad phone', S.PHONE_BAD);
  if (!secretUsable(deps.secret)) throw refuse('loyalty: card codes not set up', S.CARD_CODE_OFF);
  const rules = await readLoyaltyRules(tx, actor.orgId);
  const member = await loyaltyRepo.findMemberByPhone(tx, actor.orgId, phone);
  let parked = false;
  if (member) {
    const login = await loyaltyRepo.getLogin(tx, actor.orgId, member.id);
    if (login || member.source !== 'v1_legacy_unclaimed') throw refuse('loyalty: phone already has a card', S.CARD_CODE_HAS_CARD);
    parked = true;
    if (!(await can(tx, actor, 'approve_pos_correction', { storeId }))) throw refuse('loyalty: old card needs a manager', S.CARD_CODE_OLD_CARD);
  }
  const code = deriveCardCode(deps.secret, actor.orgId, phone, rules.cardCodeMinutes, rules.cardCodeLength, (deps.now ?? Date.now)());
  // The member's id when parked; with no member yet, the store the code was given at. Never the phone, never the code.
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'loyalty.card_code_issued',
    storeId,
    entityId: parked && member ? member.id : storeId,
    before: null,
    after: { parked },
    source: 'pos',
  });
  return { code, minutes: rules.cardCodeMinutes, parked };
}

async function link(tx: Tx, orgId: string, o: { storeId: string; sessionId: string; memberId: string; linkedBy: 'diner' | 'cashier'; person: string | null; auditActor: string }): Promise<void> {
  await requireOn(tx, orgId, o.storeId);
  // The cashier's link takes the table lock (audit C1). The diner's database role may not lock a table row (it has no UPDATE on table_sessions), so it only checks the table is open: a card linked
  // at that moment changes who EARNS, never the price or the points spent, which are fixed by the apply (locked) and by the sale's own read.
  if (o.linkedBy === 'cashier') await lockOpenTable(tx, orgId, o.storeId, o.sessionId);
  else await requireOpenTable(tx, orgId, o.storeId, o.sessionId);
  const m = await loyaltyRepo.getMember(tx, orgId, o.memberId);
  if (!m) throw refuse('loyalty: link a missing member', S.NO_MEMBER);
  if (m.status === 'deleted') throw refuse('loyalty: link a deleted member', S.MEMBER_GONE);
  const inserted = await loyaltyRepo.insertLink(tx, { orgId, storeId: o.storeId, sessionId: o.sessionId, memberId: m.id, linkedBy: o.linkedBy, linkedByPerson: o.person });
  if (!inserted) {
    const have = await loyaltyRepo.getLinkOfSession(tx, orgId, o.sessionId);
    if (have && have.memberId === m.id) return; // the same card again: nothing changes
    throw refuse('loyalty: table already has a card', S.ALREADY_CARD);
  }
  await auditLogRepo.append(tx, orgId, { actorPersonId: o.auditActor,
 action: 'loyalty.card_linked',
 storeId: o.storeId, entityId: o.sessionId, before: null, after: { memberId: m.id, linkedBy: o.linkedBy }, source: o.linkedBy === 'cashier' ? 'pos' : 'customer' });
}

/** The cashier links a member's card to the bill: it EARNS points but can never spend them (F15). Needs `record_sale` at the store. */
export async function linkCardByCashier(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; memberId: string }): Promise<void> {
  const storeId = id(input.storeId, 'The store');
  await authorize(tx, actor, 'record_sale', { storeId });
  await link(tx, actor.orgId, { storeId, sessionId: id(input.sessionId, 'The table'), memberId: id(input.memberId, 'The member'), linkedBy: 'cashier', person: actor.personId, auditActor: actor.personId });
}

/**
 * The diner links THEIR OWN card to the table they joined. The caller (the diner route) has already proved the phone joined this table session and is signed in as `memberId`
 * (`checkDinerParticipant` + the member cookie); this function trusts neither id beyond that and still checks the table is open at that store.
 */
export async function linkCardByDiner(tx: Tx, who: { orgId: string; memberId: string; epoch: string }, input: { storeId: string; sessionId: string }): Promise<void> {
  await requirePasswordSet(tx, who);
  const m = await loyaltyRepo.getMember(tx, who.orgId, who.memberId);
  await link(tx, who.orgId, { storeId: id(input.storeId, 'The store'), sessionId: id(input.sessionId, 'The table'), memberId: id(who.memberId, 'The member'), linkedBy: 'diner', person: null, auditActor: m?.personId ?? who.memberId });
}

// ---------------------------------------------------------------------------------------------------------------------
// The code
// ---------------------------------------------------------------------------------------------------------------------
export interface CreatedCode {
  readonly redemptionId: string;
  /** Shown to the member once, in the app. Never logged. */
  readonly code: string;
  readonly expiresAt: Date;
  readonly rewardName: string;
  readonly pointsCost: number;
}

/**
 * The diner makes a code from a reward and the points are HELD. Needs: loyalty on at the store; the table open; THIS member's card linked to the table BY THE DINER (a card the
 * cashier added cannot spend); the reward active and offered at the store; the per-visit limit and the store cap not reached; balance - held at least the cost. The code lasts
 * `loyalty.code_minutes`. The caller has authenticated the member.
 */
export async function createRedemptionCode(tx: Tx, who: { orgId: string; memberId: string; epoch: string }, input: { storeId: string; sessionId: string; rewardId: string }): Promise<CreatedCode> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  const rewardId = id(input.rewardId, 'The reward');
  await requirePasswordSet(tx, who);
  const rules = await readLoyaltyRules(tx, who.orgId);
  await requireOn(tx, who.orgId, storeId);
  await requireOpenTable(tx, who.orgId, storeId, sessionId);
  const m = await loyaltyRepo.getMember(tx, who.orgId, who.memberId, true);
  if (!m) throw refuse('loyalty: code for a missing member', S.NO_MEMBER);
  if (m.status === 'deleted') throw refuse('loyalty: code for a deleted member', S.MEMBER_GONE);
  const linked = await loyaltyRepo.getLinkOfSession(tx, who.orgId, sessionId);
  if (!linked || linked.memberId !== m.id) throw refuse('loyalty: member not linked to this table', S.CARD_NOT_LINKED);
  if (linked.linkedBy !== 'diner') throw refuse('loyalty: cashier-linked card cannot spend', S.CARD_BY_CASHIER);

  await loyaltyRepo.lockRewardClaims(tx, who.orgId, rewardId); // two members racing for the last claim under a store cap queue here, so the second counts the first
  const reward = await loyaltyRepo.getReward(tx, who.orgId, rewardId);
  if (!reward || !reward.active) throw refuse('loyalty: reward not available', S.REWARD_OFF);
  if (!(await loyaltyRepo.rewardOfferedAt(tx, who.orgId, reward.id, storeId))) throw refuse('loyalty: reward not offered at this store', S.NOT_AT_STORE);
  if ((await loyaltyRepo.countForVisit(tx, who.orgId, m.id, reward.id, sessionId)) >= reward.maxPerVisit) throw refuse('loyalty: per-visit limit', S.PER_VISIT(reward.maxPerVisit));
  if (reward.maxClaimsPerStore !== null && (await loyaltyRepo.countForStore(tx, who.orgId, reward.id, storeId)) >= reward.maxClaimsPerStore) throw refuse('loyalty: store cap', S.STORE_CAP);
  const balance = await loyaltyRepo.balanceOf(tx, who.orgId, m.id);
  const held = await loyaltyRepo.heldOf(tx, who.orgId, m.id);
  if (balance - held < reward.pointsCost) throw refuse('loyalty: not enough points', S.BALANCE(Math.max(0, balance - held), reward.pointsCost));

  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = newLoyaltyCode();
    const redemptionId = await loyaltyRepo.insertRedemption(tx, { orgId: who.orgId, memberId: m.id, reward, code, storeId, sessionId, minutes: rules.codeMinutes });
    if (redemptionId === null) continue; // collided with another held code of the organisation: draw again (the unique index is the judge, not Math.random)
    const row = (await loyaltyRepo.getRedemption(tx, who.orgId, redemptionId))!;
    await auditLogRepo.append(tx, who.orgId, {
      actorPersonId: m.personId,
 action: 'loyalty.code_created',
 storeId, entityId: redemptionId, before: null,
      after: { memberId: m.id, rewardId: reward.id, pointsCost: reward.pointsCost, sessionId }, source: 'customer',
    });
    return { redemptionId, code, expiresAt: row.expiresAt, rewardName: reward.name, pointsCost: reward.pointsCost };
  }
  throw refuse('loyalty: no free code', 'Could not make a code just now. Try again.');
}

/** The member cancels their own held code ("Cancel code"); the held points are free again at once. */
export async function cancelRedemptionCode(tx: Tx, who: { orgId: string; memberId: string; epoch: string }, input: { redemptionId: string }): Promise<void> {
  await requireCurrentSession(tx, who);
  const r = await loyaltyRepo.getRedemption(tx, who.orgId, id(input.redemptionId, 'The code'), true);
  if (!r || r.memberId !== who.memberId) throw refuse('loyalty: cancel a code that is not theirs', S.UNKNOWN);
  if (r.status === 'applied') throw refuse('loyalty: cancel an applied code', S.USED);
  if (r.status !== 'held') return; // already cancelled or released: nothing to do
  if (!(await loyaltyRepo.markCancelled(tx, who.orgId, r.id))) return;
  const m = await loyaltyRepo.getMember(tx, who.orgId, who.memberId);
  await auditLogRepo.append(tx, who.orgId, { actorPersonId: m?.personId ?? who.memberId,
 action: 'loyalty.code_cancelled',
 storeId: r.storeId, entityId: r.id, before: { status: 'held' }, after: { status: 'cancelled' }, source: 'customer' });
}

export interface AppliedCode {
  readonly redemptionId: string;
  readonly memberId: string;
  readonly rewardName: string;
  readonly pointsCost: number;
  /** What to take off the bill, in centavos, after the earlier discounts. */
  readonly discountCentavos: number;
}

/**
 * The cashier puts a code on the bill. Needs `record_sale` at the store. Judged in plain words: not a code (or a voucher code), unknown, expired (with the time), already used,
 * cancelled, made for another table, reward off or not offered here, the card linked by the cashier, per-visit and store limits, balance too low. The code row is locked, so two
 * cashiers typing it at once queue and the second reads the first's answer. `remainingCentavos` is what the bill still owes after earlier discounts (a reward stacks after them, F13).
 */
export async function applyRedemptionCode(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; code: string; remainingCentavos: number }): Promise<AppliedCode> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  await authorize(tx, actor, 'record_sale', { storeId });
  const code = cleanLoyaltyCode(input.code);
  if (code === '') throw refuse('loyalty: no code', S.NO_CODE);
  if (!LOYALTY_CODE_SHAPE.test(code)) throw refuse('loyalty: wrong shape', VOUCHER_CODE_SHAPE_LIKE.test(code) ? S.IS_VOUCHER : S.UNKNOWN);
  if (!Number.isInteger(input.remainingCentavos) || input.remainingCentavos < 0) throw refuse('loyalty: bad remaining amount', 'The bill amount is not valid.');
  await requireOn(tx, actor.orgId, storeId);
  await lockOpenTable(tx, actor.orgId, storeId, sessionId);
  // Ian, 16 Dec: a reward never goes on a bill that carries a senior or PWD discount (checked under the table lock, so a discount added at the same moment queues behind it).
  if ((await loadLiveLines(tx, actor.orgId, storeId, sessionId)).some((l) => l.discounts.some((d) => d.kind === 'senior' || d.kind === 'pwd'))) throw refuse('loyalty: reward on a senior/PWD bill', S.REWARD_ON_SENIOR_BILL);

  const r = await loyaltyRepo.findByCodeForUpdate(tx, actor.orgId, code);
  if (!r) throw refuse('loyalty: unknown code', S.UNKNOWN);
  if (r.status === 'applied') throw refuse('loyalty: already used', S.USED);
  if (r.status === 'cancelled') throw refuse('loyalty: cancelled', S.CANCELLED);
  if (r.status === 'released') throw refuse('loyalty: released', S.RELEASED);
  if (r.expired) throw refuse('loyalty: expired', S.EXPIRED(r.expiresAt));
  if (r.storeId !== storeId || r.sessionId !== sessionId) throw refuse('loyalty: code is for another table', S.OTHER_TABLE);

  const linked = await loyaltyRepo.getLinkOfSession(tx, actor.orgId, sessionId);
  if (!linked || linked.memberId !== r.memberId) throw refuse('loyalty: card not linked to this table', S.CARD_NOT_LINKED);
  if (linked.linkedBy !== 'diner') throw refuse('loyalty: cashier-linked card cannot spend', S.CARD_BY_CASHIER);
  const m = await loyaltyRepo.getMember(tx, actor.orgId, r.memberId, true);
  if (!m || m.status === 'deleted') throw refuse('loyalty: member deleted', S.MEMBER_GONE);
  const reward = await loyaltyRepo.getReward(tx, actor.orgId, r.rewardId);
  if (!reward || !reward.active) throw refuse('loyalty: reward not available', S.REWARD_OFF);
  if (!(await loyaltyRepo.rewardOfferedAt(tx, actor.orgId, reward.id, storeId))) throw refuse('loyalty: reward not offered at this store', S.NOT_AT_STORE);
  // Per visit: other APPLIED codes of this reward by this member on this table, plus this one. Store cap: held + applied at the store INCLUDES this held code, so it may equal the cap.
  const sameVisit = await loyaltyRepo.countForVisit(tx, actor.orgId, m.id, reward.id, sessionId);
  if (sameVisit > reward.maxPerVisit) throw refuse('loyalty: per-visit limit', S.PER_VISIT(reward.maxPerVisit));
  if (reward.maxClaimsPerStore !== null && (await loyaltyRepo.countForStore(tx, actor.orgId, reward.id, storeId)) > reward.maxClaimsPerStore) throw refuse('loyalty: store cap', S.STORE_CAP);
  const balance = await loyaltyRepo.balanceOf(tx, actor.orgId, m.id);
  if (balance < r.pointsCost) throw refuse('loyalty: balance too low', S.BALANCE(balance, r.pointsCost));

  // The discount is the reward AS IT WAS when the code was made (the snapshot on the code), not today's edited reward.
  const discount = rewardDiscountCentavos(r.rewardKind, r.rewardValue, input.remainingCentavos);
  if (!(await loyaltyRepo.markApplied(tx, actor.orgId, r.id, actor.personId, discount))) throw refuse('loyalty: lost the race', S.USED);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
 action: 'loyalty.code_applied',
 storeId, entityId: r.id, before: { status: 'held' },
    after: { status: 'applied', memberId: m.id, pointsCost: r.pointsCost, discountCentavos: discount, sessionId }, source: 'pos',
  });
  return { redemptionId: r.id, memberId: m.id, rewardName: r.rewardName, pointsCost: r.pointsCost, discountCentavos: discount };
}
