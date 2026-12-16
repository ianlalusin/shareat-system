import { describe, expect, it } from 'vitest';
import { cleanLoyaltyCode, earnPoints, LOYALTY_CODE_SHAPE, maskPhone, newLoyaltyCode, normalizePhone, pesosToCentavos, rewardDiscountCentavos, takeBackTarget } from '../../src/loyalty/codes';

describe('T-734 loyalty pure rules', () => {
  it('a code is 6 characters from the unambiguous alphabet and draws differ [kills: Math.random; a 0/O/1/I in codes]', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const c = newLoyaltyCode();
      expect(c).toMatch(LOYALTY_CODE_SHAPE);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(490);
  });
  it('typed codes are cleaned: case and spaces ignored [kills: case-sensitive codes]', () => {
    expect(cleanLoyaltyCode(' ab c-d2 e')).toBe('ABCD2E');
  });
  it('earn = floor(bill / (pesos per point)); 299.99 at 100 is 2; 1.15 stays exact [kills: rounding up; float error]', () => {
    expect(earnPoints(29_999, 100)).toBe(2);
    expect(earnPoints(30_000, 100)).toBe(3);
    expect(earnPoints(115, 1)).toBe(1);
    expect(earnPoints(0, 100)).toBe(0);
    expect(earnPoints(9_999, 100)).toBe(0);
  });
  it('pesos text becomes exact centavos [kills: float money]', () => {
    expect(pesosToCentavos('50')).toBe(5_000);
    expect(pesosToCentavos('1.15')).toBe(115);
    expect(pesosToCentavos('0.1')).toBe(10);
  });
  it('fixed reward never exceeds what is owed; percent is half-up on what is owed [kills: a negative bill; truncation]', () => {
    expect(rewardDiscountCentavos('fixed', '50', 3_000)).toBe(3_000);
    expect(rewardDiscountCentavos('fixed', '50', 10_000)).toBe(5_000);
    expect(rewardDiscountCentavos('percent', '10', 33_335)).toBe(3_334);
    expect(rewardDiscountCentavos('percent', '10', 33_334)).toBe(3_333);
  });
  it('take-back is pro rata, rounded down, never above what was earned [kills: rounding up; over-take]', () => {
    expect(takeBackTarget(9, 47_500, 95_000)).toBe(4);
    expect(takeBackTarget(9, 95_000, 95_000)).toBe(9);
    expect(takeBackTarget(9, 190_000, 95_000)).toBe(9);
    expect(takeBackTarget(9, 0, 95_000)).toBe(0);
  });
  it('phones normalise to +639XXXXXXXXX; junk is refused; the mask hides the middle [kills: duplicate identities by format]', () => {
    expect(normalizePhone('0917 123 4567')).toBe('+639171234567');
    expect(normalizePhone('+63 917-123-4567')).toBe('+639171234567');
    expect(normalizePhone('639171234567')).toBe('+639171234567');
    expect(normalizePhone('12345')).toBeNull();
    expect(maskPhone('+639171234567')).toBe('+63 9•• ••• 4567');
  });
});
