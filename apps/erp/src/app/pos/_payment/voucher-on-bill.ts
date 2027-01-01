/** T-801: the percent or peso voucher on a bill, as the Voucher window shows it. The amount comes from the one pricing function; null while the bill cannot be priced. */
import { printAmount } from '@/lib/pos-print/layout';
import { toPriceCharges, toPriceLines, toPriceLoyalty, type ProjectedBill } from './bill';
import { priceBill } from './logic';

export function voucherOnBill(bill: ProjectedBill, rules: Parameters<typeof priceBill>[0]['rules'], vatRegistered: boolean): { label: string; amount: string | null } | null {
  if (!bill.voucher) return null;
  let amount: string | null = null;
  if (!bill.problem) {
    const priced = priceBill({ lines: toPriceLines(bill.lines), charges: toPriceCharges(bill.charges ?? []), loyalty: toPriceLoyalty(bill.loyalty ?? []), voucher: bill.voucher, rules, vatRegistered });
    amount = printAmount(priced.voucherDiscount);
  }
  return { label: bill.voucher.label, amount };
}
