import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import { allocatePerAccount } from '../../src/remittance/allocate';

describe('DEF-1107 per-account FIFO allocation (unit)', () => {
  it('Case a: cash handed over today and online money tomorrow leaves no shortage on either', () => {
    // Day 1: Drawer owes 1,000, GCash owes 500.
    // Handover 1: Drawer only (1,000).
    const h1 = allocatePerAccount([
      {
        accountId: 'drawer',
        handedOver: money('1000.00'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('1000.00') }],
      },
    ]);
    expect(h1.allocations).toEqual([
      { accountId: 'drawer', salesDayId: '2026-01-05', amount: '1000.00' },
    ]);
    expect(h1.variance).toBe('0.00');
    expect(h1.varianceDayId).toBeNull();

    // Handover 2: GCash only (500).
    const h2 = allocatePerAccount([
      {
        accountId: 'gcash',
        handedOver: money('500.00'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('500.00') }],
      },
    ]);
    expect(h2.allocations).toEqual([
      { accountId: 'gcash', salesDayId: '2026-01-05', amount: '500.00' },
    ]);
    expect(h2.variance).toBe('0.00');
    expect(h2.varianceDayId).toBeNull();
  });

  it('Case b: drawer over-settled after a late expense never hides online money owed', () => {
    // Day 1: Drawer net dropped from 1,000 to 700 (already settled 1,000 -> clamped to 0 owed, not -300).
    // GCash still owes 500. Handover 2 sends 500 from GCash.
    const h2 = allocatePerAccount([
      {
        accountId: 'gcash',
        handedOver: money('500.00'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('500.00') }],
      },
    ]);
    expect(h2.allocations).toEqual([
      { accountId: 'gcash', salesDayId: '2026-01-05', amount: '500.00' },
    ]);
    expect(h2.variance).toBe('0.00');
    expect(h2.varianceDayId).toBeNull();
  });

  it('reports shortage accurately when one account is short and the other is exact', () => {
    const r = allocatePerAccount([
      {
        accountId: 'drawer',
        handedOver: money('900.00'),
        days: [
          { salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('500.00') },
          { salesDayId: '2026-01-06', businessDate: '2026-01-06', owed: money('500.00') },
        ],
      },
      {
        accountId: 'gcash',
        handedOver: money('300.00'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('300.00') }],
      },
    ]);
    expect(r.allocations).toEqual([
      { accountId: 'drawer', salesDayId: '2026-01-05', amount: '500.00' },
      { accountId: 'drawer', salesDayId: '2026-01-06', amount: '400.00' },
      { accountId: 'gcash', salesDayId: '2026-01-05', amount: '300.00' },
    ]);
    expect(r.variance).toBe('-100.00');
    expect(r.varianceDayId).toBe('2026-01-06');
  });

  it('picks the latest owed date among accounts carrying a variance', () => {
    const r = allocatePerAccount([
      {
        accountId: 'gcash',
        handedOver: money('400.00'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('500.00') }],
      },
      {
        accountId: 'drawer',
        handedOver: money('950.00'),
        days: [{ salesDayId: '2026-01-07', businessDate: '2026-01-07', owed: money('1000.00') }],
      },
    ]);
    expect(r.variance).toBe('-150.00');
    expect(r.varianceDayId).toBe('2026-01-07');
  });

  it('preserves centavos across both accounts', () => {
    const r = allocatePerAccount([
      {
        accountId: 'drawer',
        handedOver: money('100.33'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('100.34') }],
      },
      {
        accountId: 'gcash',
        handedOver: money('200.67'),
        days: [{ salesDayId: '2026-01-05', businessDate: '2026-01-05', owed: money('200.67') }],
      },
    ]);
    expect(r.variance).toBe('-0.01');
    expect(r.varianceDayId).toBe('2026-01-05');
  });
});
