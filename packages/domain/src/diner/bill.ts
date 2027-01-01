/**
 * T-733 - the running bill on the diner's phone, read-only. docs/tasks/733-diner-status-bill-requests.md ruling 2.
 *
 * The figure is the till's: the lines, discounts and charges of the diner's OWN table are read through the diner views (the role has no grant on a bill table) and priced by `priceBill`,
 * the SAME step `getSessionBill` and `completeSale` use (`priceSession` underneath, the same rates on the same business day). Nothing is calculated here. The live-line rules (a refill is
 * never billed, a fully cancelled line is dropped, a part-cancelled one bills what is left) are `foldLiveLines`, the function the till's loader uses.
 * There is no payment, no tip and no split on the phone: the diner taps "Request bill" (T-738 S3) and the till settles it; the phone only shows the request's state.
 *
 * The two rates and the business-day start hour are the only rules the diner role may read besides customer.*; the reader below asks for exactly those (never the till's wider list, which the role cannot see).
 */
import { dinerOrdersRepo, dinerServiceRepo, type Tx } from '@shareat/db';
import { loadRuleBook } from '../business-rules/rules';
import { chargeLabel, voucherLabel } from '../pos/price';
import { priceBill } from '../pos/sale';
import { foldLiveLines, type PosDeps, type PosRules } from '../pos/shared';
import { checkDinerParticipant } from './join';
import { dinerRefusal } from './refusal';
import type { DinerAccess } from './orders';

export interface DinerBillLine {
  readonly name: string;
  readonly qty: number;
  /** "Up to N" package heads: the line covers N heads at one amount; null on an ordinary line. */
  readonly heads: number | null;
  readonly isPackage: boolean;
  readonly gross: string;
  readonly discount: string;
  readonly net: string;
}
export interface DinerBillView {
  readonly lines: readonly DinerBillLine[];
  readonly charges: readonly { readonly name: string; readonly qty: number; readonly amount: string }[];
  readonly subtotal: string;
  readonly discountTotal: string;
  /** T-801: the percent or peso voucher on the table (taken off after the discounts, before the rewards; already inside `total`). Never its code. */
  readonly voucher: { readonly label: string; readonly amount: string } | null;
  /** T-734: the loyalty rewards applied to the table (each a bill-level line, taken off AFTER the discounts above; already inside `total`). Empty when none. */
  readonly loyalty: readonly { readonly name: string; readonly amount: string }[];
  /** The goods after discounts (VAT included on a VAT store, as the till shows it). */
  readonly total: string;
  readonly vatAmount: string;
  readonly chargeTotal: string;
  /** What the table pays: total + charges. */
  readonly amountDue: string;
  readonly vatRegistered: boolean;
}

/** The rates the bill reads, from the rows the diner role may see. Fields the bill never reads are zero. */
async function dinerReadRules(tx: Tx, orgId: string, businessDate: string): Promise<PosRules> {
  const book = await loadRuleBook(tx, orgId, ['tax.vat_percent', 'pos.senior_pwd_discount_percent', 'pos.business_day_start_hour']);
  return {
    vatPercentBasisPoints: book.valueOn('tax.vat_percent', businessDate).basisPoints(),
    scPwdPercentBasisPoints: book.valueOn('pos.senior_pwd_discount_percent', businessDate).basisPoints(),
    businessDayStartHour: book.valueOn('pos.business_day_start_hour', businessDate).hour(),
    tableWarnMinutes: 0,
    saleVarianceToleranceCentavos: 0n,
    requirePinLineActions: false,
  };
}

/** The deps that make the till's pricing read through the diner's views and rules. */
export function dinerBillDeps(lastZ: string | null): PosDeps {
  return { readRules: dinerReadRules, readLastZ: async () => lastZ ?? undefined };
}

export async function loadDinerBill(tx: Tx, a: DinerAccess, deps?: PosDeps): Promise<DinerBillView> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  await checkDinerParticipant(tx, a);
  const ctx = await dinerServiceRepo.billContext(tx, a.orgId);
  if (!ctx || ctx.sessionId !== a.sessionId) throw dinerRefusal('DINER_ENDED', 'diner bill context missing after the participant check');
  const rows = await dinerServiceRepo.billLines(tx, a.orgId, a.sessionId);
  const discounts = await dinerServiceRepo.billDiscounts(tx, a.orgId, a.sessionId);
  const charges = (await dinerServiceRepo.billCharges(tx, a.orgId, a.sessionId)).filter((c) => c.status === 'active');
  const loyaltyRows = await dinerServiceRepo.billLoyalty(tx, a.orgId, a.sessionId);
  const voucher = await dinerServiceRepo.billVoucher(tx, a.orgId, a.sessionId);
  const live = foldLiveLines(rows, discounts.map((d) => ({ ...d, sessionLineId: d.sessionLineId })));
  const { priced } = await priceBill(tx, a.orgId, ctx.storeId, ctx.taxType, live, charges, deps ?? dinerBillDeps(ctx.lastZBusinessDate), undefined, loyaltyRows.map((r) => ({ redemptionId: r.id, kind: r.kind, value: r.value })), voucher);
  const byId = new Map(priced.lines.map((l) => [l.lineId, l]));
  const loyaltyById = new Map(priced.loyalty.map((l) => [l.redemptionId, l]));
  const chargeById = new Map(priced.charges.map((c) => [c.chargeId, c]));
  return {
    lines: live.map((l) => {
      const p = byId.get(l.id);
      return { name: l.name, qty: l.qty, heads: l.bundleHeads !== null && l.bundleHeads > 1 ? l.bundleHeads : null, isPackage: l.kind === 'package', gross: String(p?.gross ?? '0.00'), discount: String(p?.discountTotal ?? '0.00'), net: String(p?.net ?? '0.00') };
    }),
    charges: charges.map((c) => ({ name: chargeLabel(c.name, c.percent), qty: c.qty, amount: String(chargeById.get(c.id)?.amount ?? '0.00') })),
    subtotal: String(priced.subtotal),
    discountTotal: String(priced.discountTotal),
    voucher: voucher ? { label: voucherLabel(voucher), amount: String(priced.voucherDiscount) } : null,
    loyalty: loyaltyRows.map((r) => ({ name: r.name, amount: String(loyaltyById.get(r.id)?.amount ?? '0.00') })),
    total: String(priced.total),
    vatAmount: String(priced.vat.vatAmount),
    chargeTotal: String(priced.chargeTotal),
    amountDue: String(priced.amountDue),
    vatRegistered: ctx.taxType === 'vat',
  };
}
