import { describe, expect, it } from 'vitest';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows } from '../../src/replay/match-rows';
import { gapRowsOf } from '../../src/replay/match';

/** T-726 R1a: amber / green / red once a sales-day link carries `v1_checks`, and the Gaps list. Pure: links in, rows out. */
const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'stores/V1/salesDays/2026-12-01', v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id: 'd', reason: null, v1Amount: '1000.00', v1Checks: null, createdAt: new Date(), ...o }) as V1ReplayLinkRow;
const names = new Map([['s1', 'Lipa']]);
const day = { kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' };
const remitTotals = (amount: string, variance = '0.00') => ({ kind: 'remittance', storeId: 's1', businessDate: '2026-12-01', count: 1, amount, extra: { variance, cash: amount } });
const remitLink = (o: Partial<V1ReplayLinkRow> = {}) => link({ kind: 'remittance', v2Table: 'remittances', v1Amount: '900.00', ...o });
const cell = (rows: ReturnType<typeof buildMatchRows>, kind: string) => rows.find((r) => r.kind === kind)!;

describe('T-726 match: amber, green, red with v1 checks', () => {
  it('a day with no checks is green, as before', () => {
    expect(buildMatchRows({ links: [link({})], v2: [day], storeNames: names })[0]).toMatchObject({ state: 'green', waiting: [], mismatches: [] });
  });

  it('a check owned by a kind that has not landed for the day is AMBER, never red', () => {
    const rows = buildMatchRows({ links: [link({ v1Checks: { actualRemittanceCash: 900 } })], v2: [day], storeNames: names });
    expect(rows[0]).toMatchObject({ state: 'amber', waiting: ['remittance'], mismatches: [] });
  });

  it('a check owned by a kind that is not built yet (expense) waits even when other kinds have landed', () => {
    const rows = buildMatchRows({ links: [link({ v1Checks: { 'less.cashierExpense': 50 } }), remitLink()], v2: [day, remitTotals('900.00')], storeNames: names });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'amber', waiting: ['expense'] });
  });

  it('once the remittance has landed and the cash equals v1, the day is GREEN', () => {
    const rows = buildMatchRows({ links: [link({ v1Checks: { actualRemittanceCash: 900, remittanceRefNo: 'R-1' } }), remitLink()], v2: [day, remitTotals('900.00')], storeNames: names });
    expect(cell(rows, 'sales_day')).toMatchObject({ state: 'green', waiting: [], mismatches: [] });
    expect(cell(rows, 'remittance').state).toBe('green');
  });

  it('a check mismatch is RED and shows v1 against v2 (cash, then variance)', () => {
    const rows = buildMatchRows({
      links: [link({ v1Checks: { actualRemittanceCash: 900, remittanceDiscrepancyCash: -20 } }), remitLink()],
      v2: [day, remitTotals('880.00', '-5.00')],
      storeNames: names,
    });
    expect(cell(rows, 'sales_day')).toMatchObject({
      state: 'red',
      mismatches: [{ field: 'actualRemittanceCash', v1: '900.00', v2: '880.00' }, { field: 'remittanceDiscrepancyCash', v1: '-20.00', v2: '-5.00' }],
    });
  });

  it('red beats amber: a mismatch on one field and a wait on another is red', () => {
    const rows = buildMatchRows({ links: [link({ v1Checks: { actualRemittanceCash: 900, 'less.cashierExpense': 5 } }), remitLink()], v2: [day, remitTotals('1.00')], storeNames: names });
    expect(cell(rows, 'sales_day').state).toBe('red');
  });

  it('the remittance cell itself: count and amount against v1, green only when equal', () => {
    expect(cell(buildMatchRows({ links: [remitLink()], v2: [remitTotals('900.00')], storeNames: names }), 'remittance').state).toBe('green');
    expect(cell(buildMatchRows({ links: [remitLink()], v2: [remitTotals('899.99')], storeNames: names }), 'remittance').state).toBe('red');
    expect(cell(buildMatchRows({ links: [remitLink({ state: 'refused', v2Table: null, v2Id: null, reason: 'sales day not replayed yet' })], v2: [], storeNames: names }), 'remittance').state).toBe('red');
  });

  it('a refused sales-day link is red and carries no checks', () => {
    const rows = buildMatchRows({ links: [link({ state: 'refused', v2Table: null, v2Id: null, reason: 'x', v1Checks: { actualRemittanceCash: 900 } })], v2: [], storeNames: names });
    expect(rows[0]).toMatchObject({ state: 'red', waiting: [] });
  });
});

describe('T-726 the Gaps list', () => {
  it('lists each gap.<field> amount of every refused day, ordered by date, store, field; ignores landed days and other keys', () => {
    const gaps = gapRowsOf(
      [
        link({ state: 'refused', v2Table: null, v2Id: null, reason: 'no v2 home', businessDate: '2026-12-03', v1Checks: { 'gap.otherPayments': '20.00', 'gap.plus.otherCollections': '150.50' } }),
        link({ state: 'refused', v2Table: null, v2Id: null, reason: 'x', businessDate: '2026-12-02', v1Checks: { 'gap.remittanceDiscrepancyOnline': 'not a number', something: 1 } }),
        link({ v1Checks: { 'gap.otherPayments': '5.00' } }),
        link({ state: 'refused', v2Table: null, v2Id: null, reason: 'plain refusal', v1Checks: null }),
      ],
      names,
    );
    expect(gaps).toEqual([
      { field: 'remittanceDiscrepancyOnline', storeId: 's1', storeName: 'Lipa', businessDate: '2026-12-02', amount: 'not a number' },
      { field: 'otherPayments', storeId: 's1', storeName: 'Lipa', businessDate: '2026-12-03', amount: '20.00' },
      { field: 'plus.otherCollections', storeId: 's1', storeName: 'Lipa', businessDate: '2026-12-03', amount: '150.50' },
    ]);
  });
});
