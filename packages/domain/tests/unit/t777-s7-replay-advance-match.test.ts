import { describe, expect, it } from 'vitest';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows } from '../../src/replay/match-rows';
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS } from '../../src/replay/kinds';
import { isExpectedRefusal, waitingKindOf, WAIT_ADVANCE, WAIT_CASH_REQUEST, HELD_IN_OPENING } from '../../src/replay/constants';
import { replayUuid } from '../../src/replay/ids';
import { replayPaymentId } from '../../src/replay/supplier-payment';

/** T-777 S7: `less.salaryAdvanceCashier` goes live; the two new kinds run only when asked for, and their order lets a wipe take repayments back first. Pure. */
const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-01-05', v1Path: 'stores/V1/salesDays/2026-01-05', v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id: 'd', reason: null, v1Amount: '1000.00', v1Checks: null, createdAt: new Date(), ...o }) as V1ReplayLinkRow;
const names = new Map([['s1', 'Lipa']]);
const BUILT = new Set(['sales_day', 'advance']);
const day = { kind: 'sales_day', storeId: 's1', businessDate: '2026-01-05', count: 1, amount: '1000.00' };
const salesDay = link({ v1Checks: { 'less.salaryAdvanceCashier': 300 } });
const advance = link({ kind: 'advance', v1Path: 'stores/V1/salaryAdvances/A1', v2Table: 'salary_advances', v1Amount: '300.00' });
const totals = (cashFromCashier: string) => ({ kind: 'advance', storeId: 's1', businessDate: '2026-01-05', count: 1, amount: '300.00', extra: { cashFromCashier } });
const salesCell = (input: Omit<Parameters<typeof buildMatchRows>[0], 'storeNames' | 'builtKinds'>) => buildMatchRows({ ...input, storeNames: names, builtKinds: BUILT }).find((r) => r.kind === 'sales_day')!;

describe('T-777 S7 match - less.salaryAdvanceCashier', () => {
  it('amber until the advance kind has run, then green or red against cashFromCashier', () => {
    expect(salesCell({ links: [salesDay], v2: [day] })).toMatchObject({ state: 'amber', waiting: ['advance'] });
    expect(salesCell({ links: [salesDay, advance], v2: [day, totals('300.00')] })).toMatchObject({ state: 'green', mismatches: [] });
    expect(salesCell({ links: [salesDay, advance], v2: [day, totals('250.00')] })).toMatchObject({ state: 'red', mismatches: [{ field: 'less.salaryAdvanceCashier', v1: '300.00', v2: '250.00' }] });
  });

  it('a finished run with nothing landed is red; an advance still waiting is amber, not red', () => {
    const coveredRuns = [{ kinds: ['advance'], storeIds: [], dateFrom: '2026-01-01', dateTo: '2026-01-31' }];
    expect(salesCell({ links: [salesDay], v2: [day], coveredRuns })).toMatchObject({ state: 'red', mismatches: [{ v2: '0.00' }] });
    const waiting = link({ kind: 'advance', v1Path: 'stores/V1/salaryAdvances/A2', state: 'refused', v2Table: null, v2Id: null, reason: `${WAIT_CASH_REQUEST}: later` });
    expect(salesCell({ links: [salesDay, waiting], v2: [day], coveredRuns })).toMatchObject({ state: 'amber', waiting: ['cash_request'], mismatches: [] });
  });
});

describe('T-777 S7 kinds', () => {
  it('advance is 55 and advance_repayment 58, and neither runs by default', () => {
    expect(REPLAY_KINDS['advance']!.order).toBe(55);
    expect(REPLAY_KINDS['advance_repayment']!.order).toBe(58);
    expect(DEFAULT_REPLAY_KINDS).toEqual(['sales_day']);
  });

  it('a wait for an advance is amber, the opening-balance refusal is grey', () => {
    expect(waitingKindOf(`${WAIT_ADVANCE}: v1 took more`)).toBe('advance');
    expect(isExpectedRefusal(`${HELD_IN_OPENING}: initial balance`)).toBe(true);
  });

  it('the shared id function leaves supplier payment ids as they were', () => {
    expect(replayPaymentId('org', 'a/b')).toBe(replayUuid('org|a/b'));
    expect(replayPaymentId('org', 'a/b', 2)).toBe(replayUuid('org|a/b|g2'));
    expect(replayPaymentId('org', 'a/b')).toBe('6f193431-ed78-5ab3-8f15-82eee5d96c3c');
  });
});
