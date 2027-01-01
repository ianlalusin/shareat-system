/**
 * T-801 - the money voucher of ONE bill, as the pricing function takes it, and its end when the bill is paid. Kept apart from redeem.ts so sale.ts can call it without an import cycle.
 * The amount is priced by `priceSession` alone; nothing is calculated here.
 */
import type { Actor } from '@shareat/auth';
import { vouchersRepo, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { voucherLabel, type PriceVoucherInput } from '../pos/price';
import { auditFreed } from './free';
import { VOUCHER_SENTENCES as S } from './refusal';

export interface BillVoucher {
  readonly voucherId: string;
  readonly codeTail: string;
  readonly label: string;
  readonly price: PriceVoucherInput;
}

export async function moneyVoucherOfBill(tx: Tx, orgId: string, sessionId: string): Promise<BillVoucher | undefined> {
  const v = await vouchersRepo.moneyVoucherOfSession(tx, orgId, sessionId);
  if (!v) return undefined;
  const price: PriceVoucherInput = { kind: v.gives, value: v.value, maxOff: v.maxOff, minBill: v.minBill };
  return { voucherId: v.voucherId, codeTail: v.codeTail, label: voucherLabel(price), price };
}

/**
 * Inside the sale's transaction: the voucher on the bill must be exactly the one the bill was priced with, else the sale rolls back. A voucher below its minimum took nothing off (only a
 * queued offline sale gets this far) and is given back.
 */
export async function settleVoucherForSale(
  tx: Tx,
  actor: Actor,
  o: { storeId: string; sessionId: string; priced: BillVoucher | undefined; belowMinimum: boolean; pairingId: string | null; at: Date },
): Promise<void> {
  const now = await vouchersRepo.moneyVoucherOfSession(tx, actor.orgId, o.sessionId);
  if (now?.voucherId !== o.priced?.voucherId) throw refuse('voucher: differs from the priced voucher', S.CHANGED_AT_PAY);
  if (!now || !o.belowMinimum) return;
  await vouchersRepo.freeUsed(tx, actor.orgId, { voucherId: now.voucherId });
  await auditFreed(tx, actor, [{ voucherId: now.voucherId, storeId: o.storeId, sessionId: o.sessionId, lineId: null }], 'below_minimum', o.at, o.pairingId);
}
