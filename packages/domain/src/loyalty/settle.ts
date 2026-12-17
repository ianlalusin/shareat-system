/**
 * T-734 S1 - when a bill is paid, voided or refunded: spend the applied code, earn points, give points back. docs/tasks/734-loyalty-c8.md ruling 12 and S0 answers (a)-(g).
 *
 * `finalizeLoyaltyForSale` runs inside the SALE-COMPLETION transaction (so a tablet's outbox sale earns on arrival, ruling 9). Earn posts NOTHING to the books; the reward's value is
 * the bill's discount line (4910, S4). Spend and earn are separate ledger rows so a refund can reverse either. Every function is idempotent: repeating it adds nothing.
 *
 * Earn base = what the customer actually paid (the receipt's post-discount grand total, with VAT and charges), floor(base / (loyalty.pesos_per_point x 100)). A refund takes back earned
 * points pro rata, cumulative, capped at what remains (a take-back never drives a balance below what is held; the shortfall is written on the row). Redeemed points come back on a
 * void of the unpaid bill or a FULL refund only; a partial refund returns none.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, loyaltyRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { earnPoints, takeBackTarget } from './codes';
import { loyaltyOnAtStore, readLoyaltyRules } from './rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (raw: unknown, what: string): string => {
  if (typeof raw !== 'string' || !UUID.test(raw)) throw refuse(`loyalty: ${what} is not an id`, `${what} is not valid.`);
  return raw.toLowerCase();
};
const centavos = (raw: unknown, what: string): number => {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 1_000_000_000) throw refuse(`loyalty: ${what} is not an amount`, `${what} is not valid.`);
  return raw;
};

export interface SettledSale {
  readonly memberId: string | null;
  readonly earned: number;
  readonly spent: number;
  readonly balanceAfter: number | null;
}

/**
 * Called when a bill is PAID. Spends the code(s) applied to the session, then earns on `totalCentavos` for the linked card (cashier- or diner-linked: both earn).
 * `pricedRedemptionIds` are the code ids the bill's discount was priced from; a different set throws (the sale rolls back).
 * Spending happens even if the store's switch was turned off after the code was applied (the discount is already on the bill); earning needs loyalty on at the store.
 */
export async function finalizeLoyaltyForSale(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string; receiptId: string; totalCentavos: number; pricedRedemptionIds: readonly string[] }): Promise<SettledSale> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  const receiptId = id(input.receiptId, 'The receipt');
  const total = centavos(input.totalCentavos, 'The bill total');
  await authorize(tx, actor, 'record_sale', { storeId });

  const link = await loyaltyRepo.getLinkOfSession(tx, actor.orgId, sessionId, true);
  const applied = await loyaltyRepo.appliedOfSession(tx, actor.orgId, sessionId, true);
  // Audit C1: the codes spent are EXACTLY the codes the bill was priced with. The table lock makes a difference impossible; if one ever appears, the whole sale rolls back rather than
  // spend points with no discount, or give a discount with no points spent.
  const priced = [...input.pricedRedemptionIds].sort().join(',');
  if (applied.map((r) => r.id).sort().join(',') !== priced) throw refuse('loyalty: applied codes differ from the priced codes', 'The reward on this bill changed while it was being paid. Nothing was charged. Try again.');
  if (!link && applied.length === 0) return { memberId: null, earned: 0, spent: 0, balanceAfter: null };

  let spent = 0;
  for (const r of applied) {
    if (r.spentAt !== null) continue;
    if (!(await loyaltyRepo.markSpent(tx, actor.orgId, r.id, receiptId))) continue;
    await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId: r.memberId, kind: 'redeem', points: -r.pointsCost, storeId, sessionId, receiptId, redemptionId: r.id, actorPersonId: actor.personId });
    spent += r.pointsCost;
  }

  let earned = 0;
  let memberId: string | null = link?.memberId ?? applied[0]?.memberId ?? null;
  if (link) {
    const m = await loyaltyRepo.getMember(tx, actor.orgId, link.memberId, true);
    if (m && m.status === 'active' && (await loyaltyOnAtStore(tx, actor.orgId, storeId))) {
      const rules = await readLoyaltyRules(tx, actor.orgId);
      const already = await loyaltyRepo.earnRowForReceipt(tx, actor.orgId, receiptId);
      const points = already ? 0 : earnPoints(total, rules.pesosPerPoint);
      if (points > 0) {
        await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId: m.id, kind: 'earn', points, storeId, sessionId, receiptId, actorPersonId: actor.personId });
        earned = points;
      }
    }
    memberId = link.memberId;
  }
  if (memberId && (earned > 0 || spent > 0)) await loyaltyRepo.touchActivity(tx, actor.orgId, memberId);
  const balanceAfter = memberId ? await loyaltyRepo.balanceOf(tx, actor.orgId, memberId) : null;
  if (earned > 0 || spent > 0) {
    await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.sale_settled',
 storeId, entityId: receiptId, before: null, after: { memberId, earned, spent, sessionId }, source: 'pos' });
  }
  return { memberId, earned, spent, balanceAfter };
}

/** An UNPAID bill was voided, or the code's line was taken off: the held points and the code come back, the card is detached. Needs `record_sale` at the store. Nothing was ever spent. */
export async function releaseLoyaltyForVoidedSession(tx: Tx, actor: Actor, input: { storeId: string; sessionId: string }): Promise<{ released: number }> {
  const storeId = id(input.storeId, 'The store');
  const sessionId = id(input.sessionId, 'The table');
  await authorize(tx, actor, 'record_sale', { storeId });
  let released = 0;
  for (const r of await loyaltyRepo.appliedOfSession(tx, actor.orgId, sessionId, true)) {
    if (r.spentAt !== null) continue;
    if (await loyaltyRepo.markReleased(tx, actor.orgId, r.id)) released += 1;
  }
  // A code the member made but the cashier never applied would otherwise keep its points held until it timed out: the table is gone, so cancel it now.
  for (const r of await loyaltyRepo.heldOfSession(tx, actor.orgId, sessionId, true)) {
    if (await loyaltyRepo.markCancelled(tx, actor.orgId, r.id)) released += 1;
  }
  const had = await loyaltyRepo.getLinkOfSession(tx, actor.orgId, sessionId);
  if (had) await loyaltyRepo.deleteLink(tx, actor.orgId, sessionId);
  if (released > 0 || had) {
    await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.sale_reversed',
 storeId, entityId: sessionId, before: null, after: { kind: 'void', released, cardDetached: had !== undefined }, source: 'pos' });
  }
  return { released };
}

export interface ReversedSale {
  readonly tookBack: number;
  readonly shortfall: number;
  readonly returned: number;
}

/**
 * A PAID bill was refunded. `refundedToDateCentavos` is everything refunded on the receipt SO FAR (cumulative, so a repeated call adds nothing); `receiptTotalCentavos` is what was paid.
 * Earned points are taken back pro rata (never below zero available: the shortfall goes on the row's reason); the redeemed points return only when the refund reaches the whole receipt.
 */
export async function reverseLoyaltyForRefund(tx: Tx, actor: Actor, input: { storeId: string; receiptId: string; refundedToDateCentavos: number; receiptTotalCentavos: number }): Promise<ReversedSale> {
  const storeId = id(input.storeId, 'The store');
  const receiptId = id(input.receiptId, 'The receipt');
  const refunded = centavos(input.refundedToDateCentavos, 'The refunded amount');
  const base = centavos(input.receiptTotalCentavos, 'The receipt total');
  await authorize(tx, actor, 'record_sale', { storeId });

  let tookBack = 0;
  let shortfall = 0;
  const earnRow = await loyaltyRepo.earnRowForReceipt(tx, actor.orgId, receiptId);
  if (earnRow) {
    const m = await loyaltyRepo.getMember(tx, actor.orgId, earnRow.memberId, true);
    if (m && m.status === 'active') {
      const earned = await loyaltyRepo.sumForReceipt(tx, actor.orgId, receiptId, 'earn');
      const alreadyBack = await loyaltyRepo.takenBackForReceipt(tx, actor.orgId, receiptId); // points taken PLUS shortfall already recorded, so a short take-back is never retried
      const want = Math.max(0, takeBackTarget(earned, refunded, base) - alreadyBack);
      if (want > 0) {
        const available = Math.max(0, (await loyaltyRepo.balanceOf(tx, actor.orgId, m.id)) - (await loyaltyRepo.heldOf(tx, actor.orgId, m.id)));
        tookBack = Math.min(want, available);
        shortfall = want - tookBack;
        // Written even when nothing could be taken (0 points): the row carries the shortfall, which is what stops the next call asking again.
        await loyaltyRepo.insertLedger(tx, {
          orgId: actor.orgId, memberId: m.id, kind: 'reverse_earn', points: -tookBack, storeId, receiptId, actorPersonId: actor.personId, shortfall,
          reason: shortfall > 0 ? `short by ${shortfall} points: not enough points left to take back` : null,
        });
      }
    }
  }

  let returned = 0;
  if (base > 0 && refunded >= base) {
    for (const r of await loyaltyRepo.spentOfReceipt(tx, actor.orgId, receiptId)) {
      if (!(await loyaltyRepo.markReleased(tx, actor.orgId, r.id))) continue;
      await loyaltyRepo.insertLedger(tx, { orgId: actor.orgId, memberId: r.memberId, kind: 'return_redeem', points: r.pointsCost, storeId, receiptId, redemptionId: r.id, actorPersonId: actor.personId });
      returned += r.pointsCost;
    }
  }
  if (tookBack > 0 || shortfall > 0 || returned > 0) {
    await auditLogRepo.append(tx, actor.orgId, { actorPersonId: actor.personId,
 action: 'loyalty.sale_reversed',
 storeId, entityId: receiptId, before: null, after: { kind: 'refund', tookBack, shortfall, returned }, source: 'pos' });
  }
  return { tookBack, shortfall, returned };
}
