import { describe, expect, it } from 'vitest';
import { OFFERABLE_TO_POSITIONS } from '../../src/people/position-defaults';
import { cleanVoucherCode, codeTail, newVoucherCode, voucherDisplayStatus, VOUCHER_CODE_ALPHABET, VOUCHER_CODE_LENGTH, VOUCHER_CODE_SHAPE, VOUCHER_SENTENCES } from '../../src/vouchers';

/** T-729 unit: the code generator's alphabet and length, expiry derivation, and the sentences. No database. */
describe('voucher codes', () => {
  it('the alphabet has no look-alikes (0 O 1 I) and is the 32 characters of the spec [kills: an ambiguous character]', () => {
    expect(VOUCHER_CODE_ALPHABET).toBe('ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    for (const bad of ['0', 'O', '1', 'I']) expect(VOUCHER_CODE_ALPHABET.includes(bad)).toBe(false);
  });
  it('every generated code is 8 characters of the alphabet, and 2,000 of them are all different [kills: a wrong length, a fixed seed]', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = newVoucherCode();
      expect(c).toHaveLength(VOUCHER_CODE_LENGTH);
      expect(c).toMatch(VOUCHER_CODE_SHAPE);
      seen.add(c);
    }
    expect(seen.size).toBe(2000);
  });
  it('typed codes are cleaned: lower case, spaces and dashes; a non-string is empty [kills: a scanner suffix breaking redeem]', () => {
    expect(cleanVoucherCode(' ab3d-k7mn ')).toBe('AB3DK7MN');
    expect(cleanVoucherCode(undefined)).toBe('');
    expect(codeTail('AB3DK7MN')).toBe('K7MN');
  });
});

describe('voucher expiry is derived, never stored', () => {
  const expires = new Date('2026-12-31T00:00:00Z');
  it('active after expiry reads expired; before it, active; used and cancelled keep their own word [kills: expiring a used voucher]', () => {
    expect(voucherDisplayStatus('active', expires, new Date('2027-01-01T00:00:00Z'))).toBe('expired');
    expect(voucherDisplayStatus('active', expires, new Date('2026-12-30T00:00:00Z'))).toBe('active');
    expect(voucherDisplayStatus('active', expires, new Date('2026-12-31T00:00:00Z'))).toBe('active'); // the exact instant is still inside
    expect(voucherDisplayStatus('used', expires, new Date('2027-06-01T00:00:00Z'))).toBe('used');
    expect(voucherDisplayStatus('cancelled', expires, new Date('2027-06-01T00:00:00Z'))).toBe('cancelled');
  });
});

describe('voucher sentences', () => {
  it('none of them can carry a code, and the dated ones say the date and the place [kills: a raw code in a message]', () => {
    expect(VOUCHER_SENTENCES.ALREADY_USED('Lipa', new Date('2026-12-16T05:00:00Z'))).toMatch(/already used on Dec 16, 2026.* at Lipa\.$/);
    expect(VOUCHER_SENTENCES.EXPIRED(new Date('2026-12-31T04:00:00Z'))).toBe('This voucher expired on Dec 31, 2026.');
    expect(VOUCHER_SENTENCES.UNKNOWN).not.toMatch(/[A-Z2-9]{8}/);
  });
});

describe('voucher capability reach', () => {
  it('a position can never be given manage_vouchers by default: it is owner only [kills: offering it on the Access defaults screen]', () => {
    expect(OFFERABLE_TO_POSITIONS as readonly string[]).not.toContain('manage_vouchers');
  });
});
