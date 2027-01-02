/**
 * "Open a receipt" on /pos/receipts: the figures of one SAVED sales receipt, in the shape the receipt text is laid out from (`ReceiptView` in apps/erp pos-print), so the screen and a
 * reprint show the paper exactly as `formatReceipt` prints it. No new rule: every figure is a frozen receipt row, except the VAT split, which is the receipt's own lines through
 * `priceSession` (the function that printed it) and is left out (null: no VAT block) if that does not reproduce the stored total, rather than printing a wrong one.
 * Needs `record_sale` at the store (the same as the list it opens from). A receipt of another store answers 'gone'.
 */
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { authorize, can, type Actor } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { loyaltyRepo, posV1Repo, posV2Repo, type Tx } from '@shareat/db';
import { loyaltyOfReceipt, type LoyaltyReceipt } from '../loyalty/bill';
import { moneyVoucherOfBill } from '../vouchers/bill';
import { gone } from '../shared/refusal';
import { chargeLabel, priceSession } from './price';
import { receiptNamer } from './receipt-name';
import { standLabel } from './stand-label';
import { maskIdNumber } from './id-mask';
export { maskIdNumber };
import { audit, businessDateAndRules, requireStoreScope, uuidInput, type PosDeps } from './shared';

const pad = (n: number, w: number) => String(n).padStart(w, '0');

export interface ReceiptPaper {
  receiptNo: string;
  /** ISO text; the screen makes the Manila-time text. */
  issuedAt: string;
  tableLabel: string | null;
  heads: number | null;
  cashierName: string;
  lines: { name: string; qty: number; unitPrice: string; gross: string; net: string; discounts: { label: string; qty: number; amount: string }[] }[];
  subtotal: string;
  discountTotal: string;
  /** T-734: the loyalty rewards taken off after the line discounts ('0.00' when none); total = subtotal - discountTotal - loyaltyDiscount. */
  loyaltyDiscount: string;
  /** T-801: the money voucher taken off after the line discounts, before the rewards; null when none. total = subtotal - discountTotal - voucher - loyaltyDiscount. */
  voucher: { label: string; amount: string } | null;
  /** T-734: the member, the rewards used, the points earned and the balance after this sale; null when the sale had no card. */
  loyalty: (LoyaltyReceipt & { rewardAmounts: { name: string; amount: string }[] }) | null;
  total: string;
  charges: { name: string; qty: number; amount: string }[];
  /** total + charges; present only when there are charges. */
  amountDue: string | null;
  deposit: string | null;
  tenders: { name: string; amount: string; reference: string | null; toCheck: boolean }[];
  change: string;
  diners: { dinerNo: number; kind: 'senior' | 'pwd'; holderName: string; idNumber: string }[];
  offline: boolean;
  /** T-775: the business customer as copied at payment; null when none was taken. */
  customer?: { name: string | null; tin: string | null; address: string | null } | null;
  /** Null: the VAT block is left off (the split could not be reproduced from the saved lines). */
  vat: null | { vatableSales: string; vatExemptSales: string; vatAmount: string; vatRemovedForScPwd: string; scPwdDiscount: string; vatPercentBasisPoints: number };
}

export async function receiptPaperOf(tx: Tx, actor: Actor, input: { storeId: string; receiptId: string }, deps?: PosDeps): Promise<ReceiptPaper> {
  await requireStoreScope(tx, actor, input.storeId);
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  return loadReceiptPaper(tx, actor, input, deps);
}

/** The capabilities that may READ a receipt's paper from the office list /sales-days/receipts (the till's own `record_sale`, or the sales-day submit / verify pair). Reprint stays `record_sale` only. */
export const RECEIPT_REVIEW_CAPABILITIES = ['record_sale', 'submit_sales_day', 'verify_sales_day'] as const;

/** Read-only paper for the office (/sales-days/receipts): ANY of `RECEIPT_REVIEW_CAPABILITIES` at the store. Same figures as `receiptPaperOf`; writes nothing. */
export async function receiptPaperForReview(tx: Tx, actor: Actor, input: { storeId: string; receiptId: string }, deps?: PosDeps): Promise<ReceiptPaper> {
  await requireStoreScope(tx, actor, input.storeId);
  let allowed = false;
  for (const cap of RECEIPT_REVIEW_CAPABILITIES) if (!allowed && (await can(tx, actor, cap, { storeId: input.storeId }))) allowed = true;
  // None held: let authorize() throw its own refusal (and log the denial), exactly as receiptPaperOf does.
  if (!allowed) await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  return loadReceiptPaper(tx, actor, input, deps);
}

async function loadReceiptPaper(tx: Tx, actor: Actor, input: { storeId: string; receiptId: string }, deps?: PosDeps): Promise<ReceiptPaper> {
  const orgId = actor.orgId;
  const receipt = await posV2Repo.getSalesReceipt(tx, orgId, input.storeId, uuidInput(input.receiptId, 'The receipt'));
  if (!receipt) throw gone('pos: receipt not found', 'receipt');
  const storeCode = (await posV2Repo.getStoreCode(tx, orgId, input.storeId)) ?? '';
  const terminalNo = (await posV2Repo.getTerminalNoById(tx, orgId, receipt.terminalId)) ?? 0;
  const receiptNo = `${storeCode}-${pad(terminalNo, 2)}-${pad(receipt.terminalSeq, 6)}`;
  const lines = await posV2Repo.listReceiptLines(tx, orgId, [receipt.id]);
  const discounts = await posV2Repo.listReceiptLineDiscounts(tx, orgId, lines.map((l) => l.id));
  const charges = await posV2Repo.listReceiptCharges(tx, orgId, [receipt.id]);
  const pays = await posV2Repo.listReceiptPayments(tx, orgId, receipt.id);
  const payRows = await posV2Repo.listPaymentRowsOfReceipts(tx, orgId, [receipt.id]);
  const tenderName = new Map((await posV1Repo.listTendersByStore(tx, orgId, input.storeId)).map((t) => [t.id, t.name]));
  const session = await posV2Repo.getTableSession(tx, orgId, input.storeId, receipt.tableSessionId);
  const stand = session?.standId ? await posV2Repo.getStand(tx, orgId, input.storeId, session.standId) : undefined;
  const names = await posV2Repo.listPersonNames(tx, orgId, [receipt.cashierId]);
  const statutory = await posV2Repo.listReceiptStatutory(tx, orgId, input.storeId, receipt.id, receiptNo);
  const sessionLines = new Map((session ? await posV2Repo.listSessionLines(tx, orgId, input.storeId, session.id) : []).map((l) => [l.id, l]));
  const named = lines.map((l) => ({ name: l.name, optionValueIds: sessionLines.get(l.sessionLineId ?? '')?.optionValueIds ?? null }));
  const receiptName = await receiptNamer(tx, orgId, named); // T-805: the flavour is left off the customer's paper

  const change = payRows.reduce((a, p) => a + toCentavos(money(p.changeGiven)), 0n);
  const deposit = toCentavos(money(receipt.depositApplied));
  const chargeTotal = toCentavos(money(receipt.chargeTotal));

  // The VAT split: the saved lines through the pricing function, with the rates of the day it was sold. Kept only when it reproduces what was saved.
  let vat: ReceiptPaper['vat'] = null;
  const spentRewards = await loyaltyRepo.redemptionsOfReceipt(tx, orgId, receipt.id); // T-734: the rewards as they were when the codes were made, to reprice the receipt exactly
  let rewardAmounts: { name: string; amount: string }[] = [];
  const voucher = toCentavos(money(receipt.voucherDiscount)) > 0n ? await moneyVoucherOfBill(tx, orgId, receipt.tableSessionId) : undefined; // T-801: a paid bill keeps its voucher
  try {
    const { rules } = await businessDateAndRules(tx, orgId, input.storeId, deps, receipt.issuedAtDevice);
    const vatRegistered = (await posV2Repo.getOrgTaxType(tx, orgId)) === 'vat';
    const priced = priceSession({
      vatRegistered,
      vatPercentBasisPoints: rules.vatPercentBasisPoints,
      scPwdPercentBasisPoints: rules.scPwdPercentBasisPoints,
      ...(voucher ? { voucher: voucher.price } : {}),
      ...(spentRewards.length > 0 ? { loyalty: spentRewards.map((r) => ({ redemptionId: r.id, kind: r.rewardKind, value: r.rewardValue })) } : {}),
      lines: lines.map((l) => ({
        lineId: l.id,
        qty: l.qty,
        unitPrice: l.unitPrice,
        bundleHeads: l.sessionLineId ? (sessionLines.get(l.sessionLineId)?.bundleHeads ?? null) : null,
        discounts: discounts.filter((d) => d.receiptLineId === l.id).map((d) => ({ discountId: d.id, kind: d.kind, valueType: d.valueType, value: d.value, qty: d.qty })),
      })),
    });
    const same = (a: string, b: string) => toCentavos(money(a)) === toCentavos(money(b));
    if (same(priced.total, receipt.total) && lines.every((l, i) => same(priced.lines[i]!.net, l.net))) {
      const statutoryIds = new Set(discounts.filter((d) => d.kind === 'senior' || d.kind === 'pwd').map((d) => d.id));
      let sc = 0n;
      for (const pl of priced.lines) for (const d of pl.discounts) if (statutoryIds.has(d.discountId)) sc += toCentavos(d.discountAmount);
      rewardAmounts = priced.loyalty.map((l) => ({ name: spentRewards.find((r) => r.id === l.redemptionId)?.rewardName ?? 'Loyalty reward', amount: String(l.amount) }));
      vat = { ...priced.vat, scPwdDiscount: String(fromCentavos(sc)), vatPercentBasisPoints: Number(rules.vatPercentBasisPoints) };
    }
  } catch (err) {
    // shortcut: the tax type is today's (getOrgTaxType), not the sale date's; store it on the receipt later.
    logger.warn({ storeId: input.storeId, receiptId: receipt.id, name: err instanceof Error ? err.name : 'unknown', code: (err as { code?: unknown } | null)?.code }, 'receipt paper: the VAT split could not be rebuilt, the VAT block is left off');
    vat = null;
  }

  return {
    receiptNo,
    issuedAt: receipt.issuedAtDevice.toISOString(),
    tableLabel: stand ? standLabel(stand) : null,
    heads: session && stand ? Math.max(session.headsCashier, session.headsServer ?? 0) : null,
    cashierName: names.get(receipt.cashierId) ?? '',
    lines: lines.map((l, i) => ({
      name: receiptName(named[i]!),
      qty: l.qty,
      unitPrice: l.unitPrice,
      gross: l.gross,
      net: l.net,
      discounts: discounts.filter((d) => d.receiptLineId === l.id).map((d) => ({ label: d.label, qty: d.qty, amount: String(fromCentavos(toCentavos(money(d.vatRemoved)) + toCentavos(money(d.discountAmount)))) })),
    })),
    subtotal: receipt.subtotal,
    discountTotal: receipt.discountTotal,
    loyaltyDiscount: receipt.loyaltyDiscount,
    voucher: toCentavos(money(receipt.voucherDiscount)) > 0n ? { label: voucher?.label ?? 'Voucher', amount: receipt.voucherDiscount } : null,
    loyalty: await loyaltyOfReceipt(tx, orgId, receipt.id).then((l) => (l ? { ...l, rewardAmounts } : null)),
    total: receipt.total,
    charges: charges.map((c) => ({ name: chargeLabel(c.name, c.percent), qty: c.qty, amount: c.amount })),
    amountDue: charges.length > 0 ? String(fromCentavos(toCentavos(money(receipt.total)) + chargeTotal)) : null,
    deposit: deposit > 0n ? String(fromCentavos(deposit)) : null,
    tenders: pays.map((p) => ({ name: tenderName.get(p.tenderId) ?? 'Tender', amount: p.amount, reference: p.referenceNo, toCheck: p.toCheck })),
    change: String(fromCentavos(change)),
    diners: statutory
      .filter((s) => s.dinerNo !== null)
      .map((s) => ({ dinerNo: s.dinerNo!, kind: s.kind, holderName: s.holderName.trim(), idNumber: s.idNumber.trim() }))
      .sort((a, b) => a.dinerNo - b.dinerNo),
    offline: receipt.offline,
    customer: receipt.customerName || receipt.customerTin || receipt.customerAddress ? { name: receipt.customerName, tin: receipt.customerTin, address: receipt.customerAddress } : null,
    vat,
  };
}

/**
 * Reprint audit (BOSS): who reprinted which receipt, how many copies. `record_sale` at the receipt's own store; the print happens only after this succeeds.
 * Who and when come from the audit row itself.
 */
export async function recordReceiptReprint(tx: Tx, actor: Actor, input: { storeId: string; receiptId: string; copies: number; pairingId?: string | null }): Promise<{ receiptNo: string }> {
  await requireStoreScope(tx, actor, input.storeId);
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const orgId = actor.orgId;
  const receipt = await posV2Repo.getSalesReceipt(tx, orgId, input.storeId, uuidInput(input.receiptId, 'The receipt'));
  if (!receipt) throw gone('pos: receipt not found', 'receipt');
  const storeCode = (await posV2Repo.getStoreCode(tx, orgId, input.storeId)) ?? '';
  const terminalNo = (await posV2Repo.getTerminalNoById(tx, orgId, receipt.terminalId)) ?? 0;
  const receiptNo = `${storeCode}-${pad(terminalNo, 2)}-${pad(receipt.terminalSeq, 6)}`;
  const copies = Number.isInteger(input.copies) && input.copies >= 1 && input.copies <= 5 ? input.copies : 1;
  await audit(tx, actor, 'pos.receipt_reprinted', { storeId: input.storeId, entityId: receipt.id, pairingId: input.pairingId ?? null, at: new Date(), after: { receiptId: receipt.id, receiptNo, copies } });
  return { receiptNo };
}
