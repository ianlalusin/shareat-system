/**
 * UIUX Dec-19 S1 - loading outlines shaped like the page (docs/tasks/uiux-dec19-shell-polish.md).
 *
 * One three-card outline served every route; most routes are tables. `skeletonKindFor` picks the outline
 * from the pathname, `Skeleton.tsx` draws them, `app/loading.tsx` stays the one route fallback.
 * `.ts` (not `.tsx`) on purpose: the unit project only globs `apps/**\/*.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { skeletonKindFor } from '../src/components/shell/skeleton-kind';
import {
  SkeletonBlock,
  SkeletonDashboard,
  SkeletonForm,
  SkeletonPlain,
  SkeletonRecord,
  SkeletonTable,
} from '../src/components/ui/Skeleton';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '..', 'src');
const read = (...p: string[]) => readFileSync(resolve(src, ...p), 'utf8');

const UUID = '3f2b8c1e-9d4a-4b6e-8a17-5c0d2e9f7a31';

describe('skeletonKindFor', () => {
  it.each([
    ['/', 'dashboard'],
    ['/sales-days', 'table'],
    [`/sales-days/${UUID}`, 'record'],
    ['/expenses/new', 'form'],
    ['/staff/hire', 'form'],
    ['/channel-settlements/upload', 'form'],
    ['/reports/trial-balance', 'table'],
    [`/ap/invoices/${UUID}`, 'record'],
    ['/settings', 'table'],
    [`/menu/stores/${UUID}`, 'record'],
    ['/pos', 'plain'],
    ['/pos/till', 'plain'],
    ['/clock', 'plain'],
    ['/sign-in', 'plain'],
    ['/setup', 'plain'],
    ['/positions', 'table'],
    ['/payroll/2026-12-first-half', 'table'],
  ])('%s -> %s', (path, kind) => {
    expect(skeletonKindFor(path)).toBe(kind);
  });

  it('a long slug without a digit is not an id; with a digit it is', () => {
    expect(skeletonKindFor('/reports/profit-and-loss-statement')).toBe('table');
    expect(skeletonKindFor('/things/abcd1234efgh5678')).toBe('record');
  });

  it('ignores a trailing slash and a query string', () => {
    expect(skeletonKindFor('/expenses/new/')).toBe('form');
    expect(skeletonKindFor('/sales-days?store=1')).toBe('table');
  });
});

describe('Skeleton outlines', () => {
  const all = [
    renderToStaticMarkup(createElement(SkeletonBlock)),
    renderToStaticMarkup(createElement(SkeletonTable, {})),
    renderToStaticMarkup(createElement(SkeletonRecord)),
    renderToStaticMarkup(createElement(SkeletonForm)),
    renderToStaticMarkup(createElement(SkeletonDashboard)),
    renderToStaticMarkup(createElement(SkeletonPlain)),
  ];

  it('SkeletonTable draws the asked rows and columns, plus one header row', () => {
    const html = renderToStaticMarkup(createElement(SkeletonTable, { rows: 3, cols: 4 }));
    expect(html.match(/data-skeleton-row/g)).toHaveLength(4);
    expect(html.match(/data-skeleton-cell/g)).toHaveLength(16);
  });

  it('SkeletonForm draws six label+field pairs and one button bar', () => {
    const html = renderToStaticMarkup(createElement(SkeletonForm));
    expect(html.match(/data-skeleton-field/g)).toHaveLength(6);
    expect(html.match(/data-skeleton-button/g)).toHaveLength(1);
  });

  it('SkeletonDashboard is a hero, a 4-up strip and two panels', () => {
    const html = renderToStaticMarkup(createElement(SkeletonDashboard));
    expect(html.match(/data-skeleton-hero/g)).toHaveLength(1);
    expect(html.match(/data-skeleton-stat/g)).toHaveLength(4);
    expect(html.match(/data-skeleton-panel/g)).toHaveLength(2);
  });

  it('SkeletonPlain is three plain bars: no table row, field or panel shape', () => {
    const html = renderToStaticMarkup(createElement(SkeletonPlain));
    expect(html.match(/skeleton-sheen/g)).toHaveLength(3);
    expect(html).not.toMatch(/data-skeleton-/);
  });

  it('bars use the surface-border token and shimmer class; no raw colours', () => {
    for (const html of all) {
      expect(html).toContain('bg-surface-border');
      expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
    }
    expect(all[0]).toContain('skeleton-sheen');
  });

  it('no synthetic names or amounts: no text and no digits in any outline', () => {
    for (const html of all) {
      const text = html.replace(/<[^>]*>/g, '').trim();
      expect(text).toBe('');
    }
  });
});

describe('app/loading.tsx', () => {
  const loading = read('app', 'loading.tsx');

  it('keeps the first-line exemption, role=status, the label and the sr-only text', () => {
    expect(loading.split('\n')[0]).toContain('busiest-first: exempt');
    expect(loading).toContain('role="status"');
    expect(loading).toContain('aria-label="Loading page"');
    expect(loading).toMatch(/className="sr-only">Loading page/);
  });

  it('marks its Page as loading, so the arrival animation skips the skeleton and the real page does not start blank', () => {
    expect(loading).toMatch(/<Page density="wide" loading>/);
    expect(read('components', 'shell', 'Page.tsx')).toContain('data-loading={loading || undefined}');
  });

  it('renders the route-shaped outline and no longer pulses three cards', () => {
    expect(loading).toContain('<RouteSkeleton />');
    expect(loading).not.toContain('animate-pulse');
  });

  it('source text nodes carry no digits (no synthetic amounts)', () => {
    const textNodes = [...loading.matchAll(/>([^<>{}=]+)</g)].map((m) => m[1]!.trim()).filter(Boolean);
    for (const t of textNodes) expect(t).not.toMatch(/\d/);
  });
});

describe('globals.css shimmer', () => {
  const css = read('app', 'globals.css');

  it('.skeleton-sheen moves with transform inside the no-preference block only', () => {
    const start = css.indexOf('@media (prefers-reduced-motion: no-preference)');
    let depth = 0;
    let end = start;
    for (let i = css.indexOf('{', start); i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    const block = css.slice(start, end);
    expect(block).toContain('.skeleton-sheen');
    expect(block).toMatch(/@keyframes skeleton-sheen\s*\{[^}]*transform/);
    expect(block).toMatch(/1\.2s linear infinite/);
    // Reduced motion: the class does not exist outside the block, so the bars are simply still.
    expect(css.slice(0, start) + css.slice(end)).not.toContain('skeleton-sheen');
  });
});
