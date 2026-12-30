/**
 * On-demand e2e order-shape checks (pure domain invariants, anonymized made-up figures only).
 * Mirrors the core shapes in docs/tasks/e2e-order-shape-replay.md without requiring a database or v1 access.
 */
import { describe, expect, it } from 'vitest';
import { add, fromCentavos, money, subtract, ZERO } from '@shareat/core/money';
import { refillText } from '../../src/pos/refill-text';
import { standLabel } from '../../src/pos/stand-label';
import { effectiveNets, refundBlockOf, refundLineCents, refundServiceChargeOf } from '../../src/pos/refund';
import { allocatePerAccount } from '../../src/remittance/allocate';
import { routeSalesDay, SALES_DAY_ACCOUNTS } from '../../src/sales-days/routing';

describe('e2e order-shape checks (anonymized pure domain invariants)', () => {
  it('formats dine-in stand vs take-out label and meat vs side refill labels', () => {
    expect(standLabel({ number: 7, name: null })).toBe('Stand 7');
    expect(standLabel({ number: null, name: null })).toBe('Take-out');
    expect(refillText({ name: 'Pork - Bulgogi', qty: 1, isSide: false })).toBe('Pork - Bulgogi');
    expect(refillText({ name: 'Rice', qty: 3, isSide: true })).toBe('Rice 3');
  });

  it('partial refunds across a loyalty-discounted receipt sum to exact paid centavos', () => {
    const lines = [
      { id: 'l1', net: '300.00' },
      { id: 'l2', net: '200.00' },
    ];
    const nets = effectiveNets(lines, '50.00');
    const l1 = nets.get('l1') ?? 0n; // 300.00 - 30.00 = 270.00
    const l2 = nets.get('l2') ?? 0n; // 200.00 - 20.00 = 180.00
    expect(fromCentavos(l1 + l2)).toBe('450.00');

    // Refund l1 (qty 3) in two partial steps: 1 then 2 units
    const first = refundLineCents(l1, 3, 0, 0n, 1);
    const second = refundLineCents(l1, 3, 1, first, 2);
    expect(fromCentavos(first + second)).toBe('270.00');
  });

  it('splits cash vs wallet refunds and keeps serviceChargeRefunded separate', () => {
    const kinds = new Map<string, 'cash' | 'wallet'>([
      ['t-cash', 'cash'],
      ['t-gcash', 'wallet'],
    ]);
    const block = refundBlockOf(
      [{ total: '500.00' }],
      [
        { tenderId: 't-cash', amount: '300.00' },
        { tenderId: 't-gcash', amount: '200.00' },
      ],
      kinds,
    );
    expect(block).toEqual({ total: '500.00', cash: '300.00', count: 1 });
    expect(refundServiceChargeOf([{ serviceChargeRefunded: '25.00' }, { serviceChargeRefunded: '10.00' }])).toBe('35.00');
  });

  it('allocates drawer cash and wallet independently with zero cross-account netting', () => {
    const res = allocatePerAccount([
      {
        accountId: 'acc-cash',
        handedOver: money('1000.00'),
        days: [{ salesDayId: 'd1', businessDate: '2026-01-02', owed: money('1000.00') }],
      },
      {
        accountId: 'acc-wallet',
        handedOver: money('0.00'),
        days: [{ salesDayId: 'd1', businessDate: '2026-01-02', owed: money('400.00') }],
      },
    ]);
    expect(res.allocations).toEqual([{ accountId: 'acc-cash', salesDayId: 'd1', amount: '1000.00' }]);
    expect(res.variance).toBe('-400.00');
    expect(res.varianceDayId).toBe('d1');
  });

  it('routes service charge to 2160 float, other charges to 4500 income, and balances to 0.00', () => {
    const out = routeSalesDay({
      totalSales: money('1000.00'),
      unliSales: money('700.00'),
      alaCarteSales: money('300.00'),
      seniorDiscount: money('0.00'),
      pwdDiscount: money('0.00'),
      otherDiscount: money('0.00'),
      comps: money('0.00'),
      serviceCharge: money('100.00'),
      otherCharges: money('50.00'),
      cashCollected: money('740.00'),
      onlineCollected: money('400.00'),
      creditSales: money('0.00'),
      serviceChargeRefunded: money('10.00'),
      channels: [
        { channelId: 'ch-1', channelName: 'Walk-in', isRemittedDaily: true, receivableAccountCode: null, amount: money('1000.00'), noSales: false },
      ],
      tenders: [{ moneyAccountId: 'ma-wallet', amount: money('400.00') }],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;

    const scCredit = out.lines.find((l) => l.accountCode === SALES_DAY_ACCOUNTS.SERVICE_CHARGE_FLOAT && l.side === 'credit');
    const scRefundDebit = out.lines.find((l) => l.accountCode === SALES_DAY_ACCOUNTS.SERVICE_CHARGE_FLOAT && l.side === 'debit');
    const otherCredit = out.lines.find((l) => l.accountCode === SALES_DAY_ACCOUNTS.OTHER_CHARGES && l.side === 'credit');
    expect(scCredit?.amount).toBe('100.00');
    expect(scRefundDebit?.amount).toBe('10.00');
    expect(otherCredit?.amount).toBe('50.00');

    const debits = out.lines.filter((l) => l.side === 'debit').reduce((a, l) => add(a, l.amount), ZERO);
    const credits = out.lines.filter((l) => l.side === 'credit').reduce((a, l) => add(a, l.amount), ZERO);
    expect(subtract(debits, credits)).toBe('0.00');
  });
});
