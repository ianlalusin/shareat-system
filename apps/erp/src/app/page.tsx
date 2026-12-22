import { cookies } from 'next/headers';
import { toBusinessDate } from '@shareat/core/datetime';
import { reportScope, runReport, scopedStores } from './reports/lib';
import { heldFor, holdsAny } from '@/lib/page-access';
import { hiddenRoutesForViewer } from '@/lib/staff-page-visibility';
import { requireSession } from '@/lib/session';
import { WelcomeFallback } from '@/components/dashboard/WelcomeFallback';
import { BoardBand, CompactBand, One } from '@/components/dashboard/LookBands';
import { LookToggle } from '@/components/dashboard/LookToggle';
import { DASH_LOOK_COOKIE, parseDashLook, type DashLook } from '@/components/dashboard/dash-look';
import { RangeForm } from '@/components/dashboard/RangeForm';
import { Page } from '@/components/shell/Page';
import { PageDescription } from '@/components/shell/PageDescription';
import { resolveRange } from './dashboard/lib';
import { BAND_TITLE, loadTiles, makeCtx, sectionHead, TILES, visibleTiles, type BandId, type TileCtx, type TileOutcome } from './dashboard/tiles';

export const metadata = { title: 'Dashboard — Shareat System' };

// See apps/erp/src/app/reports/trial-balance/page.tsx for why this is force-dynamic.
export const dynamic = 'force-dynamic';

interface SearchParams {
  // ⛔ No `org` — DEF-064. The organisation comes from the session, never the URL.
  store?: string;
  from?: string;
  to?: string;
  range?: string;
}

/**
 * T-692 — a home page for every role: a LIST OF TILES (`dashboard/tiles.tsx`), each gated by the words it needs and by the stores the person holds.
 * This page only maps the list: who may see which tile, in which order, in which band. Nothing here knows a business rule.
 *
 * Unchanged from T-211 / T-387 S5 for whoever saw the money dashboard: every figure calls the SAME named query function its own report page calls
 * (§4.2 rule 7), the gate for the financial tiles is `reportScope(... 'view_financial_reports')`, and "on shift" there stays a count.
 * A person with no tile at all keeps the plain welcome.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { actor } = await requireSession('/');
  const [held, hiddenRoutes] = await Promise.all([
    heldFor(actor.orgId, actor.personId),
    hiddenRoutesForViewer(actor),
  ]);
  const look = parseDashLook((await cookies()).get(DASH_LOOK_COOKIE)?.value);
  const visible = visibleTiles(held, TILES, hiddenRoutes);

  // T-589 B3a: `/` has no route key (everyone lands here), so `reportScope`'s data gate would THROW for a person without the word: only call it for a holder.
  let scope: Exclude<Awaited<ReturnType<typeof reportScope>>, { refusal: unknown }> | null = null;
  if (await holdsAny(actor, ['view_financial_reports'])) {
    const s = await reportScope('/', 'view_financial_reports', sp.store, { followTopBar: true });
    if ('refusal' in s) return s.refusal;
    scope = s;
  }

  const today = toBusinessDate();
  const range = resolveRange(sp, today);
  const { outcomes } = await runReport(actor.orgId, async (tx) => {
    const stores = scope ? scope.stores : (await scopedStores(tx, actor)).stores;
    const storesInScope = scope ? (scope.storeId ? scope.stores.filter((s) => s.id === scope!.storeId) : scope.stores) : [];
    const ctx = makeCtx({
      tx,
      actor,
      today,
      stores,
      hiddenRoutes,
      fin: scope ? { storeId: scope.storeId ?? null, stores: storesInScope, fromDate: range.from, toDate: range.to, preset: range.preset } : null,
    });
    return { outcomes: await loadTiles(ctx, visible) };
  });

  if (outcomes.length === 0) return <WelcomeFallback hiddenRoutes={hiddenRoutes} />;

  const storeLabel = scope
    ? scope.storeId
      ? (scope.stores.find((s) => s.id === scope!.storeId) ? `${scope.stores.find((s) => s.id === scope!.storeId)!.name} (${scope.stores.find((s) => s.id === scope!.storeId)!.code})` : scope.storeId)
      : 'All stores'
    : null;

  return (
    <Page density="wide" view="dashboard">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold">{scope ? 'Dashboard' : 'Home'}</h1>
              <PageDescription className="mt-1">{scope ? `${scope.orgName} · ${storeLabel}` : 'What is waiting for you today'}</PageDescription>
            </div>
            <LookToggle look={look} />
          </div>
          {scope ? (
            <RangeForm
              fromDate={range.from}
              toDate={range.to}
              activePreset={range.preset}
            />
          ) : null}
        </div>
        {/* busiest-first: exempt (Ian 6 Dec: dashboard keeps its original layout; sales hero first, Waiting on you last of the original tiles) */}
        {bands(outcomes).map(({ band, group }) => (
          <Band key={`${band}-${group[0]!.tile.id}`} look={look} band={band} group={group} />
        ))}
      </div>
    </Page>
  );
}

/** Consecutive tiles of one band share one wrapper; a band whose tiles all returned null never appears. */
function bands(outcomes: TileOutcome[]): Array<{ band: BandId; group: TileOutcome[] }> {
  const out: Array<{ band: BandId; group: TileOutcome[] }> = [];
  for (const o of outcomes) {
    const last = out[out.length - 1];
    if (last && last.band === o.tile.band) last.group.push(o);
    else out.push({ band: o.tile.band, group: [o] });
  }
  return out;
}

/** The same loaded outcomes, drawn in the chosen look. Classic is the original layout, untouched. */
function Band({ look, band, group }: { look: DashLook; band: BandId; group: TileOutcome[] }) {
  if (look === 'compact') return <CompactBand band={band} group={group} />;
  if (look === 'board') return <BoardBand band={band} group={group} />;
  switch (band) {
    case 'ops': {
      const left = group.filter((o) => o.tile.slot !== 'right');
      const right = group.filter((o) => o.tile.slot === 'right');
      return (
        <section aria-label="Channel and operations" className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
          {left.map((o) => <One key={o.tile.id} o={o} />)}
          {right.length > 0 ? <div className="min-w-0 space-y-4">{right.map((o) => <One key={o.tile.id} o={o} />)}</div> : null}
        </section>
      );
    }
    case 'wait':
      return (
        <section className="flex flex-col gap-2">
          {sectionHead('Waiting on you', 'tap a number to deal with it')}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
            {group.map((o) => <One key={o.tile.id} o={o} />)}
          </div>
        </section>
      );
    case 'me':
    case 'store':
    case 'mgr':
    case 'floor':
      return (
        <section aria-label={BAND_TITLE[band]} className="flex flex-col gap-2">
          {sectionHead(BAND_TITLE[band] ?? '', '')}
          <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {group.map((o) => <One key={o.tile.id} o={o} />)}
          </div>
        </section>
      );
    default:
      return <>{group.map((o) => <One key={o.tile.id} o={o} />)}</>;
  }
}

// `TileCtx` is re-exported for tests that build a context by hand.
export type { TileCtx };
