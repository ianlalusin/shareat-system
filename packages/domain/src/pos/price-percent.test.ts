import { describe, expect, it } from 'vitest';
import { chargeLabel, percentChargeAmount, priceSession } from './price';

/** T-776: a percent store charge. Base = the goods after every discount and reward, before charges; percents never compound. */
type Snap = Parameters<typeof priceSession>[0];
type Line = Snap['lines'][number];
type Disc = Line['discounts'][number];
type Charge = NonNullable<Snap['charges']>[number];
const RATES = { vatPercentBasisPoints: 1200n, scPwdPercentBasisPoints: 2000n } as const;
const disc = (id: string, kind: Disc['kind'], qty: number, extra: Partial<Disc> = {}): Disc => ({ discountId: id, kind, valueType: 'percent', value: '0', qty, ...extra }) as Disc;
const line = (lineId: string, qty: number, unitPrice: string, discounts: Disc[] = [], bundleHeads: number | null = null): Line => ({ lineId, qty, unitPrice, bundleHeads, discounts }) as Line;
const price = (lines: Line[], charges: Charge[], extra: Partial<Snap> = {}) => priceSession({ vatRegistered: true, ...RATES, lines, charges, ...extra } as Snap);
const pct = (chargeId: string, percent: string): Charge => ({ chargeId, unitAmount: '0.00', qty: 1, percent });

describe('priceSession percent charges (T-776)', () => {
  it('goods 1,000.00, discount 100.00, 10% service charge = 90.00, due 990.00', () => {
    const r = price([line('L', 1, '1000.00', [disc('P', 'preset', 1, { value: '10' })])], [pct('C', '10.00')]);
    expect(r.total).toBe('900.00');
    expect(r.charges).toEqual([{ chargeId: 'C', amount: '90.00' }]);
    expect(r.chargeTotal).toBe('90.00');
    expect(r.amountDue).toBe('990.00');
  });

  it('a senior bill: the base is what is left after the statutory discount; VAT, lines and the senior figures do not move', () => {
    const lines = () => [line('PKG', 4, '449.00', [disc('S1', 'senior', 1)])];
    const without = price(lines(), []);
    const r = price(lines(), [pct('C', '10')]);
    expect(r.lines).toEqual(without.lines);
    expect(r.vat).toEqual(without.vat);
    expect(r.total).toBe(without.total);
    // 1796.00 - (48.11 VAT + 80.18 discount) = 1667.71; 10% = 166.771
    expect(without.total).toBe('1667.71');
    expect(r.chargeTotal).toBe('166.77');
  });

  it('a package with add-ons and a fixed discount; a loyalty reward comes off the base too', () => {
    const lines = [line('PKG', 1, '1600.00', [], 4), line('ADD', 2, '150.00', [disc('F', 'preset', 2, { valueType: 'fixed', value: '50' })])];
    expect(price(lines, [pct('C', '5')]).chargeTotal).toBe('90.00'); // (1600 + 300 - 100) x 5%
    const withReward = price(lines, [pct('C', '5')], { loyalty: [{ redemptionId: 'R', kind: 'fixed', value: '200' }] });
    expect(withReward.total).toBe('1600.00');
    expect(withReward.chargeTotal).toBe('80.00');
  });

  it('no lines, or everything discounted away: the percent charge is 0.00 and an amount charge stays whole', () => {
    expect(price([], [pct('C', '10')]).amountDue).toBe('0.00');
    const free = price([line('L', 1, '100.00', [disc('P', 'preset', 1, { value: '100' })])], [pct('C', '10'), { chargeId: 'A', unitAmount: '75.00', qty: 1 }]);
    expect(free.charges.map((c) => c.amount)).toEqual(['0.00', '75.00']);
  });

  it('two percents and an amount charge use the same base, in any order (no compounding)', () => {
    const lines = [line('L', 1, '1000.00')];
    const amount: Charge = { chargeId: 'A', unitAmount: '200.00', qty: 1 };
    const a = price(lines, [amount, pct('X', '10'), pct('Y', '10')]);
    const b = price(lines, [pct('Y', '10'), pct('X', '10'), amount]);
    expect(a.chargeTotal).toBe('400.00');
    expect(b.chargeTotal).toBe('400.00');
    expect(a.charges.map((c) => c.amount)).toEqual(['200.00', '100.00', '100.00']);
  });

  it('rounds half up to the centavo, once per charge', () => {
    expect(price([line('L', 1, '10.05')], [pct('C', '10')]).chargeTotal).toBe('1.01'); // 1.005
    expect(price([line('L', 1, '10.04')], [pct('C', '10')]).chargeTotal).toBe('1.00');
    expect(price([line('L', 1, '0.40')], [pct('C', '1.25')]).chargeTotal).toBe('0.01'); // 0.005
    expect(price([line('L', 1, '333.33')], [pct('C', '100')]).chargeTotal).toBe('333.33');
  });

  it('the amount moves when the lines change', () => {
    expect(price([line('L', 1, '100.00')], [pct('C', '10')]).chargeTotal).toBe('10.00');
    expect(price([line('L', 3, '100.00')], [pct('C', '10')]).chargeTotal).toBe('30.00');
  });

  it('the helpers the screens use: the peso of a percent, and the name with its percent', () => {
    expect(percentChargeAmount('900.00', '10.00')).toBe('90.00');
    expect(chargeLabel('Service charge', '10.00')).toBe('Service charge 10%');
    expect(chargeLabel('Service charge', '12.50')).toBe('Service charge 12.5%');
    expect(chargeLabel('Leftover', null)).toBe('Leftover');
    expect(chargeLabel('Leftover', undefined)).toBe('Leftover');
  });
});
