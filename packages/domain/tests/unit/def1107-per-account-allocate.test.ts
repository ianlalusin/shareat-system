import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import { allocatePerAccount, takeOffUnscoped } from '../../src/remittance/allocate';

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

describe('DEF-1110 a variance always has a day (unit)', () => {
  const D1 = '2026-01-05';
  const D2 = '2026-01-06';

  it('an overage on an account with no owed day goes on the last settleable date', () => {
    const r = allocatePerAccount([{ accountId: 'drawer', handedOver: money('400.00'), days: [] }], D2);
    expect(r).toEqual({ allocations: [], variance: '400.00', varianceDayId: D2, byAccount: [{ accountId: 'drawer', variance: '400.00' }] });
  });

  it('an account with no owed day does not move the date another account placed', () => {
    const r = allocatePerAccount(
      [
        { accountId: 'wallet', handedOver: money('400.00'), days: [{ salesDayId: D1, businessDate: D1, owed: money('500.00') }] },
        { accountId: 'drawer', handedOver: money('30.00'), days: [] },
      ],
      D2,
    );
    expect(r.variance).toBe('-70.00');
    expect(r.varianceDayId).toBe(D1);
    expect(r.byAccount).toEqual([
      { accountId: 'wallet', variance: '-100.00' },
      { accountId: 'drawer', variance: '30.00' },
    ]);
  });

  it('throws rather than return a variance with no day', () => {
    expect(() => allocatePerAccount([{ accountId: 'drawer', handedOver: money('400.00'), days: [] }])).toThrow(/no day/);
  });
});

describe('DEF-1110 old allocations with no account (unit)', () => {
  const D1 = '2026-01-05';
  const D2 = '2026-01-06';
  const row = (businessDate: string, accountId: string | null, glCode: string, owed: string, unscopedAllocated: string) => ({ businessDate, accountId, glCode, owed, unscopedAllocated });
  const asMap = (rows: ReturnType<typeof takeOffUnscoped>) => Object.fromEntries(rows.map((r) => [`${r.businessDate} ${r.accountId}`, r.owed]));

  it('come off the drawer first, whatever order the rows arrive in', () => {
    const rows = [row(D1, 'a-wallet', '1140', '300.00', '1000.00'), row(D1, 'z-drawer', '1110', '1000.00', '1000.00')];
    const want = { [`${D1} z-drawer`]: '0.00', [`${D1} a-wallet`]: '300.00' };
    expect(asMap(takeOffUnscoped(rows))).toEqual(want);
    expect(asMap(takeOffUnscoped([...rows].reverse()))).toEqual(want);
  });

  it('spill over to the other accounts in one fixed order, and each date keeps its own', () => {
    const rows = [
      row(D1, 'wallet-b', '1140', '200.00', '650.00'),
      row(D1, 'wallet-a', '1140', '100.00', '650.00'),
      row(D1, null, '1110', '500.00', '650.00'),
      row(D2, 'wallet-a', '1140', '40.00', '0.00'),
    ];
    const want = { [`${D1} null`]: '0.00', [`${D1} wallet-a`]: '0.00', [`${D1} wallet-b`]: '150.00', [`${D2} wallet-a`]: '40.00' };
    expect(asMap(takeOffUnscoped(rows))).toEqual(want);
    expect(asMap(takeOffUnscoped([...rows].reverse()))).toEqual(want);
  });
});
