import { describe, expect, it } from 'vitest';
import { REPLAY_KINDS } from '../../packages/domain/src/replay/kinds';
import { isOrgKind } from '../../packages/domain/src/replay/types';
import { checkKinds, FIELD_CHECKS, failed, reportLines } from '../../scripts/lib/replay-field-check';

/** T-777 WO-28 slice 5: the check anybody runs before January. Every value below is made up. */
const store = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };

describe('WO-28 slice 5 - the field check', () => {
  it('has a classifier for every replay kind that reads v1 store documents; the only other kinds are the loyalty ones', () => {
    const all = Object.values(REPLAY_KINDS);
    expect(Object.keys(FIELD_CHECKS).sort()).toEqual(all.filter((k) => !isOrgKind(k)).map((k) => k.kind).sort());
    for (const k of all.filter(isOrgKind)) expect(k.kind).toMatch(/^loyalty_/);
  });

  it('counts listed, voided and passing, and names every unknown field, gap and problem with a count, with no amount', async () => {
    const docs: Record<string, Record<string, unknown>[]> = {
      'stores/V1S1/salesDays': [{ totalSales: 5, plus: { voidCashRetained: 987.65 } }, { status: 'voided' }],
      'stores/V1S1/expenses': [{ dayKey: '2026-12-05', secretName: 'x' }, { dayKey: '2026-12-05', secretName: 'y' }, { dayKey: '2026-12-05' }, { dayKey: '2026-12-05', status: 'voided' }],
      'stores/V1S1/salaryAdvances': [{ dayKey: '2026-12-05', txType: 'salary_advance', totalAmount: 432.1, payments: [{ method: 'cash', amount: 100 }] }],
    };
    const lister = {
      list: async (p: string) => (docs[p] ?? []).map((data, i) => ({ path: `${p}/${p.endsWith('/salesDays') ? `2026-12-0${i + 1}` : i}`, data })),
      sampleFieldType: async () => 'string' as const,
      listByField: async (p: string) => (docs[p] ?? []).map((data, i) => ({ path: `${p}/${p.endsWith('/salesDays') ? `2026-12-0${i + 1}` : i}`, data })),
    };
    const results = await checkKinds(lister, store, '2026-12-01', '2026-12-31');
    const by = Object.fromEntries(results.map((r) => [r.kind, r]));
    expect(by['expense']).toMatchObject({ listed: 4, voided: 1, passing: 1, unknown: { secretName: 2 }, refusal: null });
    expect(by['sales_day']).toMatchObject({ listed: 2, voided: 1, passing: 0, gaps: { 'plus.voidCashRetained': 1 } });
    expect(by['advance']!.problems).toEqual({ 'its payments add up to ₱… but the record says ₱…': 1 });
    expect(failed(results)).toBe(true);
    const out = reportLines(results).join('\n');
    expect(out).toContain('secretName: 2');
    expect(out).not.toMatch(/987|432|100\.00/);
  });

  it('a list that refuses is reported and fails; gaps and problems alone do not fail', async () => {
    const refusing = { list: async () => [], sampleFieldType: async () => 'number' as const, listByField: async () => [] };
    const results = await checkKinds(refusing, store, '2026-12-01', '2026-12-31');
    expect(results.find((r) => r.kind === 'expense')!.refusal).toMatch(/expense date as a number/);
    expect(failed(results)).toBe(true);
    expect(failed([{ kind: 'x', listed: 1, voided: 0, passing: 0, unknown: {}, gaps: { a: 1 }, problems: { b: 1 }, refusal: null }])).toBe(false);
  });
});
