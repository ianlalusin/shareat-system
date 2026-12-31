/** T-801 section 2: the one arithmetic function prices a money voucher. Each case names what it kills. */
import { describe, expect, it } from 'vitest';
import { priceSession, voucherLabel, givesWords, type PriceSnapshot, type PriceVoucherInput } from '../../src/pos/price';
import { priceBill } from '../../../../apps/erp/src/app/pos/_payment/logic';

const line = (lineId: string, qty: number, unitPrice: string, discounts: PriceSnapshot['lines'][number]['discounts'] = []) => ({ lineId, qty, unitPrice, bundleHeads: null, discounts });
const snap = (o: Partial<PriceSnapshot> & { lines: PriceSnapshot['lines'] }): PriceSnapshot => ({ vatRegistered: true, vatPercentBasisPoints: 1200n, scPwdPercentBasisPoints: 2000n, ...o });
const percent = (value: string, o: Partial<PriceVoucherInput> = {}): PriceVoucherInput => ({ kind: 'percent', value, ...o });
const fixed = (value: string, o: Partial<PriceVoucherInput> = {}): PriceVoucherInput => ({ kind: 'fixed', value, ...o });

describe('T-801 a money voucher on the bill', () => {
  it('no voucher: nothing changes and the new figures are zero', () => {
    const p = priceSession(snap({ lines: [line('a', 1, '100')] }));
    expect([p.total, p.voucherDiscount, p.voucherBelowMinimum]).toEqual(['100.00', '0.00', false]);
  });

  it('percent: of the goods AFTER line discounts, half up to the centavo, then the cap [kills: percent of the subtotal, truncation, no cap]', () => {
    const custom = { discountId: 'd', kind: 'custom' as const, valueType: 'fixed' as const, value: '0.55', qty: 1 };
    const p = priceSession(snap({ lines: [line('a', 1, '101', [custom])], voucher: percent('10.00') }));
    expect(p.voucherDiscount).toBe('10.05');
    expect(p.total).toBe('90.40');
    expect(priceSession(snap({ lines: [line('a', 1, '1000')], voucher: percent('50', { maxOff: '300.00' }) })).voucherDiscount).toBe('300.00');
    expect(priceSession(snap({ lines: [line('a', 1, '1000')], voucher: percent('50', { maxOff: '600.00' }) })).voucherDiscount).toBe('500.00');
    expect(priceSession(snap({ lines: [line('a', 1, '33.33')], voucher: percent('12.5') })).voucherDiscount).toBe('4.17');
  });

  it('fixed above the bill takes only the bill; nothing is owed and nothing goes negative', () => {
    const p = priceSession(snap({ lines: [line('a', 1, '80')], voucher: fixed('200.00') }));
    expect([p.voucherDiscount, p.total, p.amountDue, p.vat.vatAmount, p.vat.vatableSales]).toEqual(['80.00', '0.00', '0.00', '0.00', '0.00']);
  });

  it('the minimum: a centavo below takes nothing and says so; exactly at and above it takes [kills: < vs <=]', () => {
    const v = fixed('50', { minBill: '500.00' });
    const below = priceSession(snap({ lines: [line('a', 1, '499.99')], voucher: v }));
    expect([below.voucherDiscount, below.voucherBelowMinimum, below.total]).toEqual(['0.00', true, '499.99']);
    for (const amount of ['500.00', '500.01']) {
      const p = priceSession(snap({ lines: [line('a', 1, amount)], voucher: v }));
      expect([p.voucherDiscount, p.voucherBelowMinimum]).toEqual(['50.00', false]);
    }
  });

  it('the minimum is compared before rewards and store charges, after line discounts', () => {
    const d = { discountId: 'd', kind: 'custom' as const, valueType: 'fixed' as const, value: '20', qty: 1 };
    const p = priceSession(snap({ lines: [line('a', 1, '510', [d])], voucher: fixed('50', { minBill: '500' }), charges: [{ chargeId: 'c', unitAmount: '100', qty: 1 }] }));
    expect([p.voucherDiscount, p.voucherBelowMinimum]).toEqual(['0.00', true]);
  });

  it('order: voucher, then the reward on what is left, then charges; VAT follows the goods left', () => {
    const p = priceSession(
      snap({ lines: [line('a', 1, '1000')], voucher: percent('10'), loyalty: [{ redemptionId: 'r', kind: 'percent', value: '10' }], charges: [{ chargeId: 'c', unitAmount: '0', qty: 1, percent: '10' }] }),
    );
    expect([p.voucherDiscount, p.loyaltyDiscount, p.total, p.chargeTotal, p.amountDue]).toEqual(['100.00', '90.00', '810.00', '81.00', '891.00']);
    expect([p.vat.vatableSales, p.vat.vatAmount]).toEqual(['723.21', '86.79']);
    const nonVat = priceSession(snap({ vatRegistered: false, lines: [line('a', 1, '1000')], voucher: fixed('250') }));
    expect([nonVat.total, nonVat.vat.vatAmount]).toEqual(['750.00', '0.00']);
  });

  it('never into the VAT-exempt share (the cap a reward has)', () => {
    const senior = { discountId: 's', kind: 'senior' as const, valueType: 'percent' as const, value: '20', qty: 1 };
    const p = priceSession(snap({ lines: [line('a', 1, '112', [senior]), line('b', 1, '50')], voucher: fixed('500') }));
    expect([p.voucherDiscount, p.total]).toEqual(['50.00', '80.00']);
  });

  it('the tablet prices the same figure to the centavo', () => {
    const lines = [line('a', 3, '33.33'), line('b', 1, '19.99')];
    const voucher = percent('15', { maxOff: '17.00', minBill: '100' });
    const server = priceSession(snap({ lines, voucher }));
    const tablet = priceBill({ lines, voucher, rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, vatRegistered: true });
    expect(server.voucherDiscount).toBe('17.00');
    expect([tablet.voucherDiscount, tablet.total, tablet.amountDue]).toEqual([server.voucherDiscount, server.total, server.amountDue]);
  });

  it('the words', () => {
    expect(givesWords({ gives: 'percent', value: '10.00', maxOff: '300.00' })).toBe('10% off, up to ₱300');
    expect(givesWords({ gives: 'percent', value: '12.50' })).toBe('12.5% off');
    expect(givesWords({ gives: 'fixed', value: '1200.00' })).toBe('₱1,200 off');
    expect(givesWords({ gives: 'fixed', value: '99.50' })).toBe('₱99.50 off');
    expect(givesWords({ gives: 'items', items: [{ name: 'Item A', qty: 2 }, { name: 'Item B', qty: 1 }] })).toBe('2 x Item A, 1 x Item B');
    expect(voucherLabel({ kind: 'percent', value: '10.00', maxOff: '300' })).toBe('Voucher: 10% off');
  });
});
