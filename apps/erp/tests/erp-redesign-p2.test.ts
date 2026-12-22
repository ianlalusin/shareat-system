import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HeroNumber } from '../src/components/dashboard/HeroNumber';
import { StatCard } from '../src/components/dashboard/StatCard';
import { TileCard } from '../src/components/dashboard/TileCard';
import { RightNowBand } from '../src/components/dashboard/RightNowBand';

describe('Phase 2/3 ERP redesign — Dashboard aurora hero & hairline polish', () => {
  it('salesHero section opts into .erp-hero-aurora and .erp-keep-border', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'app', 'dashboard', 'tiles.tsx'), 'utf8');
    expect(src).toContain('erp-hero-aurora erp-keep-border');
  });

  it('HeroNumber uses .erp-peso on figure and delta, and rounded-full tabular-nums delta pill', () => {
    const html = renderToStaticMarkup(
      h(HeroNumber, {
        kicker: 'Sales · today',
        value: 125000,
        text: '125,000.00',
        delta: { pct: '25%', abs: '25,000.00', up: true, same: false, against: 'yesterday' },
      }),
    );
    expect(html.match(/class="erp-peso[^"]*"/g)?.length).toBe(2);
    expect(html).toContain('rounded-full');
    expect(html).toContain('tabular-nums');
    expect(html).not.toContain('rounded-[12px]');
  });

  it('StatCard uses .erp-peso and motion-safe transition on links', () => {
    const html = renderToStaticMarkup(
      h(StatCard, { label: 'Expenses', value: '50,000.00', href: '/reports/income-statement' }),
    );
    expect(html).toContain('class="erp-peso"');
    expect(html).toContain('motion-safe:transition-colors');
  });

  it('TileCard action link is pill-shaped with 44px height and motion-safe transition', () => {
    const html = renderToStaticMarkup(
      h(TileCard, { id: 't1', kicker: 'Test', value: '3', href: '/items', action: 'Open' }),
    );
    expect(html).toContain('rounded-full');
    expect(html).toContain('min-h-11');
    expect(html).toContain('motion-safe:transition-colors');
  });

  it('RightNowBand uses hairline divider and preserves accessible region label', () => {
    const html = renderToStaticMarkup(
      h(RightNowBand, { onShift: 12, onTheRoad: 4, receivedNote: '2 received' }),
    );
    expect(html).toContain('aria-label="Right now"');
    expect(html).toContain('sm:divide-x');
    expect(html).toContain('sm:pl-4');
  });
});
