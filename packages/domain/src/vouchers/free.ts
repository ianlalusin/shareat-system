/**
 * T-729 S1 - give a voucher back when an UNPAID bill drops its line (ruling 5). Kept apart from redeem.ts so order.ts and sale.ts can call it without an import cycle.
 *
 * A paid bill keeps the voucher `used` for ever (even if the bill is later refunded: the food was served): nothing here runs for a paid bill. The two unpaid routes are removing the
 * line and voiding the table; their owners (cancelLine in order.ts, voidUnpaidSession in sale.ts) call these inside their own transaction.
 */
import type { Actor } from '@shareat/auth';
import { vouchersRepo, type Tx } from '@shareat/db';
import { audit } from '../pos/shared';

async function auditFreed(tx: Tx, actor: Actor, freed: readonly vouchersRepo.FreedVoucher[], why: 'line_removed' | 'table_voided', at: Date, pairingId: string | null): Promise<void> {
  for (const f of freed) {
    await audit(tx, actor, 'voucher.freed', {
      storeId: f.storeId, entityId: f.voucherId, pairingId, at,
      before: { status: 'used', sessionId: f.sessionId, lineId: f.lineId }, after: { status: 'active', why },
    });
  }
}

/** The lines were removed from an UNPAID bill: any voucher redeemed on them is active again. The caller guarantees the bill is open. Returns how many were freed. */
export async function freeVouchersForLines(tx: Tx, actor: Actor, o: { lineIds: readonly string[]; pairingId: string | null; at: Date }): Promise<number> {
  const used = await vouchersRepo.usedOn(tx, actor.orgId, { lineIds: o.lineIds });
  if (used.length === 0) return 0;
  const n = await vouchersRepo.freeUsed(tx, actor.orgId, { lineIds: o.lineIds });
  await auditFreed(tx, actor, used, 'line_removed', o.at, o.pairingId);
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
