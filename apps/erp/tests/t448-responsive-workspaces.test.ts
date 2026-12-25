import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Page } from '../src/components/shell/Page';
import { MetricStrip } from '../src/components/dashboard/MetricStrip';
import { OutlineCount } from '../src/components/dashboard/OutlineCount';
import Loading from '../src/app/loading';

const root = join(import.meta.dirname, '..', 'src');
function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory()
    ? pages(join(dir, e.name)) : e.name === 'page.tsx' ? [join(dir, e.name)] : []);
}

describe('T-448 responsive dashboards and record details', () => {
  it('pads every waiting tile on both horizontal edges', () => {
    const html = renderToStaticMarkup(h(OutlineCount, { href: '/findings', count: 0, label: 'Findings', hint: 'Open' }));
    expect(html).toContain('px-3');
  });
  it('allows a full-width financial strip to use four desktop columns', () => {
    const html = renderToStaticMarkup(h(MetricStrip, { label: 'Financial position', columns: 4, children: 'Figures' }));
    expect(html).toContain('data-columns="4"');
  });
  it('shows a neutral loading state without inventing balances or record data', () => {
    const html = renderToStaticMarkup(h(Loading));
    expect(html).toContain('role="status"');
    expect(html).toContain('Loading page');
    expect(html).not.toMatch(/₱|0\.00/);
  });
  it('marks a detail page without adding a second main or changing content order', () => {
    const html = renderToStaticMarkup(h(Page, { density: 'table', view: 'detail', children: [h('h1', { key: 'h' }, 'Loan'), h('p', { key: 'p' }, '9,999,999.99')] }));
    expect(html).toContain('data-view="detail"');
    expect(html).not.toContain('<main');
    expect(html.indexOf('Loan')).toBeLessThan(html.indexOf('9,999,999.99'));
    expect(html).not.toMatch(/truncate|aria-hidden/);
  });
  it('keeps every metric in server output in a named region', () => {
    const html = renderToStaticMarkup(h(MetricStrip, { label: 'Financial position', children: [h('a', { href: '/reports/ar-aging', key: 1 }, 'AR 9,999,999.99'), h('a', { href: '/reports/ap-aging', key: 2 }, 'AP 0.01')] }));
    expect(html).toContain('aria-label="Financial position"');
    expect(html).toContain('AR 9,999,999.99');
    expect(html).toContain('AP 0.01');
    expect(html).not.toMatch(/aria-hidden|truncate/);
  });
  it('covers the dashboard and every entity detail, excluding the weekly report drilldown', () => {
    expect(readFileSync(join(root, 'app/page.tsx'), 'utf8')).toContain('view="dashboard"');
    const details = pages(join(root, 'app')).filter((p) => /\[[^/\\]+\][\\/]page\.tsx$/.test(p) && !p.includes(`${join('reports', 'dual-run')}`) && !p.includes(`${join('menu', 'stores')}`) && !p.includes(`${join('customers', 'price-lists')}`) && !p.includes(`${join('documents', 'templates')}`));
    // T-632: app/menu/stores/[storeId] is a per-store LIST (every menu item, grouped by category), not an entity record; its category sections must stack, so it is not a detail page.
    // T-637: app/documents/templates/[id] is the template EDITOR workspace (one full-width editor and its preview), not an entity record with sections, so it is not a detail page.
    // T-398 S5: 26 -> 27, new detail page app/inventory/deliveries/inbound/[shipmentId]/page.tsx
    // T-193 S5: 27 -> 28, new detail page app/payroll/statutory-payments/[id]/page.tsx
    // T-584: 28 -> 29, new detail page app/documents/[id]/page.tsx
    // T-650 S3: 29 -> 30, new detail page app/inventory/cookbook/[id]/page.tsx
    // T-654 S1: 30 -> 31, new detail page app/inbox/[id]/page.tsx
    // T-729 S3: 31 -> 32, new detail page app/vouchers/[batchId]/page.tsx
    // T-734 S2: 32 -> 33, new detail page app/loyalty/members/[memberId]/page.tsx
        // T-701 S3: 33 -> 32 detail pages counted: app/customers/price-lists/[id] became a redirect (excluded above).
    // T-779: 32 -> 33, app/checklists/[templateId]/page.tsx
    expect(details.length).toBe(33);
    for (const p of details) {
      const src = readFileSync(p, 'utf8');
      expect(src, p).toContain('view="detail"');
      if (!/<DetailLayout|<SplitWorkspace/.test(src)) expect(src, p).toContain('sectioned');
    }
  });
  // T-589 B4a. MUTANT: restore `display: flex; overflow-x: auto` on .erp-metric-strip -> tiles clip at the phone edge again.
  it('wraps metric tiles into a grid on a phone and keeps financial text unclipped', () => {
    const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
    const base = /^\.erp-metric-strip \{([^}]*)\}/m.exec(css)?.[1] ?? '';
    expect(base).toMatch(/display:\s*grid/);
    expect(base).not.toMatch(/overflow-x:\s*auto|scroll-snap/);
    expect(css).toMatch(/@media \(min-width: 480px\) \{\s*\.erp-metric-strip \{ grid-template-columns: repeat\(2/);
    expect(css).toMatch(/\.erp-detail-layout[\s\S]*?min-width:\s*0/);
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1023px\)[\s\S]*?min-height:\s*44px/);
  });
  it('sizes chart containers fluidly and wraps the channel legend without clipping money', () => {
    const sales = readFileSync(join(root, 'components/dashboard/SalesLine.tsx'), 'utf8');
    const channel = readFileSync(join(root, 'components/dashboard/ChannelDonut.tsx'), 'utf8');
    expect(sales).not.toMatch(/h-\[(300|360)px\]/);
    expect(channel).not.toMatch(/(?:h|w)-\[200px\]|min-w-\[180px\]/);
    expect(channel).toContain('erp-channel-legend');
  });
});
