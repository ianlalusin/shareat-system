/**
 * UIUX Dec-19 S3 - the dashboard in three looks over ONE data load (docs/tasks/uiux-dec19-shell-polish.md).
 *
 * Classic is the default and unchanged. Compact and Board only re-draw the outcomes `loadTiles` already produced:
 * every tile either writes a `summary` or is on `NO_SUMMARY_TILES`, and no renderer calls a loader.
 * `.ts` (not `.tsx`) on purpose: the unit project only globs `apps/**\/*.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DASH_LOOK_COOKIE, TONE_WORD, parseDashLook } from '../src/components/dashboard/dash-look';
import { BoardBand, CompactBand } from '../src/components/dashboard/LookBands';
import { NO_SUMMARY_TILES, TILES, type AnyTile, type Tile, type TileOutcome } from '../src/app/dashboard/tiles';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => readFileSync(resolve(here, '..', 'src', ...p), 'utf8');
const asTile = (t: AnyTile) => t as unknown as Tile<unknown>;
const byId = (id: string) => TILES.find((t) => t.id === id)!;
const ok = (id: string, data: unknown): TileOutcome => ({ tile: byId(id), data, failed: false });

describe('parseDashLook', () => {
  it('defaults to classic for nothing, junk, wrong case and empty', () => {
    for (const raw of [undefined, null, '', 'Compact', 'BOARD', 'grid', 'classic ']) expect(parseDashLook(raw)).toBe('classic');
  });
  it.each(['classic', 'compact', 'board'] as const)('keeps %s', (look) => {
    expect(parseDashLook(look)).toBe(look);
  });
  it('the cookie name is the spec one', () => {
    expect(DASH_LOOK_COOKIE).toBe('shareat_dash_look');
  });
});

describe('every tile chooses: summary or the no-summary list', () => {
  it('each tile has a summary function or is on the list, never both', () => {
    for (const t of TILES) {
      const has = typeof asTile(t).summary === 'function';
      const listed = NO_SUMMARY_TILES.includes(t.id);
      expect(has !== listed, `${t.id}: summary=${has} listed=${listed}`).toBe(true);
    }
  });
  it('the list names only real tiles', () => {
    for (const id of NO_SUMMARY_TILES) expect(TILES.map((t) => t.id), id).toContain(id);
  });
});

describe('summary output', () => {
  it('position: peso figures, and the Books row prints a tone when the books do not tie', () => {
    const rows = asTile(byId('position')).summary!({ today: '2026-12-19', ar: '1,000.00', ap: '500.00', balance: { assets: '9,000.00', ties: false } });
    expect(rows.map((r) => [r.label, r.value])).toEqual([['AR outstanding', '₱1,000.00'], ['AP outstanding', '₱500.00'], ['Assets', '₱9,000.00'], ['Books', 'DOES NOT TIE']]);
    expect(rows[3]!.tone).toBe('danger');
    expect(rows[0]!.tone).toBeUndefined();
  });
  it('position without books access shows only AR and AP', () => {
    expect(asTile(byId('position')).summary!({ today: '2026-12-19', ar: '1.00', ap: '2.00', balance: null })).toHaveLength(2);
  });
  it('a wait tile is its count, the hint and the tile link', () => {
    expect(asTile(byId('wait-lowstock')).summary!({ count: 3 })).toEqual([{ label: 'Low stock', value: '3', note: 'items below reorder', href: '/inventory/low-stock' }]);
  });
  it('mgr-waiting gives one row per approvals row, with its own link', () => {
    const rows = asTile(byId('mgr-waiting')).summary!({ rows: [{ label: 'Leave to decide', count: 2, href: '/attendance/leave' }] });
    expect(rows).toEqual([{ label: 'Leave to decide', value: '2', href: '/attendance/leave' }]);
  });
  it('govpay: the same four figures, overdue money warns', () => {
    const g = { totalOutstanding: '1500.00', totalOverdue: '200.00', oldestUnpaidMonth: '2026-10', agencies: [{ agency: 'sss', outstanding: '1500.00', overdue: '200.00', noDueDay: false }] };
    const rows = asTile(byId('govpay')).summary!(g);
    expect(rows.map((r) => r.value)).toEqual(['₱1,500.00', '₱200.00', 'October 2026', '1']);
    expect(rows[1]!.tone).toBe('warn');
    expect(asTile(byId('govpay')).summary!({ ...g, totalOverdue: '0.00' })[1]!.tone).toBeUndefined();
  });
  it('cash-mine with no receipts says None and has no link', () => {
    expect(asTile(byId('cash-mine')).summary!({ count: 0, total: '0.00' })[0]).toMatchObject({ value: 'None', href: null });
  });

  // Named exemptions: these two tiles' own `Render` already links these report pages without declaring them (the link census covers them there); the summary shows the same links, no new ones.
  const RENDER_LINKS: Record<string, readonly string[]> = {
    sales: ['/reports/income-statement'],
    position: ['/reports/ap-aging', '/reports/balance-sheet'],
  };
  it('every summary href is the tile href or one of its declared links (the link guard still covers it)', () => {
    const fixtures: Record<string, unknown> = {
      sales: {
        storeLabel: 'All stores', rangeText: 'Dec 1', days: 1, against: 'the day before', totalNow: '100.00', pct: null, diff: '0', up: true,
        stats: [{ label: 'Gross profit', value: '1.00', note: 'n', href: '/reports/income-statement' }, { label: 'Average a day', value: '1.00', note: 'n', href: '/reports/sales-rollup' }],
      },
      position: { today: '2026-12-19', ar: '1', ap: '1', balance: { assets: '1', ties: true } },
      rightnow: { onShift: 1, onTheRoad: 2, receivedNote: 'x' },
      'wait-findings': { count: 1, hint: 'h' }, 'wait-ai-models': { count: 1 }, 'wait-receiving': { count: 1 }, 'wait-lowstock': { count: 1 }, 'wait-disputes': { count: 1, hint: 'h' }, 'wait-floats': { count: 1 }, 'wait-v1-drift': { count: 1 },
      govpay: { totalOutstanding: '1', totalOverdue: '0', oldestUnpaidMonth: null, agencies: [] },
      'me-clock': { value: 'v', line: 'l' }, 'me-week': { days: [], total: '0' }, 'me-leave': { remaining: 1, entitlement: 5, pending: 0 }, 'me-requests': { asked: 1, approved: 0, held: 0 },
      'cash-sales': { total: '5.00', stores: 1 }, 'cash-day': { line: 'Not started' }, 'cash-till': { open: 1, owed: 0, stores: 1 }, 'cash-tables': { count: 1, oldestMinutes: 3 },
      'cash-mine': { count: 1, total: '2.00' }, 'cash-receive': { onTheWay: 1 },
      'mgr-waiting': { rows: [{ label: 'a', count: 1, href: '/attendance/leave' }, { label: 'b', count: 1, href: '/pos' }] },
      'mgr-shift': { people: [{ name: 'Ana', since: null }] }, 'mgr-remit': { days: 1 }, 'mgr-added-vendors': { total: 2, unreviewed: 1 },
      'floor-kitchen': { queued: 1 }, 'floor-refills': { open: 1 }, 'floor-tables': { needHeads: 1 },
    };
    for (const t of TILES) {
      if (NO_SUMMARY_TILES.includes(t.id)) continue;
      const data = fixtures[t.id];
      expect(data, `fixture for ${t.id}`).toBeDefined();
      const allowed = new Set<string | null>([t.href, ...(t.links ?? []).map((l) => l.href), ...(RENDER_LINKS[t.id] ?? [])]);
      for (const r of asTile(t).summary!(data)) {
        expect(allowed.has(r.href), `${t.id} / ${r.label}: ${r.href}`).toBe(true);
        expect(r.value, `${t.id} / ${r.label}`).not.toBe('');
      }
    }
  });
});

describe('Compact and Board render from outcomes, with no loader call', () => {
  const group: TileOutcome[] = [
    ok('wait-lowstock', { count: 3 }),
    ok('wait-floats', { count: 0 }),
    { tile: byId('wait-disputes'), data: null, failed: true },
  ];

  it('Compact: one table, What / Figure / Note, the label is the row link, failed row, no loader used', () => {
    for (const t of TILES) {
      // A loader that ran would need a database; make that loud if a renderer ever calls one.
      (t as unknown as { load: unknown }).load = () => {
        throw new Error('renderer must not load');
      };
    }
    const html = renderToStaticMarkup(createElement(CompactBand, { band: 'wait', group }));
    expect(html.match(/<table/g)).toHaveLength(1);
    for (const h of ['What', 'Figure', 'Note']) expect(html).toContain(`>${h}</th>`);
    expect(html).not.toContain('>Open</th>'); // T-786: no column only to say Open
    expect(html).toContain('Low stock');
    expect(html).toContain('href="/inventory/low-stock"');
    expect(html).toContain('Could not load');
    expect(html).toContain('Waiting on you');
  });

  it('Board: a number tile per figure in the responsive grid, flat borders, the failed one says so', () => {
    const html = renderToStaticMarkup(createElement(BoardBand, { band: 'wait', group }));
    expect(html).toContain('grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6');
    expect(html).toContain('Low stock');
    expect(html).toContain('Open floats');
    expect(html).toContain('Could not load');
    expect(html).not.toContain('rounded');
  });

  it('Board: a tone prints its word and a null href is a box, not a link', () => {
    const html = renderToStaticMarkup(createElement(BoardBand, { band: 'position', group: [ok('position', { today: '2026-12-19', ar: '1.00', ap: '2.00', balance: { assets: '3.00', ties: false } })] }));
    expect(html).toContain(TONE_WORD.danger);
    const none = renderToStaticMarkup(createElement(BoardBand, { band: 'me', group: [ok('me-clock', { value: 'Not clocked in', line: 'No punch yet today' })] }));
    expect(none).toContain('Not clocked in');
    expect(none).not.toContain('<a ');
  });

  it('tiles with no summary keep their Render after the figures (usage table below, band heading above)', () => {
    const usage = ok('usage', { rows: [{ storeId: 's', storeName: 'Alpha', pullDrafts: 4, postedByManager: 1, autoPosted: 3, autoPostedPct: 75 }], rangeText: 'Dec 1' });
    for (const C of [CompactBand, BoardBand]) {
      const html = renderToStaticMarkup(createElement(C, { band: 'usage', group: [usage] }));
      expect(html).toContain('POS usage drafts');
      expect(html).toContain('Alpha');
    }
  });
});

describe('page.tsx', () => {
  const page = read('app', 'page.tsx');
  it('calls loadTiles once, inside the one report transaction', () => {
    expect(page.match(/loadTiles\(/g)).toHaveLength(1);
  });
  it('reads the look cookie and renders the toggle; Classic stays the layout branch', () => {
    expect(page).toContain('parseDashLook(');
    expect(page).toContain('<LookToggle look={look} />');
    expect(page).toContain("look === 'compact'");
    expect(page).toContain("look === 'board'");
  });
  it('the toggle shows the pick at once while pending, then falls back to the server look', () => {
    const toggle = read('components', 'dashboard', 'LookToggle.tsx');
    expect(toggle).toContain('value={pending && picked ? picked : look}');
    expect(toggle.indexOf('setPicked(v)')).toBeLessThan(toggle.indexOf('start(() => router.refresh())'));
  });
  it('the renderers never import a loader or the report layer', () => {
    const bands = read('components', 'dashboard', 'LookBands.tsx');
    expect(bands).not.toMatch(/loadTiles|runReport|\.load\(/);
  });
});
