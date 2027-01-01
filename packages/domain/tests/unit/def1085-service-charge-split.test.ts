import { describe, expect, it } from 'vitest';
import { add, money, ZERO } from '@shareat/core/money';
import { routeSalesDay } from '../../src/sales-days/routing';
import { routeInputForDay } from '../../src/sales-days/compose';
import { splitServiceChargeRefund } from '../../src/pos/day-close';

const baseInput = {
  totalSales: money('1000.00'),
  unliSales: money('1000.00'),
  alaCarteSales: ZERO,
  seniorDiscount: ZERO,
  pwdDiscount: ZERO,
  otherDiscount: ZERO,
  comps: ZERO,
  serviceCharge: ZERO,
  otherCharges: ZERO,
  cashCollected: money('1000.00'),
  onlineCollected: ZERO,
  creditSales: ZERO,
  channels: [],
  tenders: [],
};

const sumSide = (lines: readonly { side: 'debit' | 'credit'; amount: string }[], side: 'debit' | 'credit') => {
  const vals = lines.filter((l) => l.side === side).map((l) => money(l.amount));
  return vals.length === 0 ? ZERO : add(...vals);
};

describe('DEF-1085 service charge routing (unit)', () => {
  it('routes serviceCharge to 2160 and otherCharges to 4500, balancing to the centavo', () => {
    const res = routeSalesDay({
      ...baseInput,
      serviceCharge: money('100.00'),
      otherCharges: money('50.00'),
      cashCollected: money('1150.00'),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(sumSide(res.lines, 'debit')).toBe(sumSide(res.lines, 'credit'));
    expect(res.lines).toEqual([
      { accountCode: '1110', side: 'debit', amount: '1150.00' },
      { accountCode: '4100', side: 'credit', amount: '1000.00' },
      { accountCode: '4500', side: 'credit', amount: '50.00', lineMemo: 'leftover, packaging and similar charges' },
      {
        accountCode: '2160',
        side: 'credit',
        amount: '100.00',
        lineMemo: 'service charge float — held for staff, distributed via payroll (RA 11360)',
      },
    ]);
  });

  it('keeps unmarked charges posting identically to today (only 4500, no 2160)', () => {
    const res = routeSalesDay({
      ...baseInput,
      serviceCharge: ZERO,
      otherCharges: money('150.00'),
      cashCollected: money('1150.00'),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.lines.find((l) => l.accountCode === '2160')).toBeUndefined();
    expect(res.lines.find((l) => l.accountCode === '4500')).toMatchObject({ side: 'credit', amount: '150.00' });
  });

  it('posts refunded service charges as Dr 2160, not Dr 4950, and balances', () => {
    // Day 2: 2,000 cash sale; Day 1 bill (1,000 food + 100 SC) refunded in full -> net cash 900.
    const res = routeSalesDay({
      ...baseInput,
      totalSales: money('2000.00'),
      unliSales: money('2000.00'),
      cashCollected: money('900.00'),
      refunds: money('1000.00'),
      serviceChargeRefunded: money('100.00'),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(sumSide(res.lines, 'debit')).toBe(sumSide(res.lines, 'credit'));
    expect(sumSide(res.lines, 'debit')).toBe('2000.00');
    expect(res.lines.find((l) => l.accountCode === '4950')).toMatchObject({ side: 'debit', amount: '1000.00' });
    expect(res.lines.find((l) => l.accountCode === '2160')).toMatchObject({ side: 'debit', amount: '100.00' });
  });

  it('passes serviceCharge and serviceChargeRefunded through routeInputForDay', () => {
    const input = routeInputForDay(
      {
        id: 'd1',
        orgId: 'o1',
        storeId: 's1',
        businessDate: '2026-12-01',
        status: 'submitted',
        posSourced: true,
        posSourcedAt: new Date(),
        source: 'pos_receipts',
        posV1DayFeedId: null,
        refunds: '1000.00',
        serviceChargeRefunded: '100.00',
        depositsApplied: '0.00',
        voucherDiscount: '0.00',
        loyaltyDiscount: '0.00',
        totalSales: '2000.00',
        unliSales: '2000.00',
        alaCarteSales: '0.00',
        seniorDiscount: '0.00',
        pwdDiscount: '0.00',
        otherDiscount: '0.00',
        comps: '0.00',
        serviceCharge: '25.00',
        otherCharges: '10.00',
        cashCollected: '935.00',
        onlineCollected: '0.00',
        creditSales: '0.00',
        journalEntryId: null,
        createdBy: 'p1',
        submittedBy: 'p1',
        submittedAt: new Date(),
        verifiedBy: null,
        verifiedAt: null,
        voidedBy: null,
        voidedAt: null,
        voidReason: null,
        note: null,
        createdAt: new Date(),
      },
      [],
      [],
    );
    expect(input.serviceCharge).toBe('25.00');
    expect(input.otherCharges).toBe('10.00');
    expect(input.refunds).toBe('1000.00');
    expect(input.serviceChargeRefunded).toBe('100.00');
    const routed = routeSalesDay(input);
    expect(routed.ok).toBe(true);
    if (!routed.ok) return;
    expect(sumSide(routed.lines, 'debit')).toBe(sumSide(routed.lines, 'credit'));
  });

  it('splits refunds and excess between 4950 and 2160 exactly to the centavo', () => {
    // Refund fits inside day takings (excess = 0)
    expect(splitServiceChargeRefund(money('1100.00'), money('100.00'), ZERO)).toEqual({
      dayRefunds: '1000.00',
      dayServiceChargeRefund: '100.00',
      excessServiceChargeRefund: '0.00',
    });
    // Zero-sale day: whole refund is excess
    expect(splitServiceChargeRefund(money('1100.00'), money('100.00'), money('1100.00'))).toEqual({
      dayRefunds: '0.00',
      dayServiceChargeRefund: '0.00',
      excessServiceChargeRefund: '100.00',
    });
    // Partial excess: day absorbs part of the SC refund, excess carries the remainder
    expect(splitServiceChargeRefund(money('1100.00'), money('100.00'), money('1050.00'))).toEqual({
      dayRefunds: '0.00',
      dayServiceChargeRefund: '50.00',
      excessServiceChargeRefund: '50.00',
    });
  });

  it('refuses an unbalanced day when serviceCharge + otherCharges differs from collected', () => {
    const res = routeSalesDay({
      ...baseInput,
      serviceCharge: money('100.00'),
      otherCharges: money('50.00'),
      cashCollected: money('1149.99'),
    });
    expect(res.ok).toBe(false);
  });
});
