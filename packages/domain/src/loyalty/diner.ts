/**
 * T-734 S3 - what the DINER app reads: the member's own card (balance, held, history, live codes), the rewards offered at the table's store, and the card on the table.
 * Runs as the diner role inside `withDinerMemberPrincipal` (migration 0336), so the database itself limits every read to this member. docs/tasks/734-loyalty-c8.md S3, rulings 7, 8.
 * The code text of a LIVE hold is returned to its owner only, so the phone can keep showing it; it is never logged or audited.
 */
import { loyaltyRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { LOYALTY_SENTENCES as S } from './refusal';
import { requirePasswordSet } from './members';
import { loyaltyOnAtStore } from './rules';

/**
 * The privacy notice a diner agrees to when signing up, in plain words, with a version. Change the text -> change the version: sign-up refuses a stale version so nobody agrees to
 * words they were not shown. (The 3-year delete is the S6 job; the notice says what is planned and the job is armed by a Business rule.)
 */
export const LOYALTY_CONSENT = {
  version: '2026-12-v1',
  text: 'Shareat keeps your name and mobile number (and your email and birthday, if you give them) to run your loyalty card: to count your points, to let a cashier find your card, and to show you your history. We do not sell them. If you do not use your card for 3 years, we delete your name, number and history. You can ask a manager at any store to delete your card sooner.',
} as const;

export interface CardCode {
  readonly redemptionId: string;
  readonly rewardName: string;
  readonly pointsCost: number;
  /** held (waiting for the cashier) or applied (on the bill, not yet paid). */
  readonly status: 'held' | 'applied';
  readonly code: string;
  readonly expiresAt: Date;
}

export interface CardRewardView {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  /** Pesos (fixed) or a percent, two decimals. */
  readonly value: string;
  /** Points still needed after what is already held; 0 when the member can get a code now. */
  readonly missing: number;
}

export interface MemberCard {
  readonly name: string;
  readonly balance: number;
  readonly held: number;
  readonly available: number;
  readonly history: readonly { readonly kind: string; readonly points: number; readonly at: Date; readonly reason: string | null }[];
  readonly codes: readonly CardCode[];
  /** The table the phone joined, when it did. `link`: no card yet, this member's own card, or a card that is someone else's. */
  readonly table: null | { readonly storeId: string; readonly link: 'none' | 'mine_by_diner' | 'mine_by_cashier' | 'other'; readonly loyaltyOn: boolean };
  /** Only when the table is joined and loyalty is on at its store. */
  readonly rewards: readonly CardRewardView[];
}

export async function loadMemberCard(tx: Tx, who: { orgId: string; memberId: string; epoch: string }, at: { storeId: string; sessionId: string } | null): Promise<MemberCard> {
  const m = await loyaltyRepo.getMember(tx, who.orgId, who.memberId);
  if (!m || m.status !== 'active') throw refuse('loyalty: card of a missing member', S.MEMBER_GONE);
  await requirePasswordSet(tx, who);
  const balance = await loyaltyRepo.balanceOf(tx, who.orgId, m.id);
  const held = await loyaltyRepo.heldOf(tx, who.orgId, m.id);
  const history = (await loyaltyRepo.ledgerOfMemberForDiner(tx, who.orgId, m.id, 20)).map((r) => ({ kind: r.kind, points: r.points, at: r.createdAt, reason: r.reason }));
  const codes: CardCode[] = [];
  for (const r of await loyaltyRepo.liveOfMember(tx, who.orgId, m.id)) {
    const code = await loyaltyRepo.codeOfRedemption(tx, who.orgId, r.id);
    if (code && (r.status === 'held' || r.status === 'applied')) codes.push({ redemptionId: r.id, rewardName: r.rewardName, pointsCost: r.pointsCost, status: r.status, code, expiresAt: r.expiresAt });
  }
  let table: MemberCard['table'] = null;
  const rewards: CardRewardView[] = [];
  if (at) {
    const on = await loyaltyOnAtStore(tx, who.orgId, at.storeId);
    const link = await loyaltyRepo.getLinkOfSession(tx, who.orgId, at.sessionId);
    table = { storeId: at.storeId, loyaltyOn: on, link: !link ? 'none' : link.memberId !== m.id ? 'other' : link.linkedBy === 'diner' ? 'mine_by_diner' : 'mine_by_cashier' };
    if (on) {
      for (const rw of await loyaltyRepo.listRewards(tx, who.orgId)) {
        if (!rw.active || !(await loyaltyRepo.rewardOfferedAt(tx, who.orgId, rw.id, at.storeId))) continue;
        rewards.push({ id: rw.id, name: rw.name, description: rw.description, pointsCost: rw.pointsCost, kind: rw.kind, value: rw.value, missing: Math.max(0, rw.pointsCost - (balance - held)) });
      }
    }
  }
  return { name: m.displayName, balance, held, available: Math.max(0, balance - held), history, codes, table, rewards };
}
