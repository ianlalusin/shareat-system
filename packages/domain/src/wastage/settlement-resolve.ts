/**
 * T-716 - `platform_paid` is set by the channel settlement, never by a person. Ian, 13 Dec 2026: "manager must not be able to do it it must be automatically
 * marked as paid from channel settlement". `resolveOrderWastage` and `recordOrderWastage` refuse `platform_paid`; this is the only code that writes it.
 *
 * ⛔ NOT exported from the package barrel and not callable from `apps/` (guard: `tests/unit/t716-platform-paid-only-by-settlement.test.ts`). The callers are
 * `settlement-intake/approve.ts` (resolve) and `channel-settlements` `voidChannelSettlement` (reopen), both inside the transaction of the person who is already
 * authorized for `record_ar_collection`. No authorize() here: the actor is the person recording the settlement, and `resolve_order_wastage` is not theirs to need.
 *
 * ## What a payout file can say
 * A settlement has NO per-order lines, and the Grab reader never keeps an order id. What a staged day carries is the day's order compensation: its CURRENT
 * `compensation` other lines (Grab "Compensation - Orders"). So the match is the existing `settlement-match` key (store, channel, business date) plus one
 * figure: the day's compensation must COVER the day's unresolved tracked wastages together (sum of the wastages <= compensation). Not enough = nothing is
 * resolved and the wastages stay open (partial cover is never split: a wastage has three dispositions and its allocations sum to 100, so there is no
 * "part paid"; the page shows the difference instead). Foodpanda's day carries the same line: the sum of its "Cancelled Orders (Wastage)" column (the balance paid on
 * each Customer-Refund=Y order), staged as a `compensation` line booked as nothing (stage.ts). It is the net balance, after Foodpanda's own fees, so it can be below the
 * order value a wastage was recorded at; a recorded figure above it is not covered and stays open.
 *
 * `platform_paid` posts nothing: the settlement already clears the channel receivable for the day (POSTING-PATTERNS, wastage section; nothing new posts).
 */
import { auditLogRepo, channelSettlementsRepo, orderWastageRepo, settlementIntakeRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { add, compare, money, subtract, ZERO, type Money } from '@shareat/core/money';

export interface CompensationCover {
  covers: boolean;
  /** the wastages' total */
  wastageTotal: Money;
  /** compensation less wastages; negative = short */
  difference: Money;
}

/** PURE: does the day's compensation cover all of the day's unresolved wastages together? Nothing to cover, or no compensation, is never a cover. */
export function compensationCovers(wastageAmounts: readonly string[], compensation: Money): CompensationCover {
  const wastageTotal = wastageAmounts.reduce<Money>((t, a) => add(t, money(a)), ZERO);
  const difference = subtract(compensation, wastageTotal);
  return { covers: wastageAmounts.length > 0 && compare(compensation, ZERO) > 0 && compare(difference, ZERO) >= 0, wastageTotal, difference };
}

/**
 * Called once a staged day is booked as `settlementId`, in the same transaction. Resolves the channel-day's open tracked wastages `platform_paid` when the day's
 * compensation covers them; returns the ids (empty = none). Stamps each with the settlement and the recording person, and audits it.
 */
export async function resolveWastagesBySettlement(
  tx: Tx,
  actor: Actor,
  input: { settlementId: string; storeId: string; channelId: string; businessDate: string },
): Promise<string[]> {
  const compensation = money((await settlementIntakeRepo.compensationBySettlement(tx, actor.orgId, [input.settlementId])).get(input.settlementId) ?? '0');
  if (compare(compensation, ZERO) <= 0) return [];
  const open = await orderWastageRepo.openForChannelDay(tx, actor.orgId, input.storeId, input.channelId, input.businessDate);
  const cover = compensationCovers(open.map((w) => w.amount), compensation);
  if (!cover.covers) return [];
  const settlement = await channelSettlementsRepo.getById(tx, actor.orgId, input.settlementId);
  const ref = settlement?.reference?.trim() || input.settlementId.slice(0, 8);
  for (const w of open) {
    await orderWastageRepo.resolveBySettlement(tx, { id: w.id, settlementId: input.settlementId, resolvedBy: actor.personId });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'order_wastage.resolved_by_settlement',
      storeId: w.storeId,
      entityId: w.id,
      before: { status: w.status, disposition: null },
      after: { status: 'resolved', disposition: 'platform_paid', settlementId: input.settlementId, note: `Resolved by channel settlement ${ref}`, compensation, wastageTotal: cover.wastageTotal },
      source: 'web',
    });
  }
  return open.map((w) => w.id);
}

/** Called by the void of a settlement, in its transaction: the wastages it resolved go back to open (a person's own `platform_paid` is left alone). */
export async function reopenWastagesOfVoidedSettlement(tx: Tx, actor: Actor, settlementId: string): Promise<string[]> {
  const reopened = await orderWastageRepo.reopenBySettlement(tx, actor.orgId, settlementId);
  for (const w of reopened) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'order_wastage.reopened_by_settlement_void',
      storeId: w.storeId,
      entityId: w.id,
      before: { status: 'resolved', disposition: 'platform_paid', settlementId },
      after: { status: 'open', disposition: null, voidedSettlementId: settlementId },
      source: 'web',
    });
  }
  return reopened.map((w) => w.id);
}
