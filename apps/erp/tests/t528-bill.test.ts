import { describe, expect, it } from 'vitest';
import { projectBill, receiptLinesOf, statutoryDiners, toPriceLines } from '@/app/pos/_payment/bill';
import { amountCents, appendAmountKey, priceBill, rateLabel } from '@/app/pos/_payment/logic';
import type { PosEvent } from '@/lib/pos-device';

/**
 * T-528 (BUILDER) - the bill projection the Payment screen prices: server lines with their discounts, plus the outbox's discount events, run through the
 * SAME priceBill the server uses. Fixture: the payment.png bill (total 2,092.42).
 */
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRESET = { id: id(60), name: 'Birthday promo 10%', valueType: 'percent', value: '10' };
const RULES = { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 };

const sl = (n: number, o: Record<string, unknown>) => ({ id: id(n), kind: 'item', name: 'X', qty: 1, unitPrice: '100.00', kitchenStatus: 'queued', bundleHeads: null, discounts: [], ...o });
const BODY = {
  session: { id: id(1), mode: 'dine_in', standId: null, status: 'open', headsCashier: 4, headsServer: 4 },
  lines: [
    sl(11, { kind: 'package', name: 'Unli Samgyup + Cheese', qty: 4, unitPrice: '449.00', discounts: [{ id: id(21), kind: 'senior', valueType: 'percent', value: '20.00', qty: 1, dinerNo: 1, presetId: null }] }),
    sl(12, { name: 'Iced tea pitcher', unitPrice: '120.00' }),
    sl(13, { name: 'Cheese corn', qty: 2, unitPrice: '99.00', discounts: [{ id: id(22), kind: 'senior', valueType: 'percent', value: '20.00', qty: 1, dinerNo: 1, presetId: null }] }),
    sl(14, { name: 'Kimchi fried rice', unitPrice: '150.00', discounts: [{ id: id(23), kind: 'preset', valueType: 'percent', value: '10', qty: 1, dinerNo: null, presetId: PRESET.id }] }),
  ],
};
const view = (lines = BODY.lines) => ({ headsCashier: 4, headsServer: 4, loaded: true, lines: lines.map((l) => ({ id: l.id, name: l.name, qty: l.qty, unitPrice: l.unitPrice, kitchenStatus: 'queued', note: null, optionNames: [], pending: false, cancelled: false, addedAtDevice: null })) });
const bill = (pending: PosEvent[] = []) => projectBill({ sessionId: id(1), view: view(), body: BODY as never, pending, menu: null, presets: [PRESET] });
const ev = (seq: number, kind: PosEvent['kind'], payload: Record<string, unknown>): PosEvent => ({ seq, kind, personId: id(40), occurredAtDevice: '2026-11-07T10:00:00.000Z', payload });
const total = (b: ReturnType<typeof bill>) => priceBill({ lines: toPriceLines(b.lines), rules: RULES, vatRegistered: true }).total;

describe('projectBill (T-528)', () => {
  it('the payment.png bill from the server body: 2,092.42, one senior diner, receipt discounts print VAT-off + percent as one amount', () => {
    const b = bill();
    expect(b.problem).toBeNull();
    expect(total(b)).toBe('2092.42');
    expect(statutoryDiners(b.lines)).toEqual([{ dinerNo: 1, kind: 'senior' }]);
    const priced = priceBill({ lines: toPriceLines(b.lines), rules: RULES, vatRegistered: true });
    const receipt = receiptLinesOf(b.lines, priced);
    expect(receipt[0]).toMatchObject({ name: 'Unli Samgyup + Cheese', qty: 4, gross: '1796.00', net: '1667.71', discounts: [{ label: 'Senior', qty: 1, amount: '128.29' }] });
    expect(receipt[3]!.discounts).toEqual([{ label: 'Birthday promo 10%', qty: 1, amount: '15.00' }]);
  });

  it('a pending discount.removed drops that discount from the bill; a pending discount.added joins it, and a discount the server already holds is not doubled', () => {
    expect(total(bill([ev(1, 'discount.removed', { discountId: id(23), removedAtDevice: 'x' })]))).toBe('2107.42');
    const added = ev(2, 'discount.added', { discountId: id(24), lineId: id(12), kind: 'preset', presetId: PRESET.id, qty: 1, appliedAtDevice: 'x' });
    expect(total(bill([added]))).toBe('2080.42'); // 2,092.42 - 12.00 (10% of the 120.00 pitcher)
    const again = ev(3, 'discount.added', { discountId: id(23), lineId: id(14), kind: 'preset', presetId: PRESET.id, qty: 1, appliedAtDevice: 'x' });
    expect(total(bill([again]))).toBe('2092.42');
  });

  it('apply to all puts the preset on every free unit, and skips a line with none free', () => {
    const all = ev(4, 'discount.applied_to_all', { sessionId: id(1), presetId: PRESET.id, applyId: id(70), appliedAtDevice: 'x' });
    const b = bill([all]);
    const byName = (n: string) => b.lines.find((l) => l.name === n)!;
    expect(byName('Iced tea pitcher').discounts.map((d) => d.qty)).toEqual([1]);
    expect(byName('Kimchi fried rice').discounts).toHaveLength(1); // its only unit already has the preset
    expect(byName('Cheese corn').discounts.map((d) => d.qty)).toEqual([1, 1]); // the senior unit stays, the other unit gets the preset
    expect(byName('Unli Samgyup + Cheese').discounts.map((d) => d.qty)).toEqual([1, 3]);
  });

  it('a line with no price stops the bill with a sentence; an unknown preset in the outbox does too', () => {
    const noPrice = projectBill({ sessionId: id(1), view: { ...view(), lines: view().lines.map((l, i) => (i === 1 ? { ...l, unitPrice: null as never } : l)) }, body: BODY as never, pending: [], menu: null, presets: [PRESET] });
    expect(noPrice.problem).toMatch(/price of Iced tea pitcher is not on this tablet/);
    const unknown = projectBill({ sessionId: id(1), view: view(), body: BODY as never, pending: [ev(5, 'discount.added', { discountId: id(25), lineId: id(12), kind: 'preset', presetId: id(99), qty: 1, appliedAtDevice: 'x' })], menu: null, presets: [PRESET] });
    expect(unknown.problem).toMatch(/not on this tablet/);
  });
});

describe('amount typing (T-528)', () => {
  it('appendAmountKey keeps digits and one decimal point, at most two decimals', () => {
    const type = (keys: string) => [...keys].reduce(appendAmountKey, '');
    expect(type('1600')).toBe('1600');
    expect(type('.5')).toBe('0.5');
    expect(type('12.345')).toBe('12.34');
    expect(type('1.2.3')).toBe('1.23');
    expect(type('007')).toBe('7');
    expect(appendAmountKey('5', 'x')).toBe('5');
  });

  it('amountCents reads half-typed amounts and treats junk as zero', () => {
    expect(amountCents('500.')).toBe(50000n);
    expect(amountCents('.5')).toBe(50n);
    expect(amountCents('')).toBe(0n);
    expect(amountCents('abc')).toBe(0n);
    expect(amountCents('1600.00')).toBe(160000n);
  });

  it('rateLabel turns basis points into the receipt label with integer arithmetic', () => {
    expect(rateLabel(1200)).toBe('12%');
    expect(rateLabel(750)).toBe('7.5%');
    expect(rateLabel(2000)).toBe('20%');
  });
});

