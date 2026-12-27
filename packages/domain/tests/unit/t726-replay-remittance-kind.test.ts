import { describe, expect, it } from 'vitest';
import type { Tx } from '@shareat/db';
import { hasRemittance, liveShortageCharge, remittanceKind } from '../../src/replay/remittance';
import { readFileSync } from 'node:fs';
import { DEFAULT_REPLAY_KINDS, REPLAY_KINDS } from '../../src/replay/kinds';
import { accountLinkFor } from '../../src/replay/sales-day';

/** T-726 R1a: what the remittance kind reads from a v1 day, and the refusals decided before any database call. */
const store = { storeId: 's1', name: 'Lipa', v1StoreId: 'V1S1' };
const doc = (date: string, data: Record<string, unknown>) => ({ path: `stores/V1S1/salesDays/${date}`, data });

describe('T-726 remittance kind: reading v1', () => {
  it('is registered after the sales_day kind, so a replay lands the day first and a wipe removes the remittance first', () => {
    expect(REPLAY_KINDS['remittance']).toBe(remittanceKind);
    expect(remittanceKind.order).toBeGreaterThan(REPLAY_KINDS['sales_day']!.order);
  });

  it('a day carries a remittance when v1 has cash handed over or a remitted time; a voided or untouched day does not', () => {
    expect(hasRemittance({ actualRemittanceCash: 900 })).toBe(true);
    expect(hasRemittance({ remittedAt: 1765000000000 })).toBe(true);
    expect(hasRemittance({ totalSales: 900 })).toBe(false);
    expect(hasRemittance({ actualRemittanceCash: 0, remittedAt: null })).toBe(false);
    expect(hasRemittance({ status: 'voided', actualRemittanceCash: 900 })).toBe(false);
  });

  it('lists the days v1 remitted or moved money out of the drawer, with only the day fields and that day transfers, read-only', async () => {
    const calls: unknown[][] = [];
    const move = { businessDate: '2026-12-02', sourceAccountId: 'cash__cashier', status: 'posted' };
    const lister = {
      list: async (...a: unknown[]) => (calls.push(a), [doc('2026-12-01', { actualRemittanceCash: 500, totalSales: 9 }), doc('2026-12-02', { totalSales: 9 }), doc('2026-12-03', { totalSales: 9 })]),
      sampleFieldType: async () => 'string',
      listByField: async (...a: unknown[]) => (calls.push(a), [{ path: 'stores/V1S1/transfers/t1', data: move }]),
    };
    const out = await remittanceKind.listV1(lister as never, store, '2026-12-01', '2026-12-31');
    expect(out.map((d) => d.data)).toEqual([{ actualRemittanceCash: 500, transfers: [] }, { transfers: [move] }]);
    expect(calls).toEqual([['stores/V1S1/salesDays', '2026-12-01', '2026-12-31'], ['stores/V1S1/transfers', 'businessDate', '2026-12-01', '2026-12-31']]);
  });

  it('the v1 amount is cash plus online handed over (legacy-float rule); none when both are zero', () => {
    expect(remittanceKind.v1Amount(doc('2026-12-01', { actualRemittanceCash: 81912.31999999999, actualRemittanceOnline: 100 }))).toBe('82012.32');
    expect(remittanceKind.v1Amount(doc('2026-12-01', { remittedAt: 1 }))).toBeNull();
    expect(remittanceKind.v1BusinessDate(doc('2026-12-01', {}))).toBe('2026-12-01');
  });

  it('a day with no transfer and no figure is skipped before anything is read', async () => {
    const out = await remittanceKind.land({} as Tx, { personId: 'p', orgId: 'o' }, store, doc('2026-12-01', { remittedAt: 1 }), {});
    expect(out).toEqual({ refused: 'no money moved in v1' });
  });
});

describe('T-726 remittance kind: shortage charges', () => {
  it('a live charge in the charges array names the staff; a voided one does not', () => {
    expect(liveShortageCharge({ shortageCharges: [{ staffId: 'u1', staffName: 'Ana', amount: 5 }] })).toEqual({ staffId: 'u1', staffName: 'Ana' });
    expect(liveShortageCharge({ shortageCharges: [{ staffId: 'u1', voidedAt: 1765000000000 }] })).toBeNull();
    expect(liveShortageCharge({ shortageCharges: [{ staffId: 'u1', status: 'voided' }, { staffId: 'u2' }] })).toEqual({ staffId: 'u2', staffName: '' });
  });
  it('the single legacy charge fields count only when charged and not voided', () => {
    expect(liveShortageCharge({ shortageChargeStatus: 'charged', shortageChargedToStaffId: 'u1', shortageChargedToStaffName: 'Ana' })).toEqual({ staffId: 'u1', staffName: 'Ana' });
    expect(liveShortageCharge({ shortageChargeStatus: 'charged', shortageChargedToStaffId: 'u1', shortageChargeVoidedAt: 1 })).toBeNull();
    expect(liveShortageCharge({})).toBeNull();
  });
});

describe('T-726 review: the default replay kind is sales_day only', () => {
  it('DEFAULT_REPLAY_KINDS is sales_day alone, and the ERP button and the script both take it (a remittance moves money: explicit choice only)', () => {
    expect(DEFAULT_REPLAY_KINDS).toEqual(['sales_day']);
    expect(readFileSync(new URL('../../../../apps/erp/src/app/replay/actions.ts', import.meta.url), 'utf8')).toContain("mode === 'replay' ? [...DEFAULT_REPLAY_KINDS]");
    expect(readFileSync(new URL('../../../../scripts/replay.ts', import.meta.url), 'utf8')).toContain('scriptArg(\'kinds\') ?? DEFAULT_REPLAY_KINDS.join');
  });
});

describe('T-726 review: a v1 account link is read for THIS store', () => {
  const links = [
    { v1Id: 'A', v1StoreId: 'OTHER', v2Id: 'x' },
    { v1Id: 'A', v1StoreId: 'V1S1', v2Id: 'mine' },
    { v1Id: 'B', v1StoreId: '', v2Id: 'org' },
    { v1Id: 'C', v1StoreId: 'OTHER', v2Id: 'y' },
  ];
  it("prefers this store's link, falls back to an org-level one, and never takes another store's", () => {
    expect(accountLinkFor(links, 'A', 'V1S1')?.v2Id).toBe('mine');
    expect(accountLinkFor(links, 'B', 'V1S1')?.v2Id).toBe('org');
    expect(accountLinkFor(links, 'C', 'V1S1')).toBeUndefined();
  });
});
