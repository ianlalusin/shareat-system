import { describe, expect, it } from 'vitest';
import { v1AdvanceBalances } from '../../../etl/src/replay/v1-advance-balance';

/** T-777 S7: what v1 says each person owes. Pure: made-up documents only. */
const doc = (staffId: string, txType: string, totalAmount: number, dayKey: string, over: Record<string, unknown> = {}) => ({
  data: { staffId, staffName: `Name ${staffId}`, txType, totalAmount, dayKey, ...over },
});

describe('v1AdvanceBalances', () => {
  it('advance and charge add, repayment takes off, voided and later days are left out, to the centavo', () => {
    const out = v1AdvanceBalances(
      [
        doc('A', 'salary_advance', 1000.1, '2026-12-01'),
        doc('A', 'charge', 0.2, '2026-12-02'),
        doc('A', 'repayment', 400, '2027-01-31'),
        doc('A', 'salary_advance', 999, '2026-12-03', { voided: true }),
        doc('A', 'salary_advance', 999, '2027-02-01'),
        doc('B', 'salary_advance', 50, '2026-12-01'),
      ],
      '2027-01-31',
    );
    expect(out.get('A')).toEqual({ name: 'Name A', centavos: 60030n });
    expect(out.get('B')).toEqual({ name: 'Name B', centavos: 5000n });
  });
});
