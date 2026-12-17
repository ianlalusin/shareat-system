import { describe, expect, it } from 'vitest';
import { maskAccountNumber } from '../src/app/ap/lib';

/**
 * T-188's pure decision on the supplier register: what a bank account number looks like on a list.
 * (What a search searches moved into the database in T-737 S2: name, contact no., TIN. See t737-s2-list-search.test.ts.)
 */
describe('masking a bank account number for a list', () => {
  it('⭐ keeps the last four — enough to recognise, not enough to use', () => {
    expect(maskAccountNumber('1234567890')).toBe('••••••7890');
  });

  it('⚠️ never grows longer than the number it hides', () => {
    // A 40-dot mask on a 12-digit account tells a reader the number is longer than it is.
    expect(maskAccountNumber('123456789012345678901234')!.length).toBeLessThanOrEqual(12);
  });

  it('a very short number is hidden entirely, never partly revealed', () => {
    expect(maskAccountNumber('12')).toBe('••');
    expect(maskAccountNumber('1234')).toBe('••••');
  });

  it('nothing in, nothing out', () => {
    expect(maskAccountNumber(null)).toBeNull();
  });
});
