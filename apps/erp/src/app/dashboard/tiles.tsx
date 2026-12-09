/**
 * T-692 — the dashboard is a LIST OF TILES, not an engine. One ordered array (`TILES`); `page.tsx` only maps it, so a new tile is one entry.
 *
 * Each tile names the words it `needs` (ANY-OF), loads its own numbers on the server, and links to the screen those numbers come from.
 * The page shows only the tiles the person holds, only for their stores.
 *
 * ## Rules that are load-bearing
 *  1. ⛔ **The capability is checked INSIDE the loader too** (`ctx.storesFor` / `ctx.can`, which are the domain's own `can()`), so a loader called for a
 *     person without the word returns `null` and runs no query. The `visibleTiles` filter is presentation (the same note as `navHrefAllowed`): hidden data
 *     never reaches the browser because it is never loaded, not even in the page's serialised props.
 *  2. `needs` come from the link: `needs ⊆ capabilitiesForRoute(href)` (guard test), so a tile never shows a link that refuses. Named exemptions: none.
 *  3. Bible row 173: a tile calls the SAME named query function the linked screen calls (no counter table, no cache, no listener, §4.2 rule 7).
 *  4. A `scope: 'self'` loader takes the person from the session (`ctx.actor.personId`) and has no person or store parameter.
 *  5. No write path: every tile is a number + a link; each destination gates itself.
 *
 * The order of `TILES` is the page order. The original T-387/T-211 tiles come first in their ORIGINAL order (Ian, 6 Dec: the layout at `/` stays as it was).
 */
// busiest-first: exempt (Ian, 6 Dec: the dashboard keeps its original layout: the sales hero first, Waiting on you last of the original tiles; new bands follow in list order)
import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  getApAgingReport, getArAgingReport, getBalanceSheet, getIncomeStatement, getSalesRollup, silBalance, usageCheckScorecard,
} from '@shareat/domain';
import {
  attendanceDaysRepo, cashRequestsRepo, commissaryKpisRepo, leaveRepo, lowStockRepo, posChangeRequestRepo, posV2Repo, remittanceRepo, salesDaysRepo, tillShiftsRepo,
  type Tx,
} from '@shareat/db';
import { can, type Actor, type Capability } from '@shareat/auth';
import { add, compare, isZero, money, negate, subtract, ZERO } from '@shareat/core/money';
import { addDays, formatBusinessDateTime, formatBusinessDayLong, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { capabilitiesForRoute } from '@/lib/route-capability';
import { EmptyState } from '@/components/reports/EmptyState';
import { HeroNumber } from '@/components/dashboard/HeroNumber';
import { SalesLine } from '@/components/dashboard/SalesLine';
import { StoreBars } from '@/components/dashboard/StoreBars';
import { seriesColor } from '@/components/dashboard/chart-colors';
import { ChannelDonut } from '@/components/dashboard/ChannelDonut';
import { OutlineCount } from '@/components/dashboard/OutlineCount';
import { RightNowBand } from '@/components/dashboard/RightNowBand';
import { MetricStrip } from '@/components/dashboard/MetricStrip';
import { StatCard } from '@/components/dashboard/StatCard';
import { NothingWaiting, TileCard } from '@/components/dashboard/TileCard';
import { monthWords, statutoryTileFor } from '../payroll/statutory-payments/lib';
import { findingsFor, lastCompletedPeriod } from '../findings/lib';
import { nextMomentFor } from '../till/lib';
import { dayCount, eachDay, fmtNum, hoursText, previousRange, shortDay, weekStart } from './lib';

// ---------------------------------------------------------------------------------------------------------------------
// The shapes

export type TileScope = 'org' | 'store' | 'self';
/** Which wrapper the page puts consecutive tiles of one band in (the original page's own sections, then the new bands). */
export type BandId = 'sales' | 'position' | 'ops' | 'wait' | 'govpay' | 'usage' | 'me' | 'store' | 'mgr' | 'floor';

export interface StoreRef {
  id: string;
  name: string;
  code: string;
}

export interface TileCtx {
  tx: Tx;
  actor: Actor;
  today: string;
  /** The financial range and its store, set only when the person holds `view_financial_reports` (the `reportScope` result); null otherwise. */
  fin: { storeId: string | null; stores: StoreRef[]; fromDate: string; toDate: string; preset: string | null } | null;
  /** Every store the person holds (`scopedStores`). */
  stores: readonly StoreRef[];
  /** The domain's own `can()`, memoised for this request. Org-scoped words pass no store. */
  can(capability: Capability, storeId?: string): Promise<boolean>;
  /** The stores (narrowed to the picked store when there is one) where the person holds ANY of `needs`. Empty: nothing to read. */
  storesFor(needs: readonly Capability[]): Promise<StoreRef[]>;
  /** Run `fn` once per request per key: tiles that share a read (the sales rollup) share the promise, never a second query. */
  once<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

export interface Tile<D = unknown> {
  id: string;
  /** ANY-OF. An empty list means "every signed-in person" and is allowed only for `scope: 'self'`. */
  needs: readonly Capability[];
  scope: TileScope;
  /** The screen the number comes from; null for an own read-only line with no screen behind it. */
  href: string | null;
  band: BandId;
  /** Only the `ops` band has two columns. */
  slot?: 'left' | 'right';
  /** The tile's title, used by the "Could not load" card and the page's aria. */
  title: string;
  /** Null: the person may not see it (or has nothing it applies to). Runs no query for a person without a word in `needs`. */
  load(ctx: TileCtx): Promise<D | null>;
  Render(props: { data: D }): ReactNode;
}
export type AnyTile = Tile<never>;
const tile = <D,>(t: Tile<D>): AnyTile => t as unknown as AnyTile;

/** Pure: the tiles this held set may see. Presentation only; every `load` re-checks. */
export function visibleTiles(held: ReadonlySet<string>, tiles: readonly AnyTile[] = TILES): AnyTile[] {
  return tiles.filter((t) => t.needs.length === 0 || t.needs.some((c) => held.has(c)));
}

export type TileOutcome = { tile: AnyTile; data: unknown; failed: false } | { tile: AnyTile; data: null; failed: true };

/**
 * Loads every tile in list order. Each loader runs in its own SAVEPOINT, so a throwing tile cannot poison the transaction: it comes back `failed`
 * ("Could not load") and the rest still render. A tile that returns null is simply absent.
 */
export async function loadTiles(base: Omit<TileCtx, 'tx'> & { tx: Tx }, tiles: readonly AnyTile[]): Promise<TileOutcome[]> {
  const out: TileOutcome[] = [];
  for (const t of tiles) {
    try {
      const data = await base.tx.transaction(async (sp) => (t as unknown as Tile<unknown>).load({ ...base, tx: sp as unknown as Tx }));
      if (data !== null) out.push({ tile: t, data, failed: false });
    } catch (err) {
      console.error(`dashboard tile ${t.id} failed`, err);
      out.push({ tile: t, data: null, failed: true });
    }
  }
  return out;
}

/** The ctx a request builds once: memoised `can`, store narrowing, shared reads. */
export function makeCtx(input: {
  tx: Tx; actor: Actor; today: string; fin: TileCtx['fin']; stores: readonly StoreRef[]; can?: (tx: Tx, actor: Actor, cap: Capability, ctx: { storeId?: string }) => Promise<boolean>;
}): TileCtx {
  const decide = input.can ?? can;
  const canMemo = new Map<string, Promise<boolean>>();
  const onceMemo = new Map<string, Promise<unknown>>();
  const self: TileCtx = {
    tx: input.tx,
    actor: input.actor,
    today: input.today,
    fin: input.fin,
    stores: input.stores,
    can(capability, storeId) {
      const key = `${capability}:${storeId ?? ''}`;
      let p = canMemo.get(key);
      if (!p) {
        p = decide(self.tx, input.actor, capability, storeId ? { storeId } : {});
        canMemo.set(key, p);
      }
      return p;
    },
    async storesFor(needs) {
      const pool = input.fin ? input.fin.stores : input.stores;
      const ok: StoreRef[] = [];
      for (const s of pool) {
        for (const c of needs) {
          if (await self.can(c, s.id)) {
            ok.push(s);
            break;
          }
        }
      }
      return ok;
    },
    once(key, fn) {
      let p = onceMemo.get(key);
      if (!p) {
        p = fn();
        onceMemo.set(key, p);
      }
      return p as Promise<never>;
    },
  };
  return self;
}

const words = (href: string): readonly Capability[] => capabilitiesForRoute(href);
const peso = (n: string | number) => `₱${fmtNum(n)}`;
const FIN: readonly Capability[] = ['view_financial_reports'];

/** The financial tiles' gate: the `reportScope` result AND the domain's `can()` at every store it covers (rule 1). Null when either is missing. */
async function finGate(ctx: TileCtx): Promise<NonNullable<TileCtx['fin']> | null> {
  const fin = ctx.fin;
  if (!fin) return null;
  const ok = await ctx.storesFor(FIN);
  if (fin.stores.length === 0 ? !(await ctx.can('view_financial_reports')) : fin.stores.some((s) => !ok.some((o) => o.id === s.id))) return null;
  return fin;
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. The original tiles, moved with NO behaviour change (S1)

export const sectionHead = (title: string, note: string) => (
  <div className="flex items-center gap-4 border-t-2 border-ink pt-2">
    <h2 className="m-0 font-display text-3xl font-bold leading-none">{title}</h2>
    <span className="text-sm text-muted">{note}</span>
  </div>
);

// ---- sales (hero, stat strip, day line) ----
interface SalesData {
  storeLabel: string; rangeText: string; days: number; against: string; totalNow: string; pct: string | null; diff: string; up: boolean; lede: string | undefined;
  stats: Array<{ label: string; value: string; note: string; href: string }>;
  points: Array<Record<string, unknown>>; showLines: boolean;
  lines: Array<{ key: string; name: string; color: string; dashed: boolean; values: Array<number | null> }>;
  legend: Array<{ key: string; name: string; color: string; dashed: boolean }>;
  note: string | undefined; curName: string; prevName: string; peakText: string; peakLabel: string;
}

function salesRollupNow(ctx: TileCtx, fin: NonNullable<TileCtx['fin']>) {
  return ctx.once('salesNow', () =>
    getSalesRollup(ctx.tx, { orgId: ctx.actor.orgId, storeId: fin.storeId ?? undefined, fromDate: fin.fromDate, toDate: fin.toDate, groupBy: 'day', channelDays: true }),
  );
}

const storeLabelOf = (fin: NonNullable<TileCtx['fin']>) =>
  fin.storeId ? (fin.stores[0] ? `${fin.stores[0].name} (${fin.stores[0].code})` : fin.storeId) : 'All stores';
const rangeTextOf = (fin: NonNullable<TileCtx['fin']>) => {
  const days = dayCount(fin.fromDate, fin.toDate);
  return days === 1 ? shortDay(fin.fromDate) : `${shortDay(fin.fromDate)} to ${shortDay(fin.toDate)}`;
};

const salesTile = tile<SalesData>({
  id: 'sales', title: 'Sales', needs: FIN, scope: 'store', href: '/reports/sales-rollup', band: 'sales',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin) return null;
    const { orgId } = ctx.actor;
    const storeId = fin.storeId ?? undefined;
    const prev = previousRange(fin.fromDate, fin.toDate);
    const days = dayCount(fin.fromDate, fin.toDate);
    const [incomeStatement, salesNow, salesPrev] = await Promise.all([
      getIncomeStatement(ctx.tx, { orgId, storeId, fromDate: fin.fromDate, toDate: fin.toDate }),
      salesRollupNow(ctx, fin),
      getSalesRollup(ctx.tx, { orgId, storeId, fromDate: prev.from, toDate: prev.to, groupBy: 'day' }),
    ]);
    const rangeText = rangeTextOf(fin);
    const totalExpenses = add(incomeStatement.costOfSales, incomeStatement.operatingExpenses);
    const totalNow = money(salesNow.ledgerTotal);
    const totalPrev = money(salesPrev.ledgerTotal);
    const diff = subtract(totalNow, totalPrev);
    const up = compare(diff, ZERO) !== -1;
    const pctNum = !isZero(totalPrev) ? (Number(diff) / Number(totalPrev)) * 100 : null;
    const pct = pctNum === null ? null : `${Math.abs(pctNum).toFixed(1).replace(/\.0$/, '')}%`;
    const against = days === 1 ? 'the day before' : `the previous ${days} days`;
    const byDay = (rows: Array<{ period: string | null; total: string }>) => {
      const m = new Map<string, number>();
      for (const r of rows) if (r.period) m.set(r.period, (m.get(r.period) ?? 0) + Number(r.total));
      return m;
    };
    const nowMap = byDay(salesNow.periods);
    const prevMap = byDay(salesPrev.periods);
    const nowDays = eachDay(fin.fromDate, fin.toDate);
    const prevDays = eachDay(prev.from, prev.to);
    const points = nowDays.map((d, i) => ({
      label: shortDay(d), day: shortDay(d, true), text: fmtNum(nowMap.get(d) ?? 0), current: nowMap.get(d) ?? 0, previous: prevMap.get(prevDays[i]!) ?? 0,
    }));
    let peakIdx = -1;
    points.forEach((p, i) => {
      if (p.current > 0 && (peakIdx < 0 || p.current > points[peakIdx]!.current)) peakIdx = i;
    });
    const lede = peakIdx >= 0 && days > 1 ? `Busiest day was ${shortDay(nowDays[peakIdx]!, true)} at ₱${fmtNum(points[peakIdx]!.current)}.` : undefined;
    const hidden = new Set(salesNow.unreconciledDays ?? []);
    const dayBlocks = new Map<string, NonNullable<typeof salesNow.channelDays>[number]['channels']>();
    for (const d of salesNow.channelDays ?? []) dayBlocks.set(d.day, d.channels);
    const lines = salesNow.channels.map((c, i) => {
      const key = c.channelId ?? 'pos-corrections';
      return {
        key, name: c.channelName, color: seriesColor(i), dashed: c.channelId === null,
        values: nowDays.map((d) => (hidden.has(d) ? null : Number((dayBlocks.get(d) ?? []).find((b) => (b.channelId ?? 'pos-corrections') === key)?.total ?? 0))),
      };
    });
    const showLines = (salesNow.channelDays ?? []).length > 0;
    const legend = lines.map((l) => ({ key: l.key, name: l.name, color: l.color, dashed: l.dashed }));
    points.forEach((p, i) => {
      (p as { channels?: unknown }).channels = lines
        .filter((l) => l.values[i] !== null && l.values[i] !== 0)
        .map((l) => ({ name: l.name, color: l.color, text: fmtNum(l.values[i]!) }));
    });
    const hiddenDays = nowDays.filter((d) => hidden.has(d));
    return {
      storeLabel: storeLabelOf(fin), rangeText, days, against, totalNow: String(totalNow), pct, diff: String(up ? diff : negate(diff)), up, lede,
      stats: [
        { label: 'Average a day', value: fmtNum(Number(totalNow) / days), note: `over ${days} ${days === 1 ? 'day' : 'days'}`, href: '/reports/sales-rollup' },
        {
          label: 'Gross profit', value: fmtNum(incomeStatement.grossProfit),
          note: isZero(incomeStatement.revenue) ? rangeText : `${((Number(incomeStatement.grossProfit) / Number(incomeStatement.revenue)) * 100).toFixed(1)}% of revenue`,
          href: '/reports/income-statement',
        },
        { label: 'Expenses', value: fmtNum(totalExpenses), note: rangeText, href: '/reports/income-statement' },
        { label: 'Net income', value: fmtNum(incomeStatement.netIncome), note: rangeText, href: '/reports/income-statement' },
      ],
      points: points as unknown as Array<Record<string, unknown>>, showLines, lines, legend,
      note: hiddenDays.length > 0 ? `The channel split does not match the ledger on ${hiddenDays.map((d) => shortDay(d, true)).join(', ')}; those channel lines break there.` : undefined,
      curName: rangeText,
      prevName: `${shortDay(prev.from)}${days === 1 ? '' : ` to ${shortDay(prev.to)}`}`,
      peakText: peakIdx >= 0 ? fmtNum(points[peakIdx]!.current) : fmtNum(0),
      peakLabel: peakIdx >= 0 ? `${shortDay(nowDays[peakIdx]!, true)} · busiest day` : 'no sales yet',
    };
  },
  Render({ data: d }) {
    const diffNum = Number(d.diff);
    return (
      <section className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <HeroNumber
            kicker={`Sales · ${d.rangeText} · ${d.storeLabel.toLowerCase()}`}
            value={Number(d.totalNow)}
            text={fmtNum(d.totalNow)}
            delta={{ same: diffNum === 0, pct: d.pct, abs: fmtNum(diffNum), up: d.up, against: d.against }}
            lede={d.lede}
          />
          <MetricStrip label="Sales summary">
            {d.stats.map((s) => (
              <StatCard key={s.label} {...s} className="border-b sm:border-r sm:even:border-r-0" />
            ))}
          </MetricStrip>
        </div>
        <SalesLine
          points={d.points as never}
          chartLabel={`Sales per day, ${d.rangeText}, against ${d.against}${d.showLines ? `; lines by channel: ${d.legend.map((l) => l.name).join(', ')}` : ''}`}
          lines={d.showLines ? d.lines : undefined}
          legend={d.showLines ? d.legend : undefined}
          note={d.note}
          curName={d.curName}
          prevName={d.prevName}
          peakText={d.peakText}
          peakLabel={d.peakLabel}
        />
      </section>
    );
  },
});

// ---- position (AR, AP; Assets and Books only for view_trial_balance: DEF-1012) ----
interface PositionData {
  today: string; ar: string; ap: string; balance: { assets: string; ties: boolean } | null;
}
const positionTile = tile<PositionData>({
  id: 'position', title: 'Financial position', needs: FIN, scope: 'store', href: '/reports/ar-aging', band: 'position',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin) return null;
    const { orgId } = ctx.actor;
    const storeId = fin.storeId ?? undefined;
    // DEF-1012: Assets and Books link `/reports/balance-sheet` (view_trial_balance). A manager does not hold it, so the two cards are not loaded or shown without it.
    const mayBooks = await ctx.can('view_trial_balance');
    const [arAging, apAging, balanceSheet] = await Promise.all([
      getArAgingReport(ctx.tx, { orgId, storeId, asOfDate: ctx.today }),
      getApAgingReport(ctx.tx, { orgId, storeId, asOfDate: ctx.today }),
      mayBooks ? getBalanceSheet(ctx.tx, { orgId, storeId, asOfDate: ctx.today }) : Promise.resolve(null),
    ]);
    return {
      today: ctx.today, ar: fmtNum(arAging.totals.total), ap: fmtNum(apAging.totals.total),
      balance: balanceSheet ? { assets: fmtNum(balanceSheet.assets), ties: balanceSheet.ties } : null,
    };
  },
  Render({ data: d }) {
    const cards = [
      { label: 'AR outstanding', value: d.ar, note: `as of ${shortDay(d.today)}`, href: '/reports/ar-aging', currency: true },
      { label: 'AP outstanding', value: d.ap, note: `as of ${shortDay(d.today)}`, href: '/reports/ap-aging', currency: true },
      ...(d.balance
        ? [
            { label: 'Assets', value: d.balance.assets, note: `as of ${shortDay(d.today)}`, href: '/reports/balance-sheet', currency: true },
            { label: 'Books', value: d.balance.ties ? 'Ties' : 'DOES NOT TIE', currency: false, note: 'Assets = liabilities + equity', href: '/reports/balance-sheet' },
          ]
        : []),
    ];
    return (
      <MetricStrip label="Financial position" columns={d.balance ? 4 : 2}>
        {cards.map((s) => (
          <StatCard key={s.label} {...s} className="sm:border-r sm:last:border-r-0" />
        ))}
      </MetricStrip>
    );
  },
});

// ---- channels ----
interface ChannelsData { rows: Array<{ color: string | undefined; id: string; name: string; value: number; text: string }>; fromDate: string; toDate: string }
const channelsTile = tile<ChannelsData>({
  id: 'channels', title: 'By channel', needs: FIN, scope: 'store', href: '/reports/sales-rollup', band: 'ops', slot: 'left',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin) return null;
    const salesNow = await salesRollupNow(ctx, fin);
    return {
      fromDate: fin.fromDate, toDate: fin.toDate,
      rows: salesNow.channels.map((c, i) => ({ color: seriesColor(i), id: c.channelId ?? c.channelName, name: c.channelName, value: Number(c.total), text: fmtNum(c.total) })),
    };
  },
  Render({ data: d }) {
    return d.rows.length > 0 ? (
      <ChannelDonut rows={d.rows} subtitle="where the orders came from" />
    ) : (
      <div className="flex flex-col gap-4">
        <h2 className="m-0 border-t-2 border-ink pt-2 font-display text-3xl font-bold leading-none">By channel</h2>
        <EmptyState message={`No sales from ${formatBusinessDayLong(d.fromDate)} to ${formatBusinessDayLong(d.toDate)}.`} />
      </div>
    );
  },
});

// ---- right now ----
interface RightNowData { onShift: number; onTheRoad: number; receivedNote: string }
const rightNowTile = tile<RightNowData>({
  id: 'rightnow', title: 'Right now', needs: FIN, scope: 'store', href: '/commissary/orders', band: 'ops', slot: 'right',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin) return null;
    const { orgId } = ctx.actor;
    const storeId = fin.storeId ?? undefined;
    const [onShift, inFlight, received] = await Promise.all([
      attendanceDaysRepo.countOpenToday(ctx.tx, orgId, fin.stores.map((s) => s.id)),
      // ⭐ T-212. No per-store loop: `storeId: null` is "org-wide" in one query, and `reportScope` only yields an undefined `storeId` to somebody scoped to the whole org.
      commissaryKpisRepo.inFlightOrders(ctx.tx, { orgId, storeId }),
      commissaryKpisRepo.receivedInRange(ctx.tx, { orgId, storeId, fromDate: fin.fromDate, toDate: fin.toDate }),
    ]);
    const onTheRoad = inFlight.filter((r) => r.stage === 'dispatched').reduce((n, r) => n + r.orderCount, 0);
    return { onShift, onTheRoad, receivedNote: `₱${fmtNum(received.goodsReceivedValue)} received from commissary, ${rangeTextOf(fin)}` };
  },
  Render: ({ data: d }) => <RightNowBand onShift={d.onShift} onTheRoad={d.onTheRoad} receivedNote={d.receivedNote} />,
});

// ---- stores (only with more than one store) ----
interface StoreBarsData { rows: Array<{ id: string; name: string; value: number; text: string }>; subtitle: string }
const storesTile = tile<StoreBarsData>({
  id: 'stores', title: 'Stores', needs: FIN, scope: 'store', href: '/reports/sales-rollup', band: 'ops', slot: 'right',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin || fin.stores.length < 2) return null;
    const byStore = await getSalesRollup(ctx.tx, { orgId: ctx.actor.orgId, storeId: fin.storeId ?? undefined, fromDate: fin.fromDate, toDate: fin.toDate, groupBy: 'store' });
    return {
      subtitle: `share of ${rangeTextOf(fin)}`,
      rows: fin.stores.map((s) => {
        const v = byStore.periods.filter((p) => p.storeId === s.id).reduce((n, p) => n + Number(p.total), 0);
        return { id: s.id, name: s.name, value: v, text: fmtNum(v) };
      }),
    };
  },
  Render: ({ data: d }) => <StoreBars rows={d.rows} subtitle={d.subtitle} />,
});

// ---- the Waiting on you row (consecutive `wait-*` tiles share one section) ----
const waitFindings = tile<{ count: number; hint: string }>({
  id: 'wait-findings', title: 'Findings', needs: FIN, scope: 'org', href: '/findings', band: 'wait',
  async load(ctx) {
    if (!(await finGate(ctx))) return null;
    const period = lastCompletedPeriod();
    const { feed } = await findingsFor(ctx.actor.orgId, period);
    return {
      count: feed.findings.filter((f) => f.severity === 'hard' && f.status === 'open').length,
      hint: `serious, open · ${formatBusinessDateTime(new Date(`${period}-01T00:00:00+08:00`), { month: 'long', year: 'numeric' })}`,
    };
  },
  Render: ({ data: d }) => <OutlineCount href="/findings" count={d.count} label="Findings" hint={d.hint} />,
});

const LOW_STOCK_HREF = '/inventory/low-stock';
const waitLowStock = tile<{ count: number }>({
  id: 'wait-lowstock', title: 'Low stock', needs: words(LOW_STOCK_HREF), scope: 'store', href: LOW_STOCK_HREF, band: 'wait',
  async load(ctx) {
    const stores = await ctx.storesFor(words(LOW_STOCK_HREF));
    if (stores.length === 0) return null;
    // T-602 S6-7: one query for every store, not one per store.
    return { count: (await lowStockRepo.lowStockForStores(ctx.tx, ctx.actor.orgId, stores.map((s) => s.id))).length };
  },
  Render: ({ data: d }) => <OutlineCount href={LOW_STOCK_HREF} count={d.count} label="Low stock" hint="items below reorder" />,
});

const DISPUTES_HREF = '/commissary/discrepancies';
const waitDisputes = tile<{ count: number; hint: string }>({
  id: 'wait-disputes', title: 'Open disputes', needs: words(DISPUTES_HREF), scope: 'store', href: DISPUTES_HREF, band: 'wait',
  async load(ctx) {
    const stores = await ctx.storesFor(words(DISPUTES_HREF));
    if (stores.length === 0) return null;
    const { orgId } = ctx.actor;
    let count = 0;
    let oldest = 0;
    let overdue = 0;
    if (ctx.fin && stores.length === ctx.fin.stores.length) {
      // The financial dashboard's own call, unchanged (`storeId: null` is org-wide, reachable only by someone who covers the whole org).
      const d = await commissaryKpisRepo.openDisputes(ctx.tx, { orgId, storeId: ctx.fin.storeId ?? undefined });
      ({ count, oldestAgeDays: oldest } = d);
      overdue = d.buckets.overdue;
    } else {
      // Never `storeId: null` for somebody who does not hold every store: one query per store they hold.
      for (const s of stores) {
        const d = await commissaryKpisRepo.openDisputes(ctx.tx, { orgId, storeId: s.id });
        count += d.count;
        oldest = Math.max(oldest, d.oldestAgeDays ?? 0);
        overdue += d.buckets.overdue;
      }
    }
    return { count, hint: count > 0 ? `oldest ${oldest}d` + (overdue > 0 ? `, ${overdue} past 15 days` : '') : 'none open' };
  },
  Render: ({ data: d }) => <OutlineCount href={DISPUTES_HREF} count={d.count} label="Open disputes" hint={d.hint} />,
});

const FLOATS_HREF = '/cash-requests';
const waitFloats = tile<{ count: number }>({
  id: 'wait-floats', title: 'Open floats', needs: words(FLOATS_HREF), scope: 'store', href: FLOATS_HREF, band: 'wait',
  async load(ctx) {
    const stores = await ctx.storesFor(words(FLOATS_HREF));
    if (stores.length === 0) return null;
    const inScope = new Set(stores.map((s) => s.id));
    return { count: (await cashRequestsRepo.openFloats(ctx.tx, ctx.actor.orgId)).filter((f) => inScope.has(f.storeId)).length };
  },
  Render: ({ data: d }) => <OutlineCount href={FLOATS_HREF} count={d.count} label="Open floats" hint="cash requests awaiting liquidation" />,
});

// ---- Government payments ----
type GovData = NonNullable<Awaited<ReturnType<typeof statutoryTileFor>>>;
const govPayTile = tile<GovData>({
  id: 'govpay', title: 'Government payments', needs: ['remit_statutory'], scope: 'org', href: '/payroll/statutory-payments', band: 'govpay',
  // T-193 S6: null for anyone who does not hold remit_statutory - the tile is for the accountant, never a manager. `statutoryTileFor` holds that word itself.
  // Rule 1: the loader asks too (`statutoryTileFor` opens its own transaction and asks again), so a person without the word costs no query at all.
  load: async (ctx) => ((await ctx.can('remit_statutory')) ? statutoryTileFor(ctx.actor, ctx.today) : null),
  Render({ data: govTile }) {
    return (
      <section aria-label="Government payments" className="flex flex-col gap-2">
        {sectionHead('Government payments', 'SSS, PhilHealth, Pag-IBIG and BIR · owed and not yet paid')}
        <MetricStrip label="Government payments owed" columns={4}>
          {[
            { label: 'Owed to government', value: `₱${fmtNum(govTile.totalOutstanding)}`, currency: false, note: 'not yet paid', href: '/payroll/statutory-payments' },
            { label: 'Overdue', value: `₱${fmtNum(govTile.totalOverdue)}`, currency: false, note: 'past the due date', href: '/payroll/statutory-payments' },
            {
              label: 'Oldest unpaid month',
              value: govTile.oldestUnpaidMonth ? monthWords(govTile.oldestUnpaidMonth) : 'None',
              currency: false,
              note: govTile.oldestUnpaidMonth ? 'still owed' : 'everything is paid',
              href: '/payroll/statutory-payments',
            },
            {
              label: 'Agencies owed', value: String(govTile.agencies.length), currency: false,
              note: govTile.agencies.map((a) => a.agency.toUpperCase()).join(', ') || 'none', href: '/payroll/statutory-payments',
            },
          ].map((s) => (
            <StatCard key={s.label} {...s} className="sm:border-r sm:last:border-r-0" />
          ))}
        </MetricStrip>
        {govTile.agencies.some((a) => a.noDueDay) ? (
          <p className="text-sm text-muted">
            No due day set for {govTile.agencies.filter((a) => a.noDueDay).map((a) => a.agency.toUpperCase()).join(', ')}, so overdue cannot be told.{' '}
            <Link href="/payroll/rates" className="inline-flex min-h-6 items-center underline underline-offset-2">
              Set it under Employer numbers
            </Link>
          </p>
        ) : null}
      </section>
    );
  },
});

// ---- Usage check ----
type UsageRows = Awaited<ReturnType<typeof usageCheckScorecard>>;
const usageTile = tile<{ rows: UsageRows; rangeText: string }>({
  id: 'usage', title: 'Usage check', needs: FIN, scope: 'store', href: null, band: 'usage',
  async load(ctx) {
    const fin = await finGate(ctx);
    if (!fin) return null;
    // T-401 S6: how many of the POS usage drafts a manager posted versus how many the system auto-posted.
    const all = await usageCheckScorecard(ctx.tx, ctx.actor, { from: fin.fromDate, to: fin.toDate });
    const inScope = new Set(fin.stores.map((s) => s.id));
    const rows = all.filter((r) => inScope.has(r.storeId));
    return rows.length > 0 ? { rows, rangeText: rangeTextOf(fin) } : null;
  },
  Render({ data: { rows, rangeText } }) {
    return (
      <section className="flex flex-col gap-2">
        {sectionHead('Usage check', `POS usage drafts · ${rangeText}`)}
        <div className="overflow-x-auto">
          <table aria-label="POS usage drafts" className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 pr-4 font-medium">Store</th>
                <th className="py-1 pr-4 text-right font-medium">Drafts from POS</th>
                <th className="py-1 pr-4 text-right font-medium">Posted by a manager</th>
                <th className="py-1 pr-4 text-right font-medium">Auto-posted</th>
                <th className="py-1 text-right font-medium">Auto-posted %</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.storeId} className="border-t border-surface-border">
                  <td className="py-1 pr-4">{r.storeName}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{r.pullDrafts}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{r.postedByManager}</td>
                  <td className="py-1 pr-4 text-right tabular-nums">{r.autoPosted}</td>
                  <td className="py-1 text-right tabular-nums">{r.autoPostedPct.toFixed(0)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. Own items (scope 'self': every active person with an employment). The person is `ctx.actor.personId`; no person or store parameter exists.

const OWN_DAYS = (ctx: TileCtx, from: string, to: string) =>
  ctx.once(`own-days:${from}:${to}`, () => attendanceDaysRepo.listForPerson(ctx.tx, ctx.actor.orgId, ctx.actor.personId, from, to));
const hasEmployment = (ctx: TileCtx) =>
  ctx.once('own-employment', async () => (await leaveRepo.openEmploymentsOfPerson(ctx.tx, ctx.actor.orgId, ctx.actor.personId)).length > 0);
const clockTime = (d: Date) => formatBusinessDateTime(d, { hour: 'numeric', minute: '2-digit' });

const meClock = tile<{ line: string; value: string }>({
  id: 'me-clock', title: 'Today at work', needs: [], scope: 'self', href: null, band: 'me',
  async load(ctx) {
    if (!(await hasEmployment(ctx))) return null;
    const [day] = await OWN_DAYS(ctx, ctx.today, ctx.today);
    if (!day) return { value: 'Not clocked in', line: 'No punch yet today' };
    if (day.status === 'open') return { value: day.firstInAt ? `In at ${clockTime(day.firstInAt)}` : 'Clocked in', line: 'Still on the clock' };
    return { value: hoursText(day.computedMinutes), line: day.firstInAt ? `Hours today · in at ${clockTime(day.firstInAt)}` : 'Hours today' };
  },
  Render: ({ data: d }) => <TileCard id="me-clock" kicker="Today at work" value={d.value} line={d.line} />,
});

const meWeek = tile<{ days: Array<{ day: string; hours: string; flags: string }>; total: string }>({
  id: 'me-week', title: 'My week', needs: [], scope: 'self', href: null, band: 'me',
  async load(ctx) {
    if (!(await hasEmployment(ctx))) return null;
    const rows = await OWN_DAYS(ctx, weekStart(ctx.today), ctx.today);
    return {
      total: hoursText(rows.reduce((n, r) => n + r.computedMinutes, 0)),
      days: [...rows].reverse().map((r) => ({
        day: shortDay(r.shiftDay, true),
        hours: hoursText(r.computedMinutes),
        flags: [r.lateMinutes > 0 ? `late ${r.lateMinutes} min` : '', r.shortMinutes > 0 ? `short ${r.shortMinutes} min` : '', r.status === 'open' ? 'on the clock' : ''].filter(Boolean).join(', '),
      })),
    };
  },
  Render({ data: d }) {
    if (d.days.length === 0) return <NothingWaiting id="me-week" kicker="My week" line="No days worked yet this week" />;
    return (
      <TileCard id="me-week" kicker="My week" value={`${d.total} hours`}>
        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
          {d.days.map((r) => (
            <li key={r.day} className="flex justify-between gap-4">
              <span>{r.day}</span>
              <span className="tabular-nums text-muted">{r.hours}{r.flags ? ` · ${r.flags}` : ''}</span>
            </li>
          ))}
        </ul>
      </TileCard>
    );
  },
});

const meLeave = tile<{ remaining: number; entitlement: number; pending: number }>({
  id: 'me-leave', title: 'My leave', needs: [], scope: 'self', href: '/attendance/leave', band: 'me',
  async load(ctx) {
    if (!(await hasEmployment(ctx))) return null;
    const { orgId, personId } = ctx.actor;
    const [bal, mine] = await Promise.all([
      silBalance(ctx.tx, ctx.actor, { personId, year: Number(ctx.today.slice(0, 4)) }),
      leaveRepo.listRequestsOfPerson(ctx.tx, orgId, personId),
    ]);
    return { remaining: bal.remaining, entitlement: bal.entitlement, pending: mine.filter((r) => r.status === 'pending').length };
  },
  Render: ({ data: d }) => (
    <TileCard
      id="me-leave" kicker="My leave" value={`${d.remaining} of ${d.entitlement} days left`}
      line={d.pending > 0 ? `${d.pending} ${d.pending === 1 ? 'request' : 'requests'} waiting for a decision` : 'No requests waiting'}
      href="/attendance/leave" action="Ask for leave"
    />
  ),
});

const meRequests = tile<{ asked: number; approved: number; held: number }>({
  id: 'me-requests', title: 'My requests', needs: [], scope: 'self', href: FLOATS_HREF, band: 'me',
  async load(ctx) {
    if (!(await hasEmployment(ctx))) return null;
    const open = await cashRequestsRepo.openOfCreator(ctx.tx, ctx.actor.orgId, ctx.actor.personId);
    return {
      asked: open.filter((r) => r.status === 'requested').length,
      approved: open.filter((r) => r.status === 'approved').length,
      held: open.filter((r) => r.status === 'released').length,
    };
  },
  Render({ data: d }) {
    const total = d.asked + d.approved + d.held;
    if (total === 0) return <NothingWaiting id="me-requests" kicker="My cash requests" line="Nothing waiting" />;
    return (
      <TileCard
        id="me-requests" kicker="My cash requests" value={String(total)}
        line={[d.asked ? `${d.asked} waiting for approval` : '', d.approved ? `${d.approved} approved` : '', d.held ? `${d.held} still in my hands` : ''].filter(Boolean).join(' · ')}
        href={FLOATS_HREF} action="Open cash requests"
      />
    );
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. At my store (cashier). Store-scoped: each reads only stores where the person holds one of the tile's words.

const SALES_DAYS_HREF = '/sales-days';
/** One read for `cash-sales` and `cash-day`: the day rows `/sales-days` lists, narrowed to today. */
const todaysDays = (ctx: TileCtx, storeIds: string[]) =>
  ctx.once(`today-days:${storeIds.join(',')}`, async () =>
    (await salesDaysRepo.listSalesDays(ctx.tx, { orgId: ctx.actor.orgId, storeIds, limit: 200 })).filter((r) => r.businessDate === ctx.today),
  );

const cashSales = tile<{ total: string | null; stores: number }>({
  id: 'cash-sales', title: 'Sales so far today', needs: ['submit_sales_day'], scope: 'store', href: SALES_DAYS_HREF, band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['submit_sales_day']);
    if (stores.length === 0) return null;
    const rows = await todaysDays(ctx, stores.map((s) => s.id));
    // Ian, 6 Dec (Q3): a cashier sees the store's sales so far today. The same day total the `/sales-days` list already shows this person.
    return { total: rows.length ? rows.reduce((n, r) => n + Number(r.totalSales), 0).toFixed(2) : null, stores: stores.length };
  },
  Render: ({ data: d }) => (
    <TileCard
      id="cash-sales" kicker="Sales so far today" value={d.total === null ? 'Nothing yet' : peso(d.total)}
      line={d.total === null ? 'No sales day has figures yet' : d.stores > 1 ? `across ${d.stores} stores` : 'at your store'}
      href={SALES_DAYS_HREF} action="Open sales days"
    />
  ),
});

const cashDay = tile<{ line: string }>({
  id: 'cash-day', title: "Today's sales day", needs: ['submit_sales_day'], scope: 'store', href: SALES_DAYS_HREF, band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['submit_sales_day']);
    if (stores.length === 0) return null;
    const rows = await todaysDays(ctx, stores.map((s) => s.id));
    const by = (st: string) => rows.filter((r) => r.status === st).length;
    if (rows.length === 0) return { line: 'Not started' };
    const parts = [by('open') ? `${by('open')} open` : '', by('submitted') ? `${by('submitted')} waiting for verification` : '', by('verified') ? `${by('verified')} verified` : ''].filter(Boolean);
    return { line: parts.join(' · ') || 'Not started' };
  },
  Render: ({ data: d }) => <TileCard id="cash-day" kicker="Today's sales day" value={d.line} href={SALES_DAYS_HREF} action="Open sales day" />,
});

const cashTill = tile<{ open: number; owed: number; stores: number }>({
  id: 'cash-till', title: 'My till', needs: ['record_till_count'], scope: 'store', href: '/till', band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['record_till_count']);
    if (stores.length === 0) return null;
    const { orgId } = ctx.actor;
    let open = 0;
    let owed = 0;
    for (const s of stores) {
      const shift = await tillShiftsRepo.openShiftFor(ctx.tx, orgId, s.id);
      if (!shift) continue;
      open += 1;
      const [counts, accounts] = await Promise.all([tillShiftsRepo.countsFor(ctx.tx, shift.id), tillShiftsRepo.countableAccounts(ctx.tx, orgId, s.id)]);
      if (nextMomentFor(counts, accounts) !== null) owed += 1;
    }
    return { open, owed, stores: stores.length };
  },
  Render: ({ data: d }) => (
    <TileCard
      id="cash-till" kicker="My till" value={d.open === 0 ? 'No shift open' : `${d.open} open`}
      line={d.owed > 0 ? 'A count is owed' : d.open > 0 ? 'Counts are up to date' : 'Open a shift to count the till'}
      href="/till" action={d.owed > 0 ? 'Count the till' : 'Open the till'}
    />
  ),
});

const cashTables = tile<{ count: number; oldestMinutes: number | null }>({
  id: 'cash-tables', title: 'Open tables', needs: ['record_sale'], scope: 'store', href: '/pos', band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['record_sale']);
    if (stores.length === 0) return null;
    const lists = await Promise.all(stores.map((s) => posV2Repo.listOpenSessions(ctx.tx, ctx.actor.orgId, s.id)));
    const sessions = lists.flat();
    const oldest = sessions.reduce<Date | null>((o, s) => (o === null || s.openedAt < o ? s.openedAt : o), null);
    return { count: sessions.length, oldestMinutes: oldest ? Math.max(0, Math.round((Date.now() - oldest.getTime()) / 60_000)) : null };
  },
  Render: ({ data: d }) => (
    <TileCard
      id="cash-tables" kicker="Open tables" value={String(d.count)}
      line={d.oldestMinutes === null ? 'No table is open' : `Longest open ${d.oldestMinutes} min`}
      href="/pos" action="Open POS"
    />
  ),
});

const cashMine = tile<{ count: number; total: string }>({
  id: 'cash-mine', title: 'My receipts today', needs: ['record_sale'], scope: 'store', href: '/pos/receipts', band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['record_sale']);
    if (stores.length === 0) return null;
    // Own cashier only: the session's person, never a parameter.
    return posV2Repo.receiptTotalsOfCashier(ctx.tx, ctx.actor.orgId, stores.map((s) => s.id), ctx.actor.personId, ctx.today);
  },
  Render({ data: d }) {
    if (d.count === 0) return <NothingWaiting id="cash-mine" kicker="My receipts today" line="No receipts from you yet today" />;
    return <TileCard id="cash-mine" kicker="My receipts today" value={peso(d.total)} line={`${d.count} ${d.count === 1 ? 'receipt' : 'receipts'}`} href="/pos/receipts" action="Open receipts" />;
  },
});

// `receive_delivery` does NOT open /commissary/orders (it opens /inventory/deliveries/inbound), so the tile needs `confirm_receipt`, the word that does: the guard `needs ⊆ route words`.
const RECEIVE_HREF = '/commissary/orders';
const cashReceive = tile<{ onTheWay: number }>({
  id: 'cash-receive', title: 'Goods on the way', needs: ['confirm_receipt'], scope: 'store', href: RECEIVE_HREF, band: 'store',
  async load(ctx) {
    const stores = await ctx.storesFor(['confirm_receipt']);
    if (stores.length === 0) return null;
    let onTheWay = 0;
    for (const s of stores) {
      const rows = await commissaryKpisRepo.inFlightOrders(ctx.tx, { orgId: ctx.actor.orgId, storeId: s.id });
      onTheWay += rows.filter((r) => r.stage === 'dispatched').reduce((n, r) => n + r.orderCount, 0);
    }
    return { onTheWay };
  },
  Render({ data: d }) {
    if (d.onTheWay === 0) return <NothingWaiting id="cash-receive" kicker="Goods on the way" line="Nothing on the way" />;
    return <TileCard id="cash-receive" kicker="Goods on the way" value={String(d.onTheWay)} line={d.onTheWay === 1 ? 'order dispatched to your store' : 'orders dispatched to your stores'} href={RECEIVE_HREF} action="Open orders" />;
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Manager tiles (S2)

const ATTENDANCE_HREF = '/attendance';
/** The review queue looks back two weeks, the window the attendance review screen opens on. */
const REVIEW_DAYS = 14;
const reviewFrom = (today: string) => addDays(parseBusinessDate(today), -(REVIEW_DAYS - 1));

interface WaitingRow { label: string; count: number; href: string }
const mgrWaiting = tile<{ rows: WaitingRow[] }>({
  id: 'mgr-waiting', title: 'Waiting for your decision', needs: ['manage_attendance', 'approve_expense', 'verify_sales_day', 'approve_pos_correction'], scope: 'store', href: null, band: 'mgr',
  async load(ctx) {
    const { orgId } = ctx.actor;
    const rows: WaitingRow[] = [];
    // Each row appears only for a person who holds ITS word at a store, and counts only those stores (the loader is the gate, rule 1).
    const att = await ctx.storesFor(['manage_attendance']);
    if (att.length > 0) {
      const ids = att.map((s) => s.id);
      rows.push({ label: 'Leave to decide', count: await leaveRepo.countPendingAtStores(ctx.tx, orgId, ids), href: '/attendance/leave' });
      rows.push({ label: 'Attendance days to review', count: await attendanceDaysRepo.reviewQueueCount(ctx.tx, orgId, ids, reviewFrom(ctx.today), ctx.today), href: ATTENDANCE_HREF });
    }
    const exp = await ctx.storesFor(['approve_expense']);
    if (exp.length > 0) rows.push({ label: 'Cash requests to approve', count: await cashRequestsRepo.countAwaitingDecision(ctx.tx, orgId, exp.map((s) => s.id)), href: FLOATS_HREF });
    const ver = await ctx.storesFor(['verify_sales_day']);
    if (ver.length > 0) {
      const days = await salesDaysRepo.listSalesDays(ctx.tx, { orgId, storeIds: ver.map((s) => s.id), status: 'submitted' });
      rows.push({ label: 'Sales days to verify', count: days.length, href: SALES_DAYS_HREF });
    }
    const cor = await ctx.storesFor(['approve_pos_correction']);
    if (cor.length > 0) {
      let n = 0;
      for (const s of cor) n += (await posChangeRequestRepo.listPendingOfStore(ctx.tx, orgId, s.id)).length;
      rows.push({ label: 'POS corrections to decide', count: n, href: '/pos' });
    }
    return rows.length > 0 ? { rows } : null;
  },
  Render({ data: { rows } }) {
    if (rows.every((r) => r.count === 0)) return <NothingWaiting id="mgr-waiting" kicker="Waiting for your decision" />;
    return (
      <TileCard id="mgr-waiting" kicker="Waiting for your decision">
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((r) => (
            <li key={r.label}>
              <Link href={r.href} className="flex min-h-11 items-center justify-between gap-4 rounded px-2 text-sm hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
                <span>{r.label}</span>
                <span className="font-display text-xl font-bold tabular-nums">{r.count}</span>
              </Link>
            </li>
          ))}
        </ul>
      </TileCard>
    );
  },
});

const mgrShift = tile<{ people: Array<{ name: string; since: string | null }> }>({
  id: 'mgr-shift', title: 'On shift now', needs: ['manage_attendance'], scope: 'store', href: ATTENDANCE_HREF, band: 'mgr',
  async load(ctx) {
    const stores = await ctx.storesFor(['manage_attendance']);
    if (stores.length === 0) return null;
    const rows = await attendanceDaysRepo.onShiftNow(ctx.tx, ctx.actor.orgId, stores.map((s) => s.id));
    return { people: rows.map((r) => ({ name: r.personName, since: r.firstInAt ? clockTime(r.firstInAt) : null })) };
  },
  Render({ data: d }) {
    if (d.people.length === 0) return <NothingWaiting id="mgr-shift" kicker="On shift now" line="Nobody is clocked in" />;
    return (
      <TileCard id="mgr-shift" kicker="On shift now" value={String(d.people.length)} href={ATTENDANCE_HREF} action="Open attendance">
        <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
          {d.people.map((p, i) => (
            <li key={`${p.name}-${i}`} className="flex justify-between gap-4">
              <span>{p.name}</span>
              <span className="tabular-nums text-muted">{p.since ? `since ${p.since}` : ''}</span>
            </li>
          ))}
        </ul>
      </TileCard>
    );
  },
});

const mgrRemit = tile<{ days: number }>({
  id: 'mgr-remit', title: 'Remittance to accept', needs: ['accept_remittance'], scope: 'store', href: '/remittance', band: 'mgr',
  async load(ctx) {
    const stores = await ctx.storesFor(['accept_remittance']);
    if (stores.length === 0) return null;
    let days = 0;
    for (const s of stores) {
      const rows = await remittanceRepo.endDayReports(ctx.tx, ctx.actor.orgId, { storeId: s.id, upTo: ctx.today });
      days += rows.filter((r) => r.remittable && Number(r.owed) > 0).length;
    }
    return { days };
  },
  Render({ data: d }) {
    if (d.days === 0) return <NothingWaiting id="mgr-remit" kicker="Remittance to accept" line="No cash waiting to be handed over" />;
    return <TileCard id="mgr-remit" kicker="Remittance to accept" value={String(d.days)} line={d.days === 1 ? 'verified day with cash to hand over' : 'verified days with cash to hand over'} href="/remittance" action="Open remittance" />;
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Floor tiles (S3): kitchen, server, dishwasher

const floorKitchen = tile<{ queued: number }>({
  id: 'floor-kitchen', title: 'Kitchen queue', needs: ['serve_pos_ticket'], scope: 'store', href: '/pos/kitchen', band: 'floor',
  async load(ctx) {
    const stores = await ctx.storesFor(['serve_pos_ticket']);
    if (stores.length === 0) return null;
    let queued = 0;
    for (const s of stores) queued += (await posV2Repo.listQueuedLines(ctx.tx, ctx.actor.orgId, s.id)).length;
    return { queued };
  },
  Render: ({ data: d }) => (
    <TileCard id="floor-kitchen" kicker="Kitchen queue" value={String(d.queued)} line={d.queued === 0 ? 'Nothing queued' : d.queued === 1 ? 'line waiting to be made' : 'lines waiting to be made'} href="/pos/kitchen" action="Open kitchen" />
  ),
});

const floorRefills = tile<{ open: number }>({
  id: 'floor-refills', title: 'Refill requests', needs: ['request_pos_refill'], scope: 'store', href: '/pos/refills', band: 'floor',
  async load(ctx) {
    const stores = await ctx.storesFor(['request_pos_refill']);
    if (stores.length === 0) return null;
    let open = 0;
    for (const s of stores) open += (await posV2Repo.listQueuedLines(ctx.tx, ctx.actor.orgId, s.id, { refillsOnly: true })).length;
    return { open };
  },
  Render: ({ data: d }) => (
    <TileCard id="floor-refills" kicker="Refill requests" value={String(d.open)} line={d.open === 0 ? 'No refill is waiting' : 'refills waiting'} href="/pos/refills" action="Open refills" />
  ),
});

// The Refills tab is where heads are confirmed. `confirm_pos_heads` opens no route of its own, so the tile NEEDS the word that opens /pos/refills (`request_pos_refill`)
// and the loader narrows to the stores where the person ALSO holds `confirm_pos_heads` (stricter than `needs`, never looser).
const floorTables = tile<{ needHeads: number }>({
  id: 'floor-tables', title: 'Tables needing a head count', needs: ['request_pos_refill'], scope: 'store', href: '/pos/refills', band: 'floor',
  async load(ctx) {
    const stores = (await ctx.storesFor(['request_pos_refill']));
    const both: StoreRef[] = [];
    for (const st of stores) if (await ctx.can('confirm_pos_heads', st.id)) both.push(st);
    if (both.length === 0) return null;
    let needHeads = 0;
    for (const s of both) {
      const open = await posV2Repo.listOpenSessions(ctx.tx, ctx.actor.orgId, s.id);
      needHeads += open.filter((o) => o.mode !== 'take_out' && o.headsServer === null).length;
    }
    return { needHeads };
  },
  Render: ({ data: d }) => (
    <TileCard id="floor-tables" kicker="Tables needing a head count" value={String(d.needHeads)} line={d.needHeads === 0 ? 'Every open table is confirmed' : 'open tables not yet counted by a server'} href="/pos/refills" action="Open refills" />
  ),
});

const floorLog = tile<{ wastage: boolean; usage: boolean }>({
  id: 'floor-log', title: 'Log stock', needs: ['record_wastage', 'record_stock_movement'], scope: 'store', href: null, band: 'floor',
  async load(ctx) {
    const [wastage, usage] = [(await ctx.storesFor(['record_wastage'])).length > 0, (await ctx.storesFor(['record_stock_movement'])).length > 0];
    return wastage || usage ? { wastage, usage } : null;
  },
  Render: ({ data: d }) => (
    <TileCard id="floor-log" kicker="Log stock">
      <div className="flex flex-wrap gap-2">
        {d.wastage ? (
          <Link href="/inventory" className="inline-flex min-h-11 items-center rounded border border-surface-border px-4 text-sm font-medium hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
            Log wastage
          </Link>
        ) : null}
        {d.usage ? (
          <Link href="/inventory/usage" className="inline-flex min-h-11 items-center rounded border border-surface-border px-4 text-sm font-medium hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
            Log usage
          </Link>
        ) : null}
      </div>
    </TileCard>
  ),
});

// ---------------------------------------------------------------------------------------------------------------------
// THE LIST. The order is the page order.

export const TILES: readonly AnyTile[] = [
  // The original page, in its original order (S1: no behaviour change).
  salesTile, positionTile, channelsTile, rightNowTile, storesTile,
  waitFindings, waitLowStock, waitDisputes, waitFloats,
  govPayTile, usageTile,
  // Own items, then each role's tiles (new, appended after).
  meClock, meWeek, meLeave, meRequests,
  cashSales, cashDay, cashTill, cashTables, cashMine, cashReceive,
  mgrWaiting, mgrShift, mgrRemit,
  floorKitchen, floorRefills, floorTables, floorLog,
];

/** Which heading a new band carries (the original bands keep the headings the page already had). */
export const BAND_TITLE: Partial<Record<BandId, string>> = {
  me: 'Your day',
  store: 'At your store today',
  mgr: 'Needs your attention',
  floor: 'On the floor',
};

