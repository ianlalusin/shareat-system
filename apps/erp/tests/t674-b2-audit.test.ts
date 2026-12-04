/**
 * T-674 batch 2 audit fixes (PR #441). A list screen's action returns to the store AND the tab the person was on; wording agrees with the badge;
 * one HelpTip per heading; a typed ?q= survives a tab switch. Each case says [kills: ...] the mutant it goes red on.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inventoryNav } from '../src/app/inventory/nav';

const app = join(__dirname, '..', 'src', 'app', 'inventory');
const src = (p: string) => readFileSync(join(app, p), 'utf8');
const S = '11111111-2222-3333-4444-555555555555';
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe('inventoryNav keeps the store and the tab, and only what the page could have produced', () => {
  const tabs = ['all', 'draft', 'in_transit'];
  it('keeps store and tab [kills: nav ignores the form]', () => {
    expect(inventoryNav(fd({ storeId: S, tab: 'draft' }), tabs)).toEqual({ store: S, tab: 'draft' });
  });
  it('drops a tab outside the closed set and a bad store [kills: no validation]', () => {
    expect(inventoryNav(fd({ storeId: 'x', tab: 'evil' }), tabs)).toEqual({});
  });
  it('the default tab is not carried; the day is kept only where asked [kills: date leaks onto other pages]', () => {
    expect(inventoryNav(fd({ storeId: S, tab: 'all', checkDate: '2026-12-01' }), tabs)).toEqual({ store: S });
    expect(inventoryNav(fd({ storeId: S, checkDate: '2026-12-01' }), tabs, { date: true })).toEqual({ store: S, date: '2026-12-01' });
    expect(inventoryNav(fd({ storeId: S, checkDate: 'nope' }), tabs, { date: true })).toEqual({ store: S });
  });
});

describe('every list redirect keeps the screen', () => {
  it('transfers: all five redirects carry nav(fd) and the forms post store and tab [kills: {} back in a redirect, hidden field dropped]', () => {
    const a = src('transfers/actions.ts');
    expect(a.match(/redirectWithFlash\('\/inventory\/transfers', nav\(fd\),/g)).toHaveLength(5);
    expect(a).not.toMatch(/redirectWithFlash\('\/inventory\/transfers', \{\},/);
    const p = src('transfers/page.tsx');
    expect(p.match(/name="tab" value=\{tab\}/g)!.length).toBeGreaterThanOrEqual(3);
    expect(src('transfers/NewTransferForm.tsx')).toContain('name="tab"');
  });
  it.each(['counts', 'deliveries', 'usage', 'production', 'locations'])('%s: list redirects use nav(fd) [kills: bare { store } back]', (d) => {
    const a = src(`${d}/actions.ts`);
    expect(a).toContain('nav(fd)');
    expect(a).not.toContain('{ store: storeId }');
  });
  it('usage also keeps the check date [kills: date field dropped]', () => {
    expect(src('usage/actions.ts')).toContain('{ date: true }');
    expect(src('usage/NewUsageForm.tsx')).toContain('name="checkDate"');
  });
});

describe('wording and small fixes', () => {
  it('the tab says Void like the badge [kills: Cancelled back]', () => {
    for (const p of ['deliveries/page.tsx', 'usage/page.tsx', 'production/page.tsx']) expect(src(p)).not.toContain("label: 'Cancelled'");
  });
  it('counts EmptyState names the button [kills: "above" back]', () => {
    expect(src('counts/page.tsx')).toContain('Open a count with Open count');
  });
  it('low-stock has one HelpTip [kills: second tip back]', () => {
    expect(src('low-stock/page.tsx').match(/<HelpTip /g)).toHaveLength(1);
  });
  it('locations keeps the stock-lands line on a phone [kills: max-md:hidden back]', () => {
    const s = src('locations/page.tsx');
    expect(s).toContain('Stock lands here');
    expect(s).not.toMatch(/max-md:hidden"> Stock lands here/);
  });
  it('cookbook and recipes tabs keep a typed ?q= [kills: params dropped]', () => {
    for (const p of ['cookbook/page.tsx', 'production/recipes/page.tsx']) expect(src(p)).toContain('params={q ? { q } : {}}');
  });
});
