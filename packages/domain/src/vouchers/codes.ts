/**
 * T-729 - the voucher code and its expiry, pure (no database). Spec rulings 3 and 4.
 *
 * A code is 8 characters from an alphabet with no 0/O/1/I/L, crypto-random (`randomInt`), unique per organisation (the database holds that). The QR carries the code text only: a USB
 * scanner types it like a keyboard. A voucher is EXPIRED when it is active and `now > expires_at`; expiry is never stored.
 */
import { randomInt } from 'node:crypto';

export const VOUCHER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const VOUCHER_CODE_LENGTH = 8;
export const VOUCHER_CODE_SHAPE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
export const VOUCHER_BATCH_MAX = 500;

export function newVoucherCode(): string {
  let out = '';
  for (let i = 0; i < VOUCHER_CODE_LENGTH; i++) out += VOUCHER_CODE_ALPHABET[randomInt(VOUCHER_CODE_ALPHABET.length)];
  return out;
}

/** What a person (or a scanner) typed, made comparable: upper case, with spaces and dashes removed. May still be the wrong shape. */
export function cleanVoucherCode(raw: unknown): string {
  return typeof raw === 'string' ? raw.toUpperCase().replace(/[\s-]+/g, '') : '';
}

export type VoucherStatus = 'active' | 'used' | 'cancelled';
// Expiry is derived in SQL (vouchers repo: status = 'active' and now() > the batch's expires_at), never stored; there is no second copy of the rule here.

/** The last four characters, the only part a bill line or a log shows. */
export const codeTail = (code: string): string => code.slice(-4);
