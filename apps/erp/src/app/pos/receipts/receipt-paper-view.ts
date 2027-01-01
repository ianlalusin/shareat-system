/**
 * Opening a receipt: turns the saved figures (`ReceiptPaper`, from the server) into the view `formatReceipt` prints, the SAME text the tablet printed (marked REPRINT: it is a copy).
 * Nothing is computed here: figures go through as given; only the Manila-time text of the moment is made.
 */
import type { ReceiptPaper } from '@shareat/domain';
import { maskIdNumber } from '@shareat/domain/pos/id-mask';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { money } from '@shareat/core/money';
import { formatReceipt, receiptHeaderOf } from '@/lib/pos-print';
import type { PrintLayout, ReceiptView } from '@/lib/pos-print/types';
import { rateLabel } from '../_payment/logic';
import type { RefundSlipContext } from './refund-slip';

export function receiptViewFromPaper(p: ReceiptPaper, ctx: RefundSlipContext): ReceiptView {
  return {
    header: receiptHeaderOf({ name: ctx.storeName, vatRegistered: ctx.vatRegistered, identity: ctx.identity, mode: ctx.mode }),
    receiptNo: p.receiptNo,
    issuedAtLocal: formatBusinessDateTime(new Date(p.issuedAt), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', ''),
    tableLabel: p.tableLabel,
    heads: p.heads,
    cashierName: p.cashierName,
    ...(p.customer ? { customer: p.customer } : {}),
    lines: p.lines.map((l) => ({ name: l.name, qty: l.qty, unitPrice: money(l.unitPrice), gross: money(l.gross), discounts: l.discounts.map((d) => ({ label: d.label, qty: d.qty, amount: money(d.amount) })), net: money(l.net) })),
    subtotal: money(p.subtotal),
    discountTotal: money(p.discountTotal),
    ...(p.voucher ? { voucher: { label: p.voucher.label, amount: money(p.voucher.amount) } } : {}),
    ...(p.loyalty
      ? {
          loyalty: {
            rewards: (p.loyalty.rewardAmounts.length > 0 ? p.loyalty.rewardAmounts : []).map((r) => ({ name: r.name, amount: money(r.amount) })),
            maskedPhone: p.loyalty.maskedPhone,
            pointsEarned: p.loyalty.pointsEarned,
            balanceAfter: p.loyalty.balanceAfter,
          },
        }
      : {}),
    total: money(p.total),
    ...(p.charges.length > 0 && p.amountDue ? { charges: p.charges.map((c) => ({ name: c.name, qty: c.qty, amount: money(c.amount) })), amountDue: money(p.amountDue) } : {}),
    ...(p.deposit ? { deposit: money(p.deposit) } : {}),
    tenders: p.tenders.map((t) => ({ name: t.name, amount: money(t.amount), reference: t.reference, toCheck: t.toCheck })),
    change: money(p.change),
    diners: p.diners,
    footerLines: [],
    offline: p.offline,
    reprint: true,
    vat: p.vat
      ? {
          vatRegistered: ctx.vatRegistered,
          vatableSales: money(p.vat.vatableSales),
          vatExemptSales: money(p.vat.vatExemptSales),
          vatAmount: money(p.vat.vatAmount),
          vatRateLabel: rateLabel(p.vat.vatPercentBasisPoints),
          vatRemovedForScPwd: money(p.vat.vatRemovedForScPwd),
          scPwdDiscount: money(p.vat.scPwdDiscount),
        }
      : null,
  };
}

export const receiptLinesFromPaper = (p: ReceiptPaper, ctx: RefundSlipContext, layout: PrintLayout): string[] => formatReceipt(receiptViewFromPaper(p, ctx), layout);

/**
 * What the server sends to the browser: `paper` always has the senior/PWD ID numbers MASKED (last 4 only), for the screen. The full IDs travel ONLY as `printPaper`, and only to a paired tablet
 * (the print path); an unpaired browser never receives a full ID.
 */
export function splitPaper(p: ReceiptPaper, paired: boolean): { paper: ReceiptPaper; printPaper?: ReceiptPaper } {
  const paper: ReceiptPaper = { ...p, diners: p.diners.map((d) => ({ ...d, idNumber: maskIdNumber(d.idNumber) })) };
  return paired ? { paper, printPaper: p } : { paper };
}
