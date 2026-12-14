import { describe, expect, it } from 'vitest';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import { buildMatchRows } from '../../src/replay/match-rows';
import { CHANGED_IN_V1 } from '../../src/replay/constants';

const link = (o: Partial<V1ReplayLinkRow>): V1ReplayLinkRow =>
  ({ id: 'l', orgId: 'o', runId: 'r', kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', v1Path: 'p', v1Hash: 'h', state: 'landed', v2Table: 'sales_days', v2Id: 'd', reason: null, v1Amount: '1000.00', createdAt: new Date(), ...o }) as V1ReplayLinkRow;
const names = new Map([['s1', 'Lipa'], ['s2', 'Malvar']]);

describe('T-725 match math: green only when count and amount agree to the centavo, with nothing refused or changed', () => {
  it('equal count and amount is green', () => {
    const rows = buildMatchRows({ links: [link({})], v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' }], storeNames: names });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'green', v1Count: 1, v2Count: 1, v1Amount: '1000.00', v2Amount: '1000.00', refused: 0, storeName: 'Lipa' });
  });

  it('one centavo apart is red, and the difference is v2 minus v1', () => {
    const rows = buildMatchRows({ links: [link({ v1Amount: '1000.00' })], v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '999.99' }], storeNames: names });
    expect(rows[0]!.state).toBe('red');
    expect(rows[0]!.difference).toBe('-0.01');
  });

  it('a refused record makes its day red even when the landed ones agree (zero refused is part of green)', () => {
    const rows = buildMatchRows({
      links: [link({ v1Path: 'a' }), link({ v1Path: 'b', state: 'refused', v2Table: null, v2Id: null, reason: 'no v2 home for less', v1Amount: '0.00' })],
      v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' }],
      storeNames: names,
    });
    expect(rows[0]).toMatchObject({ state: 'red', refused: 1, v1Count: 2, v2Count: 1 });
  });

  it('a landed record flagged changed in v1 is red', () => {
    const rows = buildMatchRows({ links: [link({ reason: CHANGED_IN_V1 })], v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 1, amount: '1000.00' }], storeNames: names });
    expect(rows[0]).toMatchObject({ state: 'red', changed: 1, refused: 0 });
  });

  it('v2 holding something v1 does not (a stray day) is red', () => {
    const rows = buildMatchRows({ links: [], v2: [{ kind: 'sales_day', storeId: 's2', businessDate: '2026-12-02', count: 1, amount: '50.00' }], storeNames: names });
    expect(rows[0]).toMatchObject({ state: 'red', v1Count: 0, v2Count: 1, storeName: 'Malvar' });
  });

  it('amounts add as centavos, not floats: 0.1 + 0.2 on one day equals 0.30', () => {
    const rows = buildMatchRows({
      links: [link({ v1Path: 'a', v1Amount: '0.10' }), link({ v1Path: 'b', v1Amount: '0.20' })],
      v2: [{ kind: 'sales_day', storeId: 's1', businessDate: '2026-12-01', count: 2, amount: '0.30' }],
      storeNames: names,
    });
    expect(rows[0]).toMatchObject({ state: 'green', v1Amount: '0.30' });
  });

  it('rows come out by date, then store name', () => {
    const rows = buildMatchRows({
      links: [link({ storeId: 's2', businessDate: '2026-12-01', v1Path: 'x' }), link({ storeId: 's1', businessDate: '2026-12-01', v1Path: 'y' }), link({ storeId: 's1', businessDate: '2026-11-30', v1Path: 'z' })],
      v2: [],
      storeNames: names,
    });
    expect(rows.map((r) => `${r.businessDate} ${r.storeName}`)).toEqual(['2026-11-30 Lipa', '2026-12-01 Lipa', '2026-12-01 Malvar']);
  });
});
