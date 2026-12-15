import { describe, expect, it } from 'vitest';
import type { Tx } from '@shareat/db';
import { salesDayKind } from '../../src/replay/sales-day';

/** T-725 R0: the sales_day kind's judgement of a v1 document. Every case here is decided BEFORE any database call (tx is an empty object that would throw if touched). */
const store = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };
const actor = { personId: 'replay', orgId: 'o' };
const doc = (date: string, data: Record<string, unknown>) => ({ path: `stores/V1S1/salesDays/${date}`, data });
const land = (d: ReturnType<typeof doc>) => salesDayKind.land({} as Tx, actor, store, d, {});

describe('T-725 sales_day kind', () => {
  it('reads the business date from the v1 document id and the amount from totalSales, through the legacy-float rule', () => {
    const d = doc('2026-12-01', { totalSales: 81912.31999999999 });
    expect(salesDayKind.v1BusinessDate(d)).toBe('2026-12-01');
    expect(salesDayKind.v1Amount(d)).toBe('81912.32');
  });

  it('a voided v1 day carries no amount and is refused as voided, with its reason', async () => {
    const d = doc('2026-12-01', { status: 'voided', voidReason: 'wrong store', totalSales: 500 });
    expect(salesDayKind.v1Amount(d)).toBeNull();
    expect(await land(d)).toEqual({ refused: 'voided in v1 (wrong store): v2 keeps no day for a voided date' });
  });

  it('a GAP field with a value refuses the day, naming every such field and amount, and keeps the amounts for the Gaps list', async () => {
    const out = await land(doc('2026-12-01', { status: 'remitted', totalSales: 500, otherPayments: 20, plus: { otherCollections: 150.5 }, remittedAt: 1, coveredCash: 5 }));
    expect(out).toEqual({
      refused: 'no v2 home for otherPayments (₱20.00); plus.otherCollections (₱150.50)',
      v1Checks: { 'gap.otherPayments': '20.00', 'gap.plus.otherCollections': '150.50' },
    });
  });

  it('an unknown v1 field refuses the day', async () => {
    const out = await land(doc('2026-12-01', { totalSales: 500, surpriseField: 'x' }));
    expect(out).toEqual({ refused: 'v1 holds a field this replay does not know: surpriseField' });
  });

  it('a document id that is not a date cannot be placed', async () => {
    const out = await land(doc('not-a-date', { totalSales: 500 }));
    expect(out).toMatchObject({ refused: expect.stringContaining('not a date') });
  });

  it('lists the store\'s salesDays collection through the injected reader (read-only)', async () => {
    const calls: unknown[][] = [];
    await salesDayKind.listV1({ list: async (...a) => (calls.push(a), []) }, store, '2026-12-01', '2026-12-31');
    expect(calls).toEqual([['stores/V1S1/salesDays', '2026-12-01', '2026-12-31']]);
  });
});
