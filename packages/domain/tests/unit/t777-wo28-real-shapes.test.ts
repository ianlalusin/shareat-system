import { describe, expect, it } from 'vitest';
import { classifySalesDay } from '../../../etl/src/replay/v1-sales-day-fields';

/** T-777 WO-28: the replay reads v1's documents as they really are. Every fixture below is made up; only the field names and types are v1's. */
describe('WO-28 slice 1 - the sales day', () => {
  const real = {
    status: 'remitted',
    totalSales: 1000,
    computedRemittanceCash: 500,
    computedRemittanceOnline: 300,
    actualRemittanceCash: 490,
    less: { cashierExpense: 100, remittanceCash: 500, remittanceOnline: 300 },
  };

  it("v1's own subtraction is a known fact that is kept, never checked or summed", () => {
    const v = classifySalesDay(real);
    expect(v.unknown).toEqual([]);
    expect(v.gaps).toEqual([]);
    expect(v.kept).toMatchObject({ computedRemittanceCash: 500, computedRemittanceOnline: 300, 'less.remittanceCash': 500, 'less.remittanceOnline': 300 });
    expect(v.checks).toEqual({ actualRemittanceCash: 490, 'less.cashierExpense': 100 });
  });
});
