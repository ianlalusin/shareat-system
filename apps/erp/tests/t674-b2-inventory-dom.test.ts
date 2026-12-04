/**
 * T-674 batch 2 (Inventory list pages, look only). The twelve list pages share one look: PageHeader (wrapActions) with ONE primary action, the kit StorePicker where the
 * page picks a store, kit Tabs where it has status filters, kit DataTable rows, and rare / destructive row actions behind the row's ⋯. Each case says [kills: ...] the mutant it goes red on.
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, className: p.className, 'aria-label': p['aria-label'] }, p.children as never) }));

import { Toolbar } from '../src/components/ui';
import { NameLink, OpenLink, pickTab } from '../src/app/inventory/ui';

const app = join(__dirname, '..', 'src', 'app', 'inventory');
const src = (p: string) => readFileSync(join(app, p), 'utf8');

const PAGES = [
  'page.tsx',
  'cookbook/page.tsx',
  'counts/page.tsx',
  'deliveries/page.tsx',
  'deliveries/inbound/page.tsx',
  'locations/page.tsx',
  'low-stock/page.tsx',
  'production/page.tsx',
  'production/recipes/page.tsx',
  'returns/page.tsx',
  'transfers/page.tsx',
  'usage/page.tsx',
] as const;
const STORE_PAGES = PAGES.filter((p) => !['cookbook/page.tsx', 'deliveries/inbound/page.tsx', 'production/recipes/page.tsx'].includes(p));

describe('the twelve list pages wear the one look', () => {
  it.each(PAGES)('%s: PageHeader wraps its actions, rows are a kit DataTable, no hand-rolled <table> [kills: old table back, header not wrapping]', (file) => {
    const s = src(file);
    expect(s).toContain('wrapActions');
    expect(s).toContain('<DataTable');
    expect(s).not.toMatch(/<table[\s>]/);
    expect(s).not.toContain('<Table ');
  });

  it.each(STORE_PAGES)('%s: the store is picked with the kit StorePicker, not a bare select [kills: <Select name="store"> back]', (file) => {
    const s = src(file);
    expect(s).toContain('<StoreBar');
    expect(s).not.toContain('<Select name="store"');
  });

  it('StoreBar is the kit StorePicker with the page path and the other query values kept [kills: wrong component, params dropped]', () => {
    const ui = src('ui.tsx');
    expect(ui).toContain('<StorePicker');
    expect(ui).toContain('basePath={basePath}');
    expect(src('usage/page.tsx')).toContain('params={{ ...dateParam, tab }}');
  });
});

describe('the primary action is in the header and still opens the SAME form', () => {
  it.each([
    ['counts/page.tsx', '+ Open count', 'action={openCountSessionAction}'],
    ['deliveries/page.tsx', '+ New delivery', 'action={createDeliveryAction}'],
    ['usage/page.tsx', '+ New record', 'action={saveUsageDraftAction}'],
    ['transfers/page.tsx', '+ New transfer', '<NewTransferForm'],
    ['locations/page.tsx', '+ Add room', 'action={createLocationAction}'],
    ['production/page.tsx', '+ New production record', 'action={saveProductionDraftAction}'],
  ] as const)('%s: "%s" is inside PageHeader actions and holds %s [kills: button left in the page body, other action]', (file, label, needle) => {
    const s = src(file);
    const header = s.slice(s.indexOf('<PageHeader'), s.indexOf('/>', s.indexOf('actions={')));
    expect(header).toContain(`trigger="${label}"`);
    expect(header).toContain(needle);
  });

  it('recipes and cookbook: New recipe / New cookbook recipe are the header link, shown only to who can manage [kills: shown to everyone]', () => {
    expect(src('production/recipes/page.tsx')).toMatch(/actions=\{\s*canManage \? \(\s*<Link href="\/inventory\/production\/recipes\/new"/);
    expect(src('cookbook/page.tsx')).toMatch(/actions=\{\s*canManage \? \(\s*<Link href="\/inventory\/cookbook\/new"/);
  });
});

describe('rare and destructive row actions sit behind the row ⋯', () => {
  it('transfers: Void is behind ⋯ (admin PIN kept), Dispatch / Receive stay visible [kills: void as a loose row button]', () => {
    const s = src('transfers/page.tsx');
    expect(s).toContain('<RowActions');
    expect(s).toContain('moreOnLaptop');
    const more = s.slice(s.indexOf('more={{'), s.indexOf('controls={['));
    expect(more).toContain('action={voidTransferAction}');
    expect(more).toContain('tier="admin-pin"');
    const controls = s.slice(s.indexOf('controls={['));
    expect(controls).toContain('action={dispatchTransferAction}');
    expect(controls).toContain('action={receiveTransferAction}');
    expect(controls).not.toContain('voidTransferAction');
  });
  it('returns: Void supplier return is behind ⋯; Return opens a dialog with the same fields and action [kills: inline form back, void visible]', () => {
    const s = src('returns/page.tsx');
    const more = s.slice(s.indexOf('more={{'));
    expect(more).toContain('action={voidReturnAction}');
    expect(more).toContain('tier="admin-pin"');
    const modal = s.slice(s.indexOf('<FormModal trigger="Return"'), s.indexOf('</FormModal>'));
    expect(modal).toContain('action={recordReturnAction}');
    for (const n of ['storeId', 'supplierId', 'deliveryId', 'deliveryLineId', 'itemId', 'itemKind', 'locationId']) expect(modal).toContain(`name="${n}"`);
    expect(modal).toContain('INVENTORY_RETURN_RULES.quantity');
    expect(modal).toContain('INVENTORY_RETURN_RULES.reason');
  });
  it('locations: Edit stays visible (its typed view reopens), Deactivate / Make default are behind ⋯, an inactive room shows Reactivate [kills: edit hidden, retire visible]', () => {
    const s = src('locations/page.tsx');
    expect(s).toContain('typed={typedFor(sp, LOCATION_EDIT, loc.id, actor.personId)}');
    const controls = s.slice(s.indexOf('controls={['), s.indexOf('more={{'));
    expect(controls).toContain('updateLocationAction');
    expect(controls).toContain('reactivateLocationAction');
    const more = s.slice(s.indexOf('more={{'));
    expect(more).toContain('deactivateLocationAction');
    expect(more).toContain('setDefaultAction');
  });
});

describe('status filters are kit Tabs, read through a closed set, old URLs still work', () => {
  it('pickTab returns the fallback for anything not in the set [kills: arbitrary ?tab= accepted]', () => {
    expect(pickTab('draft', ['all', 'draft'] as const, 'all')).toBe('draft');
    expect(pickTab('<script>', ['all', 'draft'] as const, 'all')).toBe('all');
    expect(pickTab(undefined, ['all', 'draft'] as const, 'all')).toBe('all');
  });
  it.each([
    ['counts/page.tsx', "['all', 'progress', 'closed']"],
    ['deliveries/page.tsx', "['all', 'draft', 'received', 'void']"],
    ['usage/page.tsx', "['all', 'draft', 'posted', 'void']"],
    ['production/page.tsx', "['all', 'draft', 'posted', 'void']"],
    ['transfers/page.tsx', "['all', 'draft', 'in_transit']"],
    ['locations/page.tsx', "['all', 'active', 'inactive']"],
  ] as const)('%s: <Tabs> over %s, default All so the page opens as it did [kills: default hides rows]', (file, keys) => {
    const s = src(file);
    expect(s).toContain('<Tabs');
    expect(s).toContain(`pickTab(sp.tab, ${keys} as const, 'all')`);
  });
  it('recipes and cookbook keep their ?status= param as the Tabs param, default Active [kills: renamed param breaks old links]', () => {
    for (const f of ['production/recipes/page.tsx', 'cookbook/page.tsx']) {
      const s = src(f);
      expect(s).toContain('param="status"');
      expect(s).toContain("sp.status === 'retired' || sp.status === 'all' ? sp.status : 'active'");
    }
  });
  it('the hub keeps its seven section links as one scrolling strip [kills: a link dropped]', () => {
    const s = src('page.tsx');
    for (const p of ['/inventory/locations', '/inventory/deliveries', '/inventory/usage', '/inventory/counts', '/inventory/transfers', '/inventory/returns', '/inventory/low-stock']) expect(s).toContain(`href: '${p}'`);
    expect(s).toContain('<TabsStrip label="Inventory sections">');
  });
});

describe('Toolbar and row links', () => {
  it('a search-only Toolbar draws no empty filter select or chip row [kills: empty select on a phone]', () => {
    const out = renderToStaticMarkup(h(Toolbar, { hidden: { store: 's1' }, q: '', noun: 'items', show: 'all', chips: [] }));
    expect(out).not.toContain('<select');
    expect(out).not.toContain('aria-label="Show"');
    expect(out).toContain('type="hidden" name="store" value="s1"');
  });
  it('a Toolbar over ?status= posts the select as `status`, not `show` [kills: wrong param name]', () => {
    const out = renderToStaticMarkup(h(Toolbar, { hidden: {}, q: '', noun: 'recipes', show: 'all', chips: [{ key: 'all', label: 'All', href: '/' }, { key: 'retired', label: 'Retired', href: '/?status=retired' }], param: 'status' }));
    expect(out).toMatch(/<select[^>]*name="status"/);
  });
  it('NameLink and OpenLink are 44px links to the record, Open names its row for a screen reader [kills: short tap target, no accessible name]', () => {
    const out = renderToStaticMarkup(h('div', null, h(NameLink, { href: '/inventory/counts/1', children: 'Kitchen' }), h(OpenLink, { href: '/inventory/counts/1', label: 'Open', name: 'Kitchen' })));
    expect(out).toContain('href="/inventory/counts/1"');
    expect(out.match(/min-h-11/g)).toHaveLength(2);
    expect(out).toContain('aria-label="Open Kitchen"');
  });
});
