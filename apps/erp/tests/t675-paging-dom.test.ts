// @vitest-environment happy-dom
/**
 * T-675 - DataTable pages itself (default 10, "Rows per page" 10/20/30/50, Previous/Next, the range, URL state with an optional prefix, group rows not counted,
 * back to page 1 when a filter changes) and AttentionDisclosure folds a card behind a "!" button. The URL is a mutable fake behind next/navigation.
 * Mutants: default size 10 -> 20; drop the prefix; count group rows; drop the reset-on-filter; drop `open`; each turns a test below red.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

let query = '';
const replaced: string[] = [];
vi.mock('next/navigation', () => ({
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({
    replace: (url: string) => {
      replaced.push(url);
      query = url.includes('?') ? url.split('?')[1]! : '';
    },
  }),
}));

import { DataTable } from '../src/components/ui/DataTable';
import { AttentionDisclosure } from '../src/components/ui/AttentionDisclosure';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  query = '';
  replaced.length = 0;
});
afterEach(async () => {
  for (const u of mounted.splice(0)) await act(async () => u());
  document.body.innerHTML = '';
});

interface R { id: string; g: string }
const rowsOf = (n: number, group = false): R[] => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, g: group ? `G${Math.floor(i / 5)}` : '' }));
const COLS = [{ key: 'id', header: 'Id', cell: (r: R) => r.id }];

async function mount(node: ReturnType<typeof h>) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  mounted.push(() => root.unmount());
  return { el, rerender: (n: ReturnType<typeof h>) => act(async () => root.render(n)) };
}
const ids = (el: HTMLElement, label?: string) => [...el.querySelectorAll(`${label ? `table[aria-label="${label}"] ` : ''}tbody tr[data-phone-row] td`)].map((t) => t.textContent);
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const table = (rows: R[], extra: Record<string, unknown> = {}) => h(DataTable<R>, { label: 'T', columns: COLS, rows, rowKey: (r: R) => r.id, emptyWords: 'none', ...extra });

describe('DataTable paging', () => {
  it('shows 10 rows by default with the range and a Rows per page selector', async () => {
    const { el } = await mount(table(rowsOf(84)));
    expect(ids(el)).toHaveLength(10);
    expect(el.querySelector('[data-table-range]')!.textContent).toBe('1–10 of 84');
    expect(el.textContent).toContain('Rows per page');
    expect([...el.querySelectorAll('select option')].map((o) => o.textContent)).toEqual(['10', '20', '30', '50']);
    expect(button(el, 'Previous').disabled).toBe(true);
  });

  it('hides the pager at 10 rows or fewer on the default size', async () => {
    const { el } = await mount(table(rowsOf(10)));
    expect(el.querySelector('[data-table-pager]')).toBeNull();
    expect(ids(el)).toHaveLength(10);
  });

  it('Next goes to rows 11-20 and writes ?page=2; Previous clears it', async () => {
    const { el } = await mount(table(rowsOf(84)));
    await act(async () => button(el, 'Next').click());
    expect(replaced.at(-1)).toBe('/x?page=2');
    const again = await mount(table(rowsOf(84)));
    expect(ids(again.el)[0]).toBe('r11');
    expect(again.el.querySelector('[data-table-range]')!.textContent).toBe('11–20 of 84');
    await act(async () => button(again.el, 'Previous').click());
    expect(replaced.at(-1)).toBe('/x');
  });

  it('changing the size writes ?size= and resets to page 1', async () => {
    query = 'page=3';
    const { el } = await mount(table(rowsOf(84)));
    const sel = el.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      sel.value = '30';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(replaced.at(-1)).toBe('/x?size=30');
    const again = await mount(table(rowsOf(84)));
    expect(ids(again.el)).toHaveLength(30);
    expect(again.el.querySelector('[data-table-range]')!.textContent).toBe('1–30 of 84');
  });

  it('a page past the end is the last page; a bad size is the default', async () => {
    query = 'page=99&size=7';
    const { el } = await mount(table(rowsOf(84)));
    expect(el.querySelector('[data-table-range]')!.textContent).toBe('81–84 of 84');
    expect(ids(el)).toHaveLength(4);
  });

  it('a prefix uses <prefix>_page and <prefix>_size and leaves the other table alone', async () => {
    query = 'remitted_page=2&page=3';
    const { el } = await mount(h('div', null, table(rowsOf(40), { label: 'A' }), table(rowsOf(40), { label: 'B', pagePrefix: 'remitted' })));
    expect(ids(el, 'A')[0]).toBe('r21');
    expect(ids(el, 'B')[0]).toBe('r11');
    await act(async () => button(el.querySelector('nav[aria-label="B pages"]') as HTMLElement, 'Next').click());
    expect(replaced.at(-1)).toBe('/x?remitted_page=3&page=3');
  });

  it('group header rows are not counted as rows', async () => {
    const { el } = await mount(table(rowsOf(30, true), { groupBy: (r: R) => r.g }));
    expect(ids(el)).toHaveLength(10);
    expect(el.querySelectorAll('tr[data-group-row]')).toHaveLength(2);
    expect(el.querySelector('[data-table-range]')!.textContent).toBe('1–10 of 30');
  });

  it('a changed filter sends the table back to page 1', async () => {
    query = 'q=r&page=3';
    const { el, rerender } = await mount(table(rowsOf(84)));
    expect(ids(el)[0]).toBe('r21');
    query = 'q=r1&page=3';
    await rerender(table(rowsOf(84)));
    expect(replaced.at(-1)).toBe('/x?q=r1');
  });
});

describe('AttentionDisclosure', () => {
  const card = (open?: boolean) => h(AttentionDisclosure, { id: 'v', count: 2, what: 'unresolved remittance variances', open, children: h('form', { 'data-card': '' }, 'the card') });
  it('is a compact "! 2 …" button; the card is inside, closed', async () => {
    const { el } = await mount(card());
    const d = el.querySelector('details')!;
    expect(d.hasAttribute('open')).toBe(false);
    expect(d.querySelector('summary')!.textContent).toBe('!2 unresolved remittance variances');
    expect(d.querySelector('[data-card]')).not.toBeNull();
  });
  it('starts open when told a typed flash is waiting', async () => {
    const { el } = await mount(card(true));
    expect(el.querySelector('details')!.hasAttribute('open')).toBe(true);
  });
});
