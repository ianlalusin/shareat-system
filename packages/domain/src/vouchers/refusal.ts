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
} as const;
