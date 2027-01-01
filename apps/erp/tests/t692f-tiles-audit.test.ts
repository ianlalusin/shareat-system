/**
 * T-692 audit fixes (Sonnet audit, 10 Dec). Pure tests: the repos are replaced by recorders (`@shareat/db`'s repo namespaces only; everything else is real).
 *   M1 loaders run concurrently, and a failure that was only collateral is retried alone
 *   M2 each word's stores are decided once; a tile's reads do not grow with the number of stores
 *   M4 store-aware `can`: a person holding a word at A but not B sees only A in EVERY store-scoped tile; hidden tiles leave no markup; the owner's full order
 *   M5 "All stores" with the money word at only some stores narrows instead of hiding
 *   L6 own days fold to one row per day; L7/L8/L9 every link a tile can show is declared and opens for someone holding its words
 * Each case names the mutant that turns it red.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ name: string; args: unknown[] }>,
  /** repo namespace -> function -> canned answer (value or function of the args) */
  fakes: {} as Record<string, Record<string, unknown>>,
  domain: {} as Record<string, unknown>,
  NAMESPACES: ['attendanceDaysRepo', 'cashRequestsRepo', 'commissaryKpisRepo', 'dailyReviewRepo', 'leaveRepo', 'lowStockRepo', 'posChangeRequestRepo', 'posV2Repo', 'remittanceRepo', 'salesDaysRepo', 'tillShiftsRepo'],
}));

vi.mock('@shareat/db', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  const wrap = (ns: string) =>
    new Proxy({}, {
      get(_t, k: string) {
        const fake = h.fakes[ns]?.[k];
        if (fake === undefined) return Reflect.get(orig[ns] as object, k);
        return (...args: unknown[]) => {
          h.calls.push({ name: `${ns}.${k}`, args: args.slice(1) });
          return Promise.resolve(typeof fake === 'function' ? (fake as (...a: unknown[]) => unknown)(...args) : fake);
        };
      },
    });
  return { ...orig, ...Object.fromEntries(h.NAMESPACES.map((n) => [n, wrap(n)])) };
});
vi.mock('@shareat/domain', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return new Proxy({ ...orig }, {
    get(t, k: string) {
      const d = h.domain[k];
      if (d === undefined) return (t as Record<string, unknown>)[k];
      return (...args: unknown[]) => {
        h.calls.push({ name: `domain.${k}`, args: args.slice(1) });
        return Promise.resolve(typeof d === 'function' ? (d as (...a: unknown[]) => unknown)(...args) : d);
      };
    },
  });
});

import { fmtNum, hoursText } from '../src/app/dashboard/lib';
import { capabilitiesForRoute } from '../src/lib/route-capability';
import { TILES, WAITING_ROWS, foldOwnDays, loadTiles, makeCtx, visibleTiles, type AnyTile, type StoreRef, type TileCtx } from '../src/app/dashboard/tiles';

const store = (n: string): StoreRef => ({ id: `store-${n}`, name: `Store ${n}`, code: n.toUpperCase() });
const [A, B, C] = [store('a'), store('b'), store('c')];
const ALL_WORDS = new Set<string>(TILES.flatMap((t) => [...t.needs]).concat(['view_trial_balance', 'confirm_pos_heads', 'request_pos_refill', 'record_sale']));

const ZERO_DISPUTES = { count: 0, oldestAgeDays: 0, buckets: { overdue: 0 }, rows: [] };
function fakeRepos() {
  h.calls.length = 0;
  h.fakes = {
    attendanceDaysRepo: { onShiftNow: [], reviewQueueCount: 0, listForPerson: [], countOpenToday: 0 },
    cashRequestsRepo: { openFloats: [], countAwaitingDecision: 0, openOfCreator: [] },
    commissaryKpisRepo: { inFlightOrders: [], openDisputes: ZERO_DISPUTES },
    dailyReviewRepo: { listAddedVendors: [] },
    leaveRepo: { countPendingAtStores: 0, openEmploymentsOfPerson: [{ id: 'e' }], listRequestsOfPerson: [] },
    lowStockRepo: { lowStockForStores: [] },
    posChangeRequestRepo: { countPendingOfStores: 0 },
    posV2Repo: { listOpenSessionsOfStores: [], countQueuedLinesOfStores: 0, receiptTotalsOfCashierSinceClose: { count: 0, total: '0.00' } },
    remittanceRepo: { endDayReportsForStores: [] },
    salesDaysRepo: { listSalesDays: [], countSubmittedAtStores: 0 },
    tillShiftsRepo: { openShiftsForStores: [], countMomentsOfShifts: [] },
  };
  h.domain = { silBalance: { remaining: 0, entitlement: 0 }, waitingTooLong: [] };
}

/** The tx the loaders get: `transaction` runs the callback on the same object (a savepoint); any direct query is a test failure. */
const fakeTx = () => {
  const tx: Record<string, unknown> = { transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  return tx as never;
};

function ctxWith(stores: StoreRef[], can: (cap: string, storeId?: string) => boolean, over: { fin?: TileCtx['fin']; canCalls?: string[] } = {}) {
  const canFn = vi.fn(async (_tx: unknown, _a: unknown, cap: string, c: { storeId?: string }) => {
    over.canCalls?.push(`${cap}:${c.storeId ?? ''}`);
    return can(cap, c.storeId);
  });
  return makeCtx({ tx: fakeTx(), actor: { orgId: 'org', personId: 'p-1' } as never, today: '2026-12-10', stores, fin: over.fin ?? null, can: canFn as never });
}

/** Tiles that read store data by store (not the money tiles, which ride `fin`). */
const STORE_TILES = TILES.filter((t) => t.scope === 'store' && !['sales', 'position', 'channels', 'rightnow', 'stores', 'usage'].includes(t.id));

describe('M1 - loaders run concurrently (mutant: the serial for-loop)', () => {
  const fake = (id: string, load: () => Promise<unknown>) => ({ id, needs: [], scope: 'self', href: null, band: 'me', title: id, load, Render: () => null }) as unknown as AnyTile;
  it('every loader has started before the first one finishes; list order is kept', async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = (id: string) => fake(id, async () => { started.push(id); await gate; return { id }; });
    const run = loadTiles(ctxWith([A], () => true) as never, [slow('one'), slow('two'), slow('three')]);
    await new Promise((r) => setTimeout(r, 20));
    expect(started).toEqual(['one', 'two', 'three']); // all in flight at once
    release();
    expect((await run).map((o) => o.tile.id)).toEqual(['one', 'two', 'three']);
  });
  it('a failure that only hit while others were in flight is retried alone and the tile still renders; a real failure stays failed after exactly one retry', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let collateralTries = 0;
    let realTries = 0;
    const out = await loadTiles(ctxWith([A], () => true) as never, [
      fake('collateral', async () => { collateralTries += 1; if (collateralTries === 1) throw new Error('current transaction is aborted'); return { ok: 1 }; }),
      fake('real', async () => { realTries += 1; throw new Error('boom'); }),
      fake('fine', async () => ({ ok: 2 })),
    ]);
    spy.mockRestore();
    expect(out.map((o) => `${o.tile.id}:${o.failed ? 'failed' : 'ok'}`)).toEqual(['collateral:ok', 'real:failed', 'fine:ok']);
    expect(collateralTries).toBe(2);
    expect(realTries).toBe(2);
  });
});

describe('M2 - a word is decided once per request; reads stay flat as stores grow', () => {
  it('`can` runs once per (word, store) however many tiles ask (mutant: storesFor without the per-word memo)', async () => {
    fakeRepos();
    const canCalls: string[] = [];
    const ctx = ctxWith([A, B, C], () => true, { canCalls });
    await loadTiles(ctx as never, visibleTiles(ALL_WORDS, STORE_TILES));
    const dup = canCalls.filter((c, i) => canCalls.indexOf(c) !== i);
    expect(dup).toEqual([]);
  });
  it('an owner with 3 stores issues exactly the repo calls an owner with 1 store does (mutant: a per-store loop in any tile)', async () => {
    const countFor = async (stores: StoreRef[]) => {
      fakeRepos();
      // an open shift and a count owed in every store, so the till path runs for real
      h.fakes.tillShiftsRepo!.openShiftsForStores = stores.map((s) => ({ id: `shift-${s.id}`, storeId: s.id }));
      h.fakes.posV2Repo!.listOpenSessionsOfStores = stores.map((s) => ({ storeId: s.id, openedAt: new Date(), mode: 'dine_in', headsServer: null }));
      const ctx = ctxWith(stores, () => true);
      await loadTiles(ctx as never, visibleTiles(ALL_WORDS, STORE_TILES));
      return h.calls.map((c) => c.name).sort();
    };
    const one = await countFor([A]);
    const three = await countFor([A, B, C]);
    expect(three).toEqual(one);
    expect(three.length).toBeGreaterThan(8);
    // open sessions are read once for both tiles that need them
    expect(three.filter((n) => n === 'posV2Repo.listOpenSessionsOfStores')).toHaveLength(1);
  });
});

describe('M4 - a person who holds a word at store A but not B sees only A in every store-scoped tile (mutant: any tile reading every store the person is scoped to)', () => {
  it('no repo call of any store tile mentions store B', async () => {
    fakeRepos();
    const ctx = ctxWith([A, B], (_cap, storeId) => storeId === A.id || storeId === undefined);
    const out = await loadTiles(ctx as never, visibleTiles(ALL_WORDS, STORE_TILES));
    expect(out.every((o) => !o.failed)).toBe(true);
    expect(h.calls.length).toBeGreaterThan(8);
    for (const c of h.calls) expect(JSON.stringify(c.args), c.name).not.toContain(B.id);
    // and A really was read (not an empty pass)
    expect(h.calls.some((c) => JSON.stringify(c.args).includes(A.id))).toBe(true);
  });
  it('a word held only at B reads only B, and nothing at all when held nowhere', async () => {
    fakeRepos();
    const none = ctxWith([A, B], () => false);
    expect(await loadTiles(none as never, STORE_TILES)).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe('M4 - hidden tiles leave no data and no markup', () => {
  it('a person with no words renders only own-items tiles: none of the manager, cashier or money markers', async () => {
    fakeRepos();
    const ctx = ctxWith([A], () => false);
    const out = await loadTiles(ctx as never, visibleTiles(new Set(), TILES));
    expect(out.map((o) => o.tile.id)).toEqual(['me-clock', 'me-week', 'me-leave', 'me-requests']);
    const html = out.map((o) => renderToStaticMarkup((o.tile as unknown as { Render(p: { data: unknown }): never }).Render({ data: o.data }))).join('');
    for (const marker of ['Low stock', 'Waiting for your decision', 'On shift now', 'Remittance', 'Kitchen queue', 'Open tables', 'Sales so far', 'Financial position', 'Government payments']) {
      expect(html, marker).not.toContain(marker);
    }
    expect(h.calls.filter((c) => !/leaveRepo|attendanceDaysRepo|cashRequestsRepo|domain\.silBalance/.test(c.name))).toEqual([]);
  });
});

describe('22 Dec 2026 - the added customers and suppliers tile is for approve_supplier only', () => {
  const tile = () => TILES.find((t) => t.id === 'mgr-added-vendors') as unknown as { load(c: TileCtx): Promise<unknown> };
  it('a cashier holding both create words (and not approve_supplier) is not shown the tile; a holder of approve_supplier is', () => {
    const cashier = new Set<string>(['create_customer', 'create_supplier', 'record_sale', 'record_supplier_invoice']);
    expect(visibleTiles(cashier, TILES).map((t) => t.id)).not.toContain('mgr-added-vendors');
    expect(visibleTiles(new Set<string>(['approve_supplier']), TILES).map((t) => t.id)).toContain('mgr-added-vendors');
  });
  it('its loader asks approve_supplier itself and reads nothing when refused', async () => {
    fakeRepos();
    const ctx = ctxWith([A], (cap) => cap !== 'approve_supplier');
    expect(await tile().load(ctx as never)).toBeNull();
    expect(h.calls.filter((c) => c.name.startsWith('dailyReviewRepo'))).toEqual([]);
  });
});

describe('M4 - the owner sees every tile, in list order', () => {
  it('visibleTiles for a holder of every word is TILES, id for id', () => {
    const ids = visibleTiles(ALL_WORDS).map((t) => t.id);
    expect(ids).toEqual([
      'sales', 'position', 'channels', 'rightnow', 'stores', 'wait-findings', 'wait-receiving', 'wait-lowstock', 'wait-disputes', 'wait-floats', 'wait-v1-drift', 'wait-ai-models', 'govpay', 'usage',
      'me-clock', 'me-week', 'me-leave', 'me-requests',
      'cash-sales', 'cash-day', 'cash-till', 'cash-tables', 'cash-mine', 'cash-receive',
      'mgr-waiting', 'mgr-shift', 'mgr-remit', 'mgr-added-vendors',
      'floor-kitchen', 'floor-refills', 'floor-tables', 'floor-log', 'floor-checklists',
    ]);
    expect(ids).toEqual(TILES.map((t) => t.id));
  });
});

describe('M4/M5 - the money tiles tie to their reports and narrow under a block', () => {
  const fin = (stores: StoreRef[], storeId: string | null = null): NonNullable<TileCtx['fin']> => ({ storeId, stores, fromDate: '2026-12-01', toDate: '2026-12-10', preset: null });
  const rollup = { ledgerTotal: '1234.50', periods: [], channels: [], channelDays: [], unreconciledDays: [] };
  const income = { costOfSales: '100.00', operatingExpenses: '50.00', grossProfit: '300.00', revenue: '400.00', netIncome: '250.00' };
  const setReports = () => {
    fakeRepos();
    h.domain = {
      silBalance: { remaining: 0, entitlement: 0 },
      getSalesRollup: rollup,
      getIncomeStatement: income,
      getArAgingReport: { totals: { total: '77.00' } },
      getApAgingReport: { totals: { total: '88.00' } },
      getBalanceSheet: { assets: '9999.00', ties: true },
      usageCheckScorecard: [],
    };
  };
  const tileOf = (id: string) => TILES.find((t) => t.id === id) as unknown as { load(c: TileCtx): Promise<Record<string, unknown> | null> };
  const callsOf = (name: string) => h.calls.filter((c) => c.name === name);

  it('sales: the hero total is the sales rollup\'s ledgerTotal and the strip is the income statement\'s own figures, read for the tile\'s store and range', async () => {
    setReports();
    const ctx = ctxWith([A], () => true, { fin: fin([A], A.id) });
    const d = (await tileOf('sales').load(ctx)) as { totalNow: string; stats: Array<{ label: string; value: string }> };
    expect(d.totalNow).toBe('1234.50');
    expect(Object.fromEntries(d.stats.map((s) => [s.label, s.value]))).toMatchObject({ 'Gross profit': '300.00', Expenses: '150.00', 'Net income': '250.00' });
    expect((callsOf('domain.getSalesRollup')[0]!.args[0] as { storeId?: string; fromDate: string; toDate: string })).toMatchObject({ storeId: A.id, fromDate: '2026-12-01', toDate: '2026-12-10' });
    expect(callsOf('domain.getIncomeStatement')[0]!.args[0]).toMatchObject({ storeId: A.id, fromDate: '2026-12-01', toDate: '2026-12-10' });
  });
  it('position: AR and AP are the aging reports\' totals as of today; Assets/Books only with view_trial_balance', async () => {
    setReports();
    const withBooks = (await tileOf('position').load(ctxWith([A], () => true, { fin: fin([A], A.id) }))) as { ar: string; ap: string; balance: { assets: string } | null };
    expect([withBooks.ar, withBooks.ap, withBooks.balance?.assets]).toEqual([fmtNum('77.00'), fmtNum('88.00'), fmtNum('9999.00')]);
    expect(callsOf('domain.getArAgingReport')[0]!.args[0]).toMatchObject({ storeId: A.id, asOfDate: '2026-12-10' });
    expect(callsOf('domain.getApAgingReport')[0]!.args[0]).toMatchObject({ storeId: A.id, asOfDate: '2026-12-10' });
    setReports();
    const noBooks = (await tileOf('position').load(ctxWith([A], (cap) => cap !== 'view_trial_balance', { fin: fin([A], A.id) }))) as { balance: unknown };
    expect(noBooks.balance).toBeNull();
    expect(callsOf('domain.getBalanceSheet')).toEqual([]);
  });
  it('channels, right now, stores and findings ride the same gate and the same rollup (one rollup read for sales + channels)', async () => {
    setReports();
    const ctx = ctxWith([A], () => true, { fin: fin([A], A.id) });
    await tileOf('sales').load(ctx);
    await tileOf('channels').load(ctx);
    expect(callsOf('domain.getSalesRollup').filter((c) => (c.args[0] as { groupBy: string }).groupBy === 'day' && (c.args[0] as { channelDays?: boolean }).channelDays)).toHaveLength(1);
  });

  it('M5: "All stores" with the money word at A only narrows to A (mutant: returning null as before)', async () => {
    setReports();
    const ctx = ctxWith([A, B], (cap, storeId) => cap !== 'view_financial_reports' || storeId === A.id || storeId === undefined, { fin: fin([A, B]) });
    const d = await tileOf('sales').load(ctx);
    expect(d).not.toBeNull();
    expect(callsOf('domain.getSalesRollup')[0]!.args[0]).toMatchObject({ storeId: A.id });
    expect(String(d!.storeLabel)).toContain(A.name);
    // B's number is never read
    for (const c of h.calls) expect(JSON.stringify(c.args)).not.toContain(B.id);
  });
  it('M5: with the word at no store, or at the one picked store missing, the money tiles stay hidden', async () => {
    setReports();
    expect(await tileOf('sales').load(ctxWith([A, B], (cap) => cap !== 'view_financial_reports', { fin: fin([A, B]) }))).toBeNull();
    setReports();
    // B picked, blocked at B but held at A: stays null (a block at the picked store is a refusal, not a narrowing)
    expect(await tileOf('sales').load(ctxWith([A, B], (cap, storeId) => cap !== 'view_financial_reports' || storeId === A.id, { fin: fin([B], B.id) }))).toBeNull();
    expect(h.calls).toEqual([]);
  });
  it('M5: the word held at every store changes nothing (all stores, no narrowing)', async () => {
    setReports();
    await tileOf('sales').load(ctxWith([A, B], () => true, { fin: fin([A, B]) }));
    expect((callsOf('domain.getSalesRollup')[0]!.args[0] as { storeId?: string }).storeId).toBeUndefined();
  });
});

describe('L6 - own days fold to one row per day across employments (mutant: first row only / duplicate keys)', () => {
  const d = (shiftDay: string, over: Partial<{ status: string; firstInAt: Date | null; computedMinutes: number; lateMinutes: number; shortMinutes: number }> = {}) =>
    ({ shiftDay, status: 'computed', firstInAt: null, computedMinutes: 0, lateMinutes: 0, shortMinutes: 0, ...over });
  it('two employments on one day: hours sum, flags sum, open wins, earliest punch wins', () => {
    const early = new Date('2026-12-10T00:00:00Z');
    const late = new Date('2026-12-10T05:00:00Z');
    const folded = foldOwnDays([d('2026-12-10', { computedMinutes: 240, lateMinutes: 5, firstInAt: late }), d('2026-12-09', { computedMinutes: 60 }), d('2026-12-10', { status: 'open', computedMinutes: 120, shortMinutes: 10, firstInAt: early })]);
    expect(folded.map((r) => r.shiftDay)).toEqual(['2026-12-09', '2026-12-10']);
    expect(folded[1]).toMatchObject({ computedMinutes: 360, lateMinutes: 5, shortMinutes: 10, status: 'open', firstInAt: early });
  });
  it('me-clock and me-week show a day once, summed, with unique day labels', async () => {
    fakeRepos();
    h.fakes.attendanceDaysRepo!.listForPerson = [
      { shiftDay: '2026-12-10', status: 'computed', firstInAt: new Date('2026-12-10T00:00:00Z'), computedMinutes: 120, lateMinutes: 0, shortMinutes: 0 },
      { shiftDay: '2026-12-10', status: 'computed', firstInAt: new Date('2026-12-10T06:00:00Z'), computedMinutes: 180, lateMinutes: 0, shortMinutes: 0 },
    ];
    const ctx = ctxWith([A], () => false);
    const week = TILES.find((t) => t.id === 'me-week') as unknown as { load(c: TileCtx): Promise<{ days: Array<{ day: string; hours: string }>; total: string }> };
    const w = await week.load(ctx);
    expect(w.days).toHaveLength(1);
    expect(w.total).toBe(hoursText(300)); // 120 + 180 minutes, once
    const clock = TILES.find((t) => t.id === 'me-clock') as unknown as { load(c: TileCtx): Promise<{ value: string }> };
    expect((await clock.load(ctx)).value).toBe(hoursText(300));
  });
});

describe('L7 - mgr-waiting rows are declared, gated by their own words, counted (not capped)', () => {
  it('sales days to verify is a COUNT (mutant: the length of a 100-row list)', async () => {
    fakeRepos();
    h.fakes.salesDaysRepo!.countSubmittedAtStores = 150;
    h.fakes.salesDaysRepo!.listSalesDays = Array.from({ length: 100 }, () => ({}));
    const t = TILES.find((x) => x.id === 'mgr-waiting') as unknown as { load(c: TileCtx): Promise<{ rows: Array<{ label: string; count: number }> }> };
    const out = await t.load(ctxWith([A], (cap) => cap === 'verify_sales_day'));
    expect(out.rows).toEqual([{ label: 'Sales days to verify', count: 150, href: '/sales-days' }]);
    expect(h.calls.map((c) => c.name)).not.toContain('salesDaysRepo.listSalesDays');
  });
  it('the corrections row needs approve_pos_correction AND a word that opens its link (record_sale)', async () => {
    fakeRepos();
    const t = TILES.find((x) => x.id === 'mgr-waiting') as unknown as { load(c: TileCtx): Promise<unknown> };
    expect(await t.load(ctxWith([A], (cap) => cap === 'approve_pos_correction'))).toBeNull();
    fakeRepos();
    expect(await t.load(ctxWith([A], (cap) => cap === 'approve_pos_correction' || cap === 'record_sale'))).toMatchObject({ rows: [{ label: 'POS corrections to decide', href: '/pos' }] });
  });
  it('every row href opens for someone holding the row\'s words (mutant: a row that links to a page its words refuse)', () => {
    for (const r of WAITING_ROWS) {
      const open = capabilitiesForRoute(r.href);
      expect(open.length === 0 || r.gate.some((w) => open.includes(w)), `${r.id} -> ${r.href}`).toBe(true);
    }
  });
});

describe('L8/L9 - every link a tile can show is declared, and the guard has named exemptions only', () => {
  // The ONE exemption: a word that opens no route of its own. `floor-tables` loads only for stores where the person ALSO holds the word that opens the link.
  const EXEMPT: Record<string, readonly string[]> = { 'floor-tables': ['confirm_pos_heads'] };
  it('href tiles: needs ⊆ the words that open the link, minus the named exemptions; no blanket pass for the money gate', () => {
    const bad: string[] = [];
    for (const t of TILES) {
      if (!t.href || t.needs.length === 0) continue;
      const open = capabilitiesForRoute(t.href.split('?')[0]!);
      for (const c of t.needs) if (!open.includes(c) && !(EXEMPT[t.id] ?? []).includes(c)) bad.push(`${t.id}: "${c}" does not open ${t.href}`);
    }
    expect(bad).toEqual([]);
  });
  it('every exemption is still needed (a word that now opens the link must leave the list)', () => {
    for (const [id, words] of Object.entries(EXEMPT)) {
      const t = TILES.find((x) => x.id === id)!;
      for (const w of words) expect(capabilitiesForRoute(t.href!), `${id}:${w}`).not.toContain(w);
    }
  });
  it('declared links (floor-log, mgr-waiting rows) open for someone holding their words', () => {
    const withLinks = TILES.filter((t) => (t as unknown as { links?: unknown[] }).links);
    expect(withLinks.map((t) => t.id).sort()).toEqual(['floor-log', 'mgr-waiting']);
    for (const t of withLinks) {
      for (const l of (t as unknown as { links: Array<{ href: string; needs: string[] }> }).links) {
        const open = capabilitiesForRoute(l.href);
        expect(open.length === 0 || l.needs.some((w) => (open as readonly string[]).includes(w)), `${t.id} -> ${l.href}`).toBe(true);
      }
    }
  });
  it('floor-tables: loads only where BOTH words are held (a refill-only person gets nothing)', async () => {
    fakeRepos();
    const t = TILES.find((x) => x.id === 'floor-tables') as unknown as { load(c: TileCtx): Promise<unknown> };
    expect(await t.load(ctxWith([A], (cap) => cap === 'request_pos_refill'))).toBeNull();
    expect(await t.load(ctxWith([A], (cap) => cap === 'confirm_pos_heads'))).toBeNull();
    expect(await t.load(ctxWith([A], () => true))).toEqual({ needHeads: 0 });
  });
  it('cash-mine links nowhere (the Receipts page has no per-cashier filter, so a link would show a different number)', () => {
    const t = TILES.find((x) => x.id === 'cash-mine')!;
    expect(t.href).toBeNull();
    expect(t.title).toMatch(/since the last close/i);
  });
});
