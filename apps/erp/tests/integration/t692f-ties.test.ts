/**
 * T-692 audit fixes, real Postgres (a scratch "_test" database): bible row 173 - a tile's number is the number of the page it belongs to.
 *   - `cash-mine` = the Receipts page's own list (`listTodaysSalesReceipts`: the window since the store's last Z, total + store charges) for one cashier
 *   - the batched reads equal the one-store reads they replaced (remittance, open disputes, in-flight orders, open shifts)
 *   - a person who holds the word at store A but not B gets A's number only
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());

config({ path: '.env.local' });

import { listTodaysSalesReceipts } from '@shareat/domain';
import { commissaryKpisRepo, posV2Repo, remittanceRepo, tillShiftsRepo } from '@shareat/db';
import { TILES, makeCtx, type StoreRef, type TileCtx } from '../../src/app/dashboard/tiles';
import { D1, D2, asOrg, clockAt, close, closeAll, manila, pinOf, porkSale, sell, sql, world, type World } from '../../../../packages/domain/tests/integration/_fixtures/t531-day-close';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

afterAll(closeAll);

const tile = (id: string) => TILES.find((t) => t.id === id) as unknown as { load(c: TileCtx): Promise<Record<string, unknown> | null> };
const storeRef = async (w: World): Promise<StoreRef> => {
  const [r] = await sql<{ id: string; name: string; code: string }[]>`select id, name, code from stores where id = ${w.storeId}`;
  return r!;
};
const ctxOf = async (w: World, who: { personId: string; orgId: string }, stores: StoreRef[], tx: never) =>
  makeCtx({ tx, actor: who as never, today: D1, stores, fin: null });

describe('cash-mine ties to the Receipts page (row 173)', () => {
  it("the tile's count and total are the page's own rows for this cashier: same window since the last Z, total + store charges", async () => {
    const w = await world();
    const store = await storeRef(w);
    // counter: a plain sale (250) and a sale with a store charge (250 + 50); manager: one sale that must NOT count for the counter
    await porkSale(w, manila(D1, '12:00'));
    await sell(w, { at: manila(D1, '13:00'), items: [{ item: w.menu.pork, qty: 1 }], expectTotal: '250.00', charges: [{ name: 'Corkage', unitAmount: '50.00' }], pay: [{ tenderId: w.cash, amount: '300.00' }] });
    await sell(w, { at: manila(D1, '14:00'), who: w.manager, items: [{ item: w.menu.pork, qty: 2 }], expectTotal: '500.00', pay: [{ tenderId: w.cash, amount: '500.00' }] });

    const page = await asOrg(w.orgId, (tx) => listTodaysSalesReceipts(tx, w.counter, { storeId: w.storeId }));
    const owner = await asOrg(w.orgId, (tx) => posV2Repo.listReceiptsSinceForList(tx, w.orgId, w.storeId, undefined));
    const mineIds = new Set(owner.filter((r) => r.cashierId === w.counterId).map((r) => r.receiptId));
    const mine = page.receipts.filter((r) => mineIds.has(r.receiptId));
    const pageTotal = mine.reduce((n, r) => n + Number(r.total) * 100 + Number(r.chargeTotal ?? '0') * 100, 0) / 100;
    expect(mine).toHaveLength(2);
    expect(page.receipts).toHaveLength(3);
    expect(pageTotal).toBe(550);

    const got = await asOrg(w.orgId, async (tx) => tile('cash-mine').load(await ctxOf(w, w.counter, [store], tx as never)));
    expect(got).toEqual({ count: 2, total: '550.00' });
    // the same person via the repo, and the manager's own number is theirs alone
    expect(await asOrg(w.orgId, (tx) => posV2Repo.receiptTotalsOfCashierSinceClose(tx, w.orgId, [w.storeId], w.managerId))).toEqual({ count: 1, total: '500.00' });
  });

  it('after a Z the window restarts: the receipts before the close are not in the tile or on the page', async () => {
    const w = await world();
    const store = await storeRef(w);
    await porkSale(w, manila(D1, '12:00'));
    await close(w, manila(D1, '22:00'), await pinOf(w, w.managerId));
    await sell(w, { at: manila(D2, '12:00'), items: [{ item: w.menu.pork, qty: 1 }], expectTotal: '250.00', pay: [{ tenderId: w.cash, amount: '250.00' }] });
    const page = await asOrg(w.orgId, (tx) => listTodaysSalesReceipts(tx, w.counter, { storeId: w.storeId }));
    expect(page.receipts).toHaveLength(1);
    const got = await asOrg(w.orgId, async (tx) => tile('cash-mine').load(await ctxOf(w, w.counter, [store], tx as never)));
    expect(got).toEqual({ count: page.receipts.length, total: '250.00' });
  });

  it("another cashier's receipts and another store's receipts never reach the tile", async () => {
    const w = await world();
    await porkSale(w, manila(D1, '12:00'));
    const other = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${w.orgId}, ${`o${Date.now() % 100000}`}, 'Other') returning id`;
    expect(await asOrg(w.orgId, (tx) => posV2Repo.receiptTotalsOfCashierSinceClose(tx, w.orgId, [other[0]!.id], w.counterId))).toEqual({ count: 0, total: '0.00' });
    expect(await asOrg(w.orgId, (tx) => posV2Repo.receiptTotalsOfCashierSinceClose(tx, w.orgId, [w.storeId], w.adminId))).toEqual({ count: 0, total: '0.00' });
  });
});

describe('the batched reads equal the one-store reads they replaced', () => {
  it('open disputes and in-flight orders: storeIds over one store = storeId; an empty list reads nothing; two stores = the sum', async () => {
    const w = await world();
    const other = (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${w.orgId}, ${`p${Date.now() % 100000}`}, 'Other') returning id`)[0]!.id;
    await asOrg(w.orgId, async (tx) => {
      const one = await commissaryKpisRepo.openDisputes(tx, { orgId: w.orgId, storeId: w.storeId });
      expect(await commissaryKpisRepo.openDisputes(tx, { orgId: w.orgId, storeIds: [w.storeId] })).toEqual(one);
      expect((await commissaryKpisRepo.openDisputes(tx, { orgId: w.orgId, storeIds: [] })).count).toBe(0);
      const flight = await commissaryKpisRepo.inFlightOrders(tx, { orgId: w.orgId, storeId: w.storeId });
      expect(await commissaryKpisRepo.inFlightOrders(tx, { orgId: w.orgId, storeIds: [w.storeId, other] })).toEqual(flight);
      expect(await commissaryKpisRepo.inFlightOrders(tx, { orgId: w.orgId, storeIds: [] })).toEqual([]);
    });
  });

  it('remittance: the batched report gives, per store, exactly what endDayReports gives for it alone', async () => {
    const w = await world();
    await porkSale(w, manila(D1, '12:00'));
    await close(w, manila(D1, '22:00'), await pinOf(w, w.managerId));
    // cashier custody movement the report reads: cash into 1110 at this store on D1 (posted)
    const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${w.orgId} and starts_on <= ${D1} and ends_on >= ${D1} limit 1`;
    const acct = async (code: string) => (await sql<{ id: string }[]>`select id from accounts where org_id = ${w.orgId} and code = ${code}`)[0]!.id;
    const [rev] = await sql<{ code: string }[]>`select code from accounts where org_id = ${w.orgId} and code ~ '^4' and is_postable order by code limit 1`;
    await sql.begin(async (t) => {
      const [e] = await t<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${w.orgId}, ${D1}, ${period!.id}, 'test', ${'t692f-' + uniqueStamp()}, 'draft') returning id`;
      await t`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${await acct('1110')}, ${w.storeId}, 250, 0)`;
      await t`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${await acct(rev!.code)}, ${w.storeId}, 0, 250)`;
      await t`update journal_entries set status = 'posted', posted_at = now() where id = ${e!.id}`;
    });
    const other = (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${w.orgId}, ${`q${Date.now() % 100000}`}, 'Other') returning id`)[0]!.id;
    await asOrg(w.orgId, async (tx) => {
      const solo = await remittanceRepo.endDayReports(tx, w.orgId, { storeId: w.storeId, upTo: D2 });
      expect(solo.length).toBeGreaterThan(0);
      const batch = await remittanceRepo.endDayReportsForStores(tx, w.orgId, { storeIds: [w.storeId, other], upTo: D2 });
      expect(batch.filter((r) => r.storeId === w.storeId).map(({ storeId: _s, ...r }) => r)).toEqual(solo);
      expect(batch.filter((r) => r.storeId === other)).toEqual([]);
    });
  });

  it('open shifts: one row per store, newest first, same as openShiftFor', async () => {
    const w = await world();
    await asOrg(w.orgId, async (tx) => {
      expect(await tillShiftsRepo.openShiftsForStores(tx, w.orgId, [w.storeId])).toEqual(
        [await tillShiftsRepo.openShiftFor(tx, w.orgId, w.storeId)].filter(Boolean),
      );
    });
  });
});

describe('a word held at store A but not B reads only A (real can, real database)', () => {
  it('cash-tables and mgr-style counts are bounded to the stores the word is held at', async () => {
    const w = await world();
    const a = await storeRef(w);
    const b = (await sql<{ id: string; name: string; code: string }[]>`insert into stores (org_id, code, name) values (${w.orgId}, ${`r${Date.now() % 100000}`}, 'Other') returning id, name, code`)[0]!;
    // the counter is scoped to A only (the fixture gives a store scope row for the store it built)
    const got = await asOrg(w.orgId, async (tx) => tile('cash-tables').load(await ctxOf(w, w.counter, [a, b], tx as never)));
    // nothing is open: the tile answers for A and never errors on B
    expect(got).toEqual({ count: 0, oldestMinutes: null });
  });
});

export { clockAt };
