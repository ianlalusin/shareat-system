/**
 * T-716 - `platform_paid` is set by the channel settlement, never by a person. Ian, 13 Dec 2026: "manager must not be able to do it it must be automatically
 * marked as paid from channel settlement". `resolveOrderWastage` and `recordOrderWastage` refuse `platform_paid`; this is the only code that writes it.
 *
 * ⛔ NOT exported from the package barrel and not callable from `apps/` (guard: `tests/unit/t716-platform-paid-only-by-settlement.test.ts`). The callers are
 * `settlement-intake/approve.ts` (resolve), `wastage/orders.ts` `recordOrderWastage` (a late wastage against a settlement that is already approved) and
 * `channel-settlements` `voidChannelSettlement` (reopen), all inside the transaction of a person who is already authorized for their own action. No authorize() here.
 *
 * ## How a payout file proves it - PER ORDER, never by day totals: see `platform-match.ts` (the pure rule). This file is the writer.
 *
 * `platform_paid` posts nothing: the settlement already clears the channel receivable for the day (POSTING-PATTERNS, wastage section; nothing new posts).
 */
import { advisoryLocksRepo, auditLogRepo, channelSettlementsRepo, orderWastageRepo, settlementIntakeRepo, type OrderWastageRow, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { normaliseOrderRef } from '../settlement-intake/order-ref';
import { matchWastagesToPlatformLines, type PlatformLine, type WastageMatch } from './platform-match';

export type { PlatformLine };

const settlementRef = async (tx: Tx, orgId: string, settlementId: string): Promise<string> => {
  const settlement = await channelSettlementsRepo.getById(tx, orgId, settlementId);
  return settlement?.reference?.trim() || settlementId.slice(0, 8);
};

async function resolveOne(tx: Tx, actor: Actor, w: OrderWastageRow, settlementId: string, ref: string, m: WastageMatch): Promise<void> {
  await orderWastageRepo.resolveBySettlement(tx, { id: w.id, settlementId, resolvedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'order_wastage.resolved_by_settlement',
    storeId: w.storeId,
    entityId: w.id,
    before: { status: w.status, disposition: null },
    after: { status: 'resolved', disposition: 'platform_paid', settlementId, note: `Resolved by channel settlement ${ref}`, matchedOn: m.basis, detail: m.explanation },
    source: 'web',
  });
}

/**
 * Called once a staged day is booked as `settlementId`, in the same transaction. Resolves the channel-day's open tracked wastages the file proves paid (rules above);
 * returns the ids (empty = none). Stamps each with the settlement and the recording person, and audits it.
 */
export async function resolveWastagesBySettlement(
  tx: Tx,
  actor: Actor,
  input: { settlementId: string; storeId: string; channelId: string; businessDate: string },
): Promise<string[]> {
  const lines = await settlementIntakeRepo.platformOrderLinesBySettlement(tx, actor.orgId, [input.settlementId]);
  if (lines.length === 0) return [];
  const open = await orderWastageRepo.openForChannelDay(tx, actor.orgId, input.storeId, input.channelId, input.businessDate);
  const verdicts = matchWastagesToPlatformLines(open, lines);
  const hits = open.filter((w) => verdicts.find((v) => v.id === w.id)?.resolves);
  if (hits.length === 0) return [];
  const ref = await settlementRef(tx, actor.orgId, input.settlementId);
  for (const w of hits) await resolveOne(tx, actor, w, input.settlementId, ref, verdicts.find((v) => v.id === w.id)!);
  return hits.map((w) => w.id);
}

/**
 * T-716: a wastage recorded WITH an order reference after its channel-day's settlement is already approved. Runs the same per-order check inside the recorder's own
 * transaction (the recorder is the actor; the audit and the settlement link are the same). Only a wastage with a reference is tried: the ref-less rule needs the whole
 * day's wastages and the settlement is closed. Returns true when it was resolved.
 */
export async function resolveLateWastage(tx: Tx, actor: Actor, wastageId: string): Promise<boolean> {
  const w = await orderWastageRepo.findById(tx, actor.orgId, wastageId);
  if (!w || w.status === 'resolved' || w.typeMode !== 'tracked' || !normaliseOrderRef(w.orderRef)) return false;
  const day = await orderWastageRepo.businessDateOf(tx, actor.orgId, w.salesDayId);
  if (!day) return false;
  // same channel lock the approve and the void take, so a void cannot slip between this read and the resolve below
  await advisoryLocksRepo.lockSettlementChannel(tx, w.channelId);
  const settlement = await channelSettlementsRepo.postedSettlementFor(tx, actor.orgId, w.channelId, day);
  if (!settlement) return false;
  const lines = await settlementIntakeRepo.platformOrderLinesBySettlement(tx, actor.orgId, [settlement.id]);
  if (lines.length === 0) return false;
  const spent = await orderWastageRepo.resolvedBySettlementOf(tx, actor.orgId, settlement.id);
  // A ref-less wastage the day rule resolved spent THE compensation line without naming an order; `spent` cannot say which ref that was, so a later ref'd wastage stays open
  // (with its proposed match) rather than risk paying twice from one line.
  if (spent.some((s) => !normaliseOrderRef(s.orderRef))) return false;
  const [verdict] = matchWastagesToPlatformLines([w], lines, spent);
  if (!verdict?.resolves) return false;
  await resolveOne(tx, actor, w, settlement.id, await settlementRef(tx, actor.orgId, settlement.id), verdict);
  return true;
}

/** Called by the void of a settlement, in its transaction: the wastages it resolved go back to the status they had (open or disputed); a person's own `platform_paid` is left alone. */
export async function reopenWastagesOfVoidedSettlement(tx: Tx, actor: Actor, settlementId: string): Promise<string[]> {
  const reopened = await orderWastageRepo.reopenBySettlement(tx, actor.orgId, settlementId);
  for (const w of reopened) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'order_wastage.reopened_by_settlement_void',
      storeId: w.storeId,
      entityId: w.id,
      before: { status: 'resolved', disposition: 'platform_paid', settlementId },
      after: { status: w.status, disposition: null, voidedSettlementId: settlementId },
      source: 'web',
    });
  }
  return reopened.map((w) => w.id);
}
