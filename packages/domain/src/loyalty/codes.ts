/**
 * T-734 - the loyalty code, the phone and the money arithmetic, pure (no database). Spec S0 answers (a)-(g), rulings 8, 12.
 *
 * A code is SIX characters from v1's alphabet (no 0, 1, I, L, O), drawn with the crypto RNG (`randomInt`, never Math.random: v1's collision fallback is a defect not to copy);
 * the database holds uniqueness among HELD codes. A voucher code (T-729) is EIGHT characters, so each dialog can tell the other's codes by length.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const LOYALTY_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LOYALTY_CODE_LENGTH = 6;
export const LOYALTY_CODE_SHAPE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
/** What T-729 vouchers look like (8 characters): refused in the loyalty dialog with a plain pointer. */
export const VOUCHER_CODE_SHAPE_LIKE = /^[A-Z0-9]{8}$/;

export function newLoyaltyCode(): string {
  let out = '';
  for (let i = 0; i < LOYALTY_CODE_LENGTH; i++) out += LOYALTY_CODE_ALPHABET[randomInt(LOYALTY_CODE_ALPHABET.length)];
  return out;
}

/** What a person (or a scanner) typed, made comparable: upper case, spaces and dashes removed. May still be the wrong shape. */
export function cleanLoyaltyCode(raw: unknown): string {
  return typeof raw === 'string' ? raw.toUpperCase().replace(/[\s-]+/g, '') : '';
}

/**
 * T-758 (audit S-09) - the CARD CODE a cashier gives a customer so they may open or claim a loyalty card on THAT phone number. Derived, never stored:
 * `HMAC-SHA256(DINER_JOIN_SECRET, "loyalty-card-code:v1:" + orgId + ":" + phone + ":" + minutes + ":" + window)` mapped onto the loyalty alphabet and cut to `length`.
 * `window = floor(now / minutes)`; a check accepts this window and the one before, so a code lives between one and two lifetimes. The phone is the `normalizePhone` form.
 */
function cardCodeOfWindow(secret: string, orgId: string, phone: string, minutes: number, length: number, window: number): string {
  const digest = createHmac('sha256', secret).update(`loyalty-card-code:v1:${orgId}:${phone}:${minutes}:${window}`).digest();
  // 16 bytes (128 bits) read as one number, then peeled base 31: the bias of a modulo over 2^128 is nil.
  let n = BigInt('0x' + digest.subarray(0, 16).toString('hex'));
  const base = BigInt(LOYALTY_CODE_ALPHABET.length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += LOYALTY_CODE_ALPHABET[Number(n % base)];
    n /= base;
  }
  return out;
}

const windowOf = (nowMs: number, minutes: number): number => Math.floor(nowMs / (minutes * 60_000));

/** The code for this phone right now. `phone` must be the `normalizePhone` form. */
export function deriveCardCode(secret: string, orgId: string, phone: string, minutes: number, length: number, nowMs: number): string {
  return cardCodeOfWindow(secret, orgId, phone, minutes, length, windowOf(nowMs, minutes));
}

/** True when `typed` is the code for this phone in the current window or the one before. Cleans the text first; compares in constant time. */
export function cardCodeMatches(secret: string, orgId: string, phone: string, minutes: number, length: number, nowMs: number, typed: unknown): boolean {
  const given = Buffer.from(cleanLoyaltyCode(typed), 'utf8');
  const w = windowOf(nowMs, minutes);
  let ok = false;
  for (const window of [w, w - 1]) {
    const want = Buffer.from(cardCodeOfWindow(secret, orgId, phone, minutes, length, window), 'utf8');
    if (given.length === want.length && timingSafeEqual(given, want)) ok = true;
  }
  return ok;
}

/** The last two characters: the only part a screen or a log may show. */
export const codeHint = (code: string): string => code.slice(-2);

// ---------------------------------------------------------------------------------------------------------------------
// Phone: +63 9XX XXX XXXX, the v1 document id
// ---------------------------------------------------------------------------------------------------------------------
/** A Philippine mobile number as `+639XXXXXXXXX`, from 09XXXXXXXXX, 9XXXXXXXXX, 639XXXXXXXXX or +639XXXXXXXXX (spaces, dashes and brackets ignored); null when it is not one. */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let d = raw.replace(/[\s().-]/g, '');
  if (!/^\+?\d+$/.test(d)) return null;
  d = d.replace(/^\+/, '');
  if (d.startsWith('63')) d = d.slice(2);
  else if (d.startsWith('0')) d = d.slice(1);
  return /^9\d{9}$/.test(d) ? `+63${d}` : null;
}

/** `+63 9•• ••• 1234`: what a screen shows when the viewer may not see the number. */
export function maskPhone(phone: string | null): string {
  if (!phone) return '';
  const d = phone.replace(/^\+63/, '');
  return d.length === 10 ? `+63 ${d[0]}•• ••• ${d.slice(6)}` : '••••';
}

// ---------------------------------------------------------------------------------------------------------------------
// Points and discounts, in whole centavos (no floats)
// ---------------------------------------------------------------------------------------------------------------------
/** Points earned by a paid bill: floor(centavos / (pesosPerPoint x 100)). 0 for a bill under one point, a refund or a zero bill (v1 rejects those; v2 just writes no row). */
export function earnPoints(billCentavos: number, pesosPerPoint: number): number {
  if (!Number.isInteger(billCentavos) || billCentavos <= 0) return 0;
  if (!Number.isInteger(pesosPerPoint) || pesosPerPoint < 1) return 0;
  return Math.floor(billCentavos / (pesosPerPoint * 100));
}

/** `'50.00'` -> 5000, `'12.5'` -> 1250. The reward's stored value text, exactly. */
export function pesosToCentavos(text: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new Error(`not a peso amount: ${text}`);
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0');
}

/**
 * The discount a reward takes off the bill, in centavos, given what is still owed after the earlier discounts (a reward is a bill-level discount stacked AFTER the others, F13).
 * Fixed: its pesos, never more than what is owed. Percent: the percent of what is owed, rounded to the centavo half-up (`tax.ts:176-186`).
 */
export function rewardDiscountCentavos(kind: 'fixed' | 'percent', value: string, remainingCentavos: number): number {
  const owed = Math.max(0, Math.trunc(remainingCentavos));
  if (kind === 'fixed') return Math.min(pesosToCentavos(value), owed);
  const hundredthsOfPercent = pesosToCentavos(value); // '10' -> 1000 (percent x 100)
  return Math.floor((owed * hundredthsOfPercent + 5_000) / 10_000);
}

/** Points to take back after a refund: floor(earned x refundedToDate / base), never more than earned, never below what was already taken back (cumulative, so repeating a refund adds nothing). */
export function takeBackTarget(earned: number, refundedToDateCentavos: number, baseCentavos: number): number {
  if (earned <= 0 || baseCentavos <= 0 || refundedToDateCentavos <= 0) return 0;
  return Math.min(earned, Math.floor((earned * Math.min(refundedToDateCentavos, baseCentavos)) / baseCentavos));
}
