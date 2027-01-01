/** T-729 - every voucher refusal in plain words. None of them carries the code text. */
import { formatBusinessDateTime } from '@shareat/core/datetime';

const day = (d: Date): string => formatBusinessDateTime(d, { dateStyle: 'medium' });
const when = (d: Date): string => formatBusinessDateTime(d, { dateStyle: 'medium', timeStyle: 'short' });

export const VOUCHER_SENTENCES = {
  UNKNOWN: 'That code is not a voucher we issued. Check the code and type it again.',
  CANCELLED: 'This voucher was cancelled, so it cannot be used.',
  NOT_AT_STORE: 'This voucher is not valid at this store.',
  ITEM_NOT_ON_MENU: (item: string) => `${item} is not on this store's menu right now, so the voucher cannot be used here.`,
  ITEM_SOLD_OUT: (item: string) => `${item} is sold out today, so the voucher cannot be used. Keep the voucher and try another day.`,
  ALREADY_USED: (storeName: string | null, at: Date | null) =>
    `This voucher was already used${at ? ` on ${when(at)}` : ''}${storeName ? ` at ${storeName}` : ''}.`,
  EXPIRED: (expiresAt: Date) => `This voucher expired on ${day(expiresAt)}.`,
  NO_CODE: 'Type or scan the voucher code first.',
  NO_ITEMS: 'This voucher has no free item on it. Ask a manager to cancel it and issue a new one.',
  SENIOR_BILL: "A voucher can't be used on a senior or PWD bill.",
  SENIOR_ON_VOUCHER_BILL: "This bill has a voucher on it, and a voucher can't be used with a senior or PWD discount. Remove the voucher first.",
  ONE_PER_BILL: 'This bill already has a voucher. Remove it first.',
  BELOW_MINIMUM: (minimum: string, amount: string) => `This voucher needs a bill of at least ${minimum}. This bill is ${amount}.`,
  PAY_BELOW_MINIMUM: (minimum: string) => `This bill is below the ${minimum} minimum for its voucher. Add to the bill or remove the voucher.`,
  CHANGED_AT_PAY: 'The voucher on this bill changed while it was being paid. Nothing was charged. Try again.',
} as const;
