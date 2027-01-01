/**
 * T-729 S1 - give a voucher back when an UNPAID bill drops its line (ruling 5). Kept apart from redeem.ts so order.ts and sale.ts can call it without an import cycle.
 *
 * A paid bill keeps the voucher `used` for ever (even if the bill is later refunded: the food was served): nothing here runs for a paid bill. The two unpaid routes are removing the
 * line and voiding the table; their owners (cancelLine in order.ts, voidUnpaidSession in sale.ts) call these inside their own transaction.
 */
import type { Actor } from '@shareat/auth';
import { vouchersRepo, type Tx } from '@shareat/db';
import { audit } from '../pos/shared';

export type FreedWhy = 'line_removed' | 'table_voided' | 'removed' | 'below_minimum';

export async function auditFreed(tx: Tx, actor: Actor, freed: readonly vouchersRepo.FreedVoucher[], why: FreedWhy, at: Date, pairingId: string | null): Promise<void> {
  for (const f of freed) {
    await audit(tx, actor, 'voucher.freed', {
      storeId: f.storeId, entityId: f.voucherId, pairingId, at,
      before: { status: 'used', sessionId: f.sessionId, lineId: f.lineId }, after: { status: 'active', why },
    });
  }
}

/**
 * Lines were removed from an UNPAID bill (already marked cancelled). A voucher with no line left is active again; when only its `used_line_id` line went, it moves to one that is left.
 * The caller guarantees the bill is open. Returns how many were freed.
 */
export async function freeVouchersForLines(tx: Tx, actor: Actor, o: { lineIds: readonly string[]; pairingId: string | null; at: Date }): Promise<number> {
  let n = 0;
  for (const v of await vouchersRepo.vouchersOfLines(tx, actor.orgId, o.lineIds)) {
    if (v.liveLineIds.length === 0) {
      n += await vouchersRepo.freeUsed(tx, actor.orgId, { voucherId: v.voucherId });
      await auditFreed(tx, actor, [{ voucherId: v.voucherId, storeId: v.storeId, sessionId: v.sessionId, lineId: v.usedLineId }], 'line_removed', o.at, o.pairingId);
    } else if (!v.liveLineIds.includes(v.usedLineId)) {
      await vouchersRepo.moveUsedLine(tx, actor.orgId, v.voucherId, v.liveLineIds[0]!);
    }
  }
  return n;
}

/** An UNPAID table was voided: every voucher redeemed on it is active again. */
export async function freeVouchersOfSession(tx: Tx, actor: Actor, o: { sessionId: string; pairingId: string | null; at: Date }): Promise<number> {
  const used = await vouchersRepo.usedOn(tx, actor.orgId, { sessionId: o.sessionId });
  if (used.length === 0) return 0;
  const n = await vouchersRepo.freeUsed(tx, actor.orgId, { sessionId: o.sessionId });
  await auditFreed(tx, actor, used, 'table_voided', o.at, o.pairingId);
  return n;
}
