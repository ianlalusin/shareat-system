/**
 * T-778 WO-7b - what a website order's table tells the Pay screen: the filled row for money the diner already sent, or why Finish is off.
 * The server judges the sale (`completeSale`); this only stops the till from queueing or printing one it would refuse.
 */
import { walletUnconfirmed } from '@shareat/domain/pos/rules-leaf';
import { amountCents, type PayRow, type Tender } from './logic';

/** The `online` part of the table read. Tender, name and reference are there once the money is confirmed. */
export interface OnlinePayment {
  orderId: string;
  status: string;
  payMethod: string;
  total: string;
  tenderId?: string;
  tenderName?: string;
  reference?: string;
}

export const ONLINE_PAY_SENTENCES = {
  neverRead: 'Needs internet.',
  unconfirmed: 'Confirm the wallet payment on the Online tab first.',
  lower: 'The bill is lower than the diner paid. Put it back first, then refund the difference after the sale.',
  switchedOff: 'The confirmed payment type is switched off. Take back, then confirm another.',
} as const;

export interface OnlinePay {
  row: PayRow | null;
  /** "Paid by GCash. Reference 123." */
  line: string | null;
  problem: string | null;
}
const NOTHING: OnlinePay = { row: null, line: null, problem: null };

/** `order` undefined = an ordinary table; null = an online table whose order this tablet never read. `due` is what the payment rows must cover. */
export function onlinePay(order: OnlinePayment | null | undefined, due: string, tenders: readonly Tender[]): OnlinePay {
  if (order === undefined) return NOTHING;
  if (order === null) return { ...NOTHING, problem: ONLINE_PAY_SENTENCES.neverRead };
  if (walletUnconfirmed({ payMethod: order.payMethod, paymentConfirmed: order.tenderId !== undefined })) return { ...NOTHING, problem: ONLINE_PAY_SENTENCES.unconfirmed };
  if (order.payMethod !== 'wallet' || order.tenderId === undefined) return NOTHING;
  const problem = !tenders.some((t) => t.id === order.tenderId)
    ? ONLINE_PAY_SENTENCES.switchedOff
    : amountCents(due) < amountCents(order.total)
      ? ONLINE_PAY_SENTENCES.lower
      : null;
  return {
    row: { tenderId: order.tenderId, amount: order.total, referenceNo: order.reference ?? '' },
    line: `Paid by ${order.tenderName}. Reference ${order.reference}.`,
    problem,
  };
}
