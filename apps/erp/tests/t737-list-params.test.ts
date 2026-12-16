import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ListPager } from '../src/components/ListPager';
import { listHref, lookupRange, monthRange, openWorkRange, readListParams } from '../src/lib/list-params';

const ID = '0b9c0f3e-6d2a-4c53-9b1a-2f3a8d1e7c44';

/** T-737: what a server-paged list reads from the URL, and the pager that links the pages. */
describe('readListParams', () => {
  it('reads page, q, a valid date range and only the filters asked for', () => {
    const p = readListParams({ page: '3', q: ' pork ', from: '2026-12-01', to: 'tomorrow', kind: ID, cat: '', other: ID }, ['kind', 'cat']);
    expect(p).toEqual({ page: 3, q: 'pork', from: '2026-12-01', to: undefined, filters: { kind: ID }, rangeDefaulted: false });
  });
  it('drops a date that is the right shape but not a real day; keeps a leap day (C1: Postgres would 500 on 2026-02-31)', () => {
    for (const bad of ['2026-02-31', '2026-13-01', '2026-00-10', '2025-02-29', 'garbage']) {
      expect(readListParams({ from: bad, to: bad })).toMatchObject({ from: undefined, to: undefined });
    }
    expect(readListParams({ from: '2024-02-29', to: '2026-12-31' })).toMatchObject({ from: '2024-02-29', to: '2026-12-31' });
  });
  it('drops a filter that is not a UUID (C2: Postgres would 500 with 22P02); keeps a real id in any case', () => {
    expect(readListParams({ supplier: 'x', cat: '1' }, ['supplier', 'cat']).filters).toEqual({});
    expect(readListParams({ supplier: ID.toUpperCase() }, ['supplier']).filters).toEqual({ supplier: ID.toUpperCase() });
  });
  it('junk or missing page is page 1; ?q=a&q=b takes the first', () => {
    expect(readListParams({ page: 'x' }).page).toBe(1);
    expect(readListParams({ page: '0' }).page).toBe(1);
    expect(readListParams({}).page).toBe(1);
    expect(readListParams({ q: ['a', 'b'] }).q).toBe('a');
  });
});

describe('default date range (S2)', () => {
  const month = monthRange('2026-02-17');
  it('monthRange is the first and last day of that month (leap years and 31-day months right)', () => {
    expect(month).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02-03').to).toBe('2028-02-29');
    expect(monthRange('2026-12-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });
  it('applies only when the URL names neither from nor to', () => {
    expect(readListParams({}, [], month)).toMatchObject({ from: '2026-02-01', to: '2026-02-28', rangeDefaulted: true });
    expect(readListParams({ from: '2025-01-01' }, [], month)).toMatchObject({ from: '2025-01-01', to: undefined, rangeDefaulted: false });
  });
  it('a search form that sent both boxes blank means all time, not the default month', () => {
    expect(readListParams({ from: '', to: '' }, [], month)).toMatchObject({ from: undefined, to: undefined, rangeDefaulted: false });
  });
  it('listHref keeps a blank from/to only when told to, so the pager does not fall back to the default month', () => {
    expect(listHref('/ap', { q: 'a', from: '', to: '' }, 2)).toBe('/ap?q=a&page=2');
    expect(listHref('/ap', { q: 'a', from: '', to: '' }, 2, ['from', 'to'])).toBe('/ap?q=a&from=&to=&page=2');
  });
});

describe('audit conditions (C1, C2, C3, LOW)', () => {
  const month = monthRange('2026-12-17');
  it('C1: a lookup ignores the pre-filled month (the form sends it back), but not a range the person typed', () => {
    const sent = readListParams({ from: month.from, to: month.to, find: 'LIP-01-000123' }, [], month);
    expect(lookupRange({ ...sent, q: 'LIP-01-000123' }, month)).toEqual({ from: undefined, to: undefined });
    expect(lookupRange({ ...readListParams({}, [], month), q: 'x' }, month)).toEqual({ from: undefined, to: undefined });
    const typed = readListParams({ from: '2026-11-01', to: '2026-11-30' }, [], month);
    expect(lookupRange({ ...typed, q: 'x' }, month)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
  it('C2: a cleared (all-time) range carried as blank in the pager link stays all-time on page 2', () => {
    const cleared = readListParams({ from: '', to: '' }, [], month);
    expect(cleared).toMatchObject({ from: undefined, to: undefined, rangeDefaulted: false });
    const href = listHref('/cash-requests', { from: cleared.from ?? '', to: cleared.to ?? '' }, 2, ['from', 'to']);
    expect(href).toBe('/cash-requests?from=&to=&page=2');
    expect(readListParams(Object.fromEntries(new URL(href, 'http://x').searchParams), [], month)).toMatchObject({ from: undefined, to: undefined, rangeDefaulted: false });
  });
  it('C3: open work (a status filter) ignores the default month, also when the form sent it back; a typed range is kept', () => {
    expect(openWorkRange(readListParams({ status: 'unverified' }, [], month), month, true)).toEqual({ from: undefined, to: undefined });
    expect(openWorkRange(readListParams({ from: month.from, to: month.to }, [], month), month, true)).toEqual({ from: undefined, to: undefined });
    expect(openWorkRange(readListParams({ from: '2026-10-01', to: '2026-10-31' }, [], month), month, true)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(openWorkRange(readListParams({}, [], month), month, false)).toEqual(month);
  });
  it('LOW: a year outside 2000..2100 is not a date (the business-date helpers refuse it), the bounds themselves are', () => {
    for (const bad of ['3000-01-01', '1850-06-15', '1999-12-31', '2101-01-01']) expect(readListParams({ from: bad, to: bad })).toMatchObject({ from: undefined, to: undefined });
    expect(readListParams({ from: '2000-01-01', to: '2100-12-31' })).toMatchObject({ from: '2000-01-01', to: '2100-12-31' });
  });
  it('LOW: a journal-lines account that is not a UUID is dropped, a real one kept', () => {
    expect(readListParams({ account: 'x' }, ['account']).filters).toEqual({});
    expect(readListParams({ account: ID }, ['account']).filters).toEqual({ account: ID });
  });
});

describe('listHref', () => {
  it('keeps the other params, drops empties, and page 1 has no page param', () => {
    expect(listHref('/items', { q: 'pork', kind: undefined, cat: 'c1' }, 1)).toBe('/items?q=pork&cat=c1');
    expect(listHref('/items', { q: 'pork', page: '9' }, 4)).toBe('/items?q=pork&page=4');
    expect(listHref('/items', {}, 1)).toBe('/items');
  });
});

describe('ListPager', () => {
  const html = (page: number, total = 120) => renderToStaticMarkup(createElement(ListPager, { label: 'Items', page, pageSize: 50, total, hrefFor: (p) => `/items?page=${p}` }));
  it('draws nothing when everything fits on one page', () => {
    expect(html(1, 50)).toBe('');
    expect(html(1, 0)).toBe('');
  });
  it('shows the range and links Previous and Next, with no arrows', () => {
    const middle = html(2);
    expect(middle).toContain('51–100 of 120');
    expect(middle).toContain('href="/items?page=1"');
    expect(middle).toContain('href="/items?page=3"');
    expect(middle).not.toMatch(/[←→‹›«»]/);
  });
  it('disables Previous on the first page and Next on the last', () => {
    expect(html(1)).not.toContain('page=0');
    expect(html(1)).toContain('aria-disabled="true"');
    expect(html(3)).toContain('101–120 of 120');
    expect(html(3)).not.toContain('page=4');
  });
});
