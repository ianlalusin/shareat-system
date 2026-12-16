import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ListPager } from '../src/components/ListPager';
import { listHref, readListParams } from '../src/lib/list-params';

/** T-737: what a server-paged list reads from the URL, and the pager that links the pages. */
describe('readListParams', () => {
  it('reads page, q, a valid date range and only the filters asked for', () => {
    const p = readListParams({ page: '3', q: ' pork ', from: '2026-12-01', to: 'tomorrow', kind: 'retail', cat: '', other: 'x' }, ['kind', 'cat']);
    expect(p).toEqual({ page: 3, q: 'pork', from: '2026-12-01', to: undefined, filters: { kind: 'retail' } });
  });
  it('junk or missing page is page 1; ?q=a&q=b takes the first', () => {
    expect(readListParams({ page: 'x' }).page).toBe(1);
    expect(readListParams({ page: '0' }).page).toBe(1);
    expect(readListParams({}).page).toBe(1);
    expect(readListParams({ q: ['a', 'b'] }).q).toBe('a');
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
