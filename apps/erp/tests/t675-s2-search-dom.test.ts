// @vitest-environment happy-dom
/**
 * T-675 S2 - search, filters and sorting in the kit DataTable. One control row; search is debounced, case- and accent-insensitive and resets the page; header
 * sorting cycles asc -> desc -> default with aria-sort and sorts money and dates by raw value; enum chips carry counts; every control's state is in the URL with
 * the table prefix; an empty result says so and offers Clear; a table of 6 rows or fewer with nothing active shows no controls; the phone sheets are 44px.
 * Mutants (each turns a test below red): no accent folding; no debounce; no page reset on search; sort by text instead of sortValue; skip the "default" step of
 * the cycle; drop aria-sort; count chips over all rows instead of the narrowed ones; drop the prefix on q/sort/f_; Clear leaves the filters; noise rule 6 -> 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const realReplaceState = History.prototype.replaceState;
let query = '';
/** The URL the person is on: what useSearchParams reads AND what the table reads live from window.location. */
function setQuery(q: string) {
  query = q;
  realReplaceState.call(window.history, null, '', q ? `/x?${q}` : '/x');
}
const replaced: string[] = [];
vi.mock('next/navigation', () => ({
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(query),
}));

import { DataTable } from '../src/components/ui/DataTable';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
(HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) { this.setAttribute('open', ''); };
const mounted: Array<() => void> = [];
beforeEach(() => {
  setQuery('');
  replaced.length = 0;
  // The table updates the URL with history.replaceState (no server round-trip); this fake keeps `query` in step like Next's useSearchParams does.
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('http://localhost/x');
  // Next marks its own history entries with __NA and does not re-render for a call that carries the mark.
  realReplaceState.call(window.history, { __NA: true }, '', window.location.href);
  vi.spyOn(window.history, 'replaceState').mockImplementation((st, t, url) => {
    realReplaceState.call(window.history, { ...st, __NA: true }, t, url);
    replaced.push(String(url));
    if (st?.__NA) return;
    query = String(url).includes('?') ? String(url).split('?')[1]! : '';
  });
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  for (const u of mounted.splice(0)) await act(async () => u());
  document.body.innerHTML = '';
});

interface R { id: string; name: string; amount: number; date: string; kind: string }
const NAMES = ['Café Latte', 'Coke Zero', 'Cola', 'Tea', 'Milo', 'Water', 'Juice', 'Beer'];
const rows = (n = 8): R[] => Array.from({ length: n }, (_, i) => ({ id: `r${i + 1}`, name: NAMES[i % NAMES.length]! + (i >= NAMES.length ? ` ${i}` : ''), amount: [900, 1000, 95, 20000, 5, 70, 1500, 12][i % 8]!, date: `2026-0${(i % 9) + 1}-1${i % 3}`, kind: i % 3 === 0 ? 'Food' : i % 3 === 1 ? 'Drink' : 'Other' }));
const peso = (n: number) => `₱${n.toLocaleString('en-PH')}.00`;
const COLS = [
  { key: 'name', header: 'Name', cell: (r: R) => r.name },
  { key: 'amount', header: 'Amount', numeric: true, sortValue: (r: R) => r.amount, cell: (r: R) => peso(r.amount) },
  { key: 'date', header: 'Date', sortValue: (r: R) => r.date, cell: (r: R) => new Date(r.date).toDateString() },
  { key: 'kind', header: 'Kind', filter: 'values' as const, cell: (r: R) => r.kind },
  { key: 'actions', header: 'Actions', phoneBare: true, cell: (r: R) => h('a', { href: `/r/${r.id}` }, 'Edit') },
];
const table = (data: R[], extra: Record<string, unknown> = {}) => h(DataTable<R>, { label: 'T', noun: 'items', columns: COLS, rows: data, rowKey: (r: R) => r.id, emptyWords: 'none', ...extra });

async function mount(node: ReturnType<typeof h>) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  mounted.push(() => root.unmount());
  return { el, rerender: (n: ReturnType<typeof h>) => act(async () => root.render(n)) };
}
const names = (el: HTMLElement, label?: string) => [...el.querySelectorAll(`${label ? `table[aria-label="${label}"] ` : ''}tbody tr[data-phone-row] td:first-child`)].map((t) => t.textContent);
const search = (el: HTMLElement, label = 'Search items') => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const th = (el: HTMLElement, header: string) => [...el.querySelectorAll('th[scope="col"]')].find((t) => t.textContent?.trim().startsWith(header)) as HTMLElement;
const chipsBar = (el: HTMLElement) => el.querySelector('[data-table-chips]') as HTMLElement;
const chip = (el: HTMLElement, text: string) => [...chipsBar(el).querySelectorAll('button')].find((b) => b.textContent!.startsWith(text)) as HTMLButtonElement;

describe('search', () => {
  it('is debounced (~150 ms): nothing in the URL until the pause, then ?q=', async () => {
    const { el } = await mount(table(rows()));
    await typeInto(search(el), 'co');
    expect(replaced).toEqual([]);
    await act(async () => vi.advanceTimersByTime(149));
    expect(replaced).toEqual([]);
    await act(async () => vi.advanceTimersByTime(2));
    expect(replaced.at(-1)).toBe('/x?q=co');
  });

  it('is case- and accent-insensitive and matches any visible text column', async () => {
    setQuery('q=CAFE');
    const { el } = await mount(table(rows()));
    expect(names(el)).toEqual(['Café Latte']);
    setQuery('q=cola');
    const two = await mount(table(rows()));
    expect(names(two.el)).toEqual(['Cola']);
    setQuery('q=drink');
    const three = await mount(table(rows()));
    expect(names(three.el).length).toBe(3); // the Kind column is searched too
    setQuery('q=edit');
    const four = await mount(table(rows())); // an actions column is not searched
    expect(four.el.querySelector('[data-table-state="no-match"]')).not.toBeNull();
  });

  it('a new search goes back to page 1 in the same URL write', async () => {
    setQuery('page=2');
    const { el } = await mount(table(rows(30)));
    await typeInto(search(el), 'tea');
    await act(async () => vi.advanceTimersByTime(200));
    expect(replaced.at(-1)).toBe('/x?q=tea');
  });

  it('says how many records, and "n of N" when narrowed', async () => {
    const a = await mount(table(rows()));
    expect(a.el.querySelector('[data-table-count]')!.textContent).toBe('8 items');
    setQuery('q=co');
    const b = await mount(table(rows()));
    expect(b.el.querySelector('[data-table-count]')!.textContent).toBe('2 of 8');
  });
});

describe('sorting', () => {
  const headerBtn = (el: HTMLElement, h2: string) => th(el, h2).querySelector('button') as HTMLButtonElement;
  it('a header click cycles ascending, descending, then the page order, writing sort and dir', async () => {
    const { el } = await mount(table(rows()));
    expect(th(el, 'Amount').getAttribute('aria-sort')).toBe('none');
    await act(async () => headerBtn(el, 'Amount').click());
    expect(replaced.at(-1)).toBe('/x?sort=amount');
    await act(async () => headerBtn(el, 'Amount').click()); // URL is a fake: the component still sees the old query
    setQuery('sort=amount');
    const asc = await mount(table(rows()));
    expect(th(asc.el, 'Amount').getAttribute('aria-sort')).toBe('ascending');
    await act(async () => headerBtn(asc.el, 'Amount').click());
    expect(replaced.at(-1)).toBe('/x?sort=amount&dir=desc');
    setQuery('sort=amount&dir=desc');
    const desc = await mount(table(rows()));
    expect(th(desc.el, 'Amount').getAttribute('aria-sort')).toBe('descending');
    await act(async () => headerBtn(desc.el, 'Amount').click());
    expect(replaced.at(-1)).toBe('/x'); // back to the page's own order
  });

  it('money sorts by its raw number, not by the "₱..." words', async () => {
    setQuery('sort=amount');
    const { el } = await mount(table(rows()));
    // By words "₱1,000.00" < "₱12.00" < "₱5.00"; by value 5 < 12 < 70 < 95 < 900 < 1000 < 1500 < 20000.
    expect(names(el)).toEqual(['Milo', 'Beer', 'Water', 'Cola', 'Café Latte', 'Coke Zero', 'Juice', 'Tea']);
  });

  it('descending reverses; a date sorts by its raw ISO value, not its long words', async () => {
    setQuery('sort=amount&dir=desc');
    const a = await mount(table(rows()));
    expect(names(a.el)[0]).toBe('Tea');
    setQuery('sort=date');
    const data = rows();
    const b = await mount(table(data));
    const expected = [...data].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)).map((r) => r.name);
    expect(names(b.el)).toEqual(expected);
  });

  it('an actions column has no sort button and no aria-sort', async () => {
    const { el } = await mount(table(rows()));
    expect(th(el, 'Actions').querySelector('button')).toBeNull();
    expect(th(el, 'Actions').hasAttribute('aria-sort')).toBe(false);
  });

  it('inside groups the group order stays and rows sort within each group', async () => {
    setQuery('sort=amount');
    const data = rows(8);
    const { el } = await mount(table(data, { groupBy: (r: R) => r.kind }));
    expect([...el.querySelectorAll('tr[data-group-row]')].map((g) => g.textContent)).toEqual(['Food', 'Drink', 'Other']);
    expect(names(el).slice(0, 3)).toEqual(['Café Latte', 'Juice', 'Tea']); // Food rows: 900, 1500, 20000
  });
});

describe('filter chips', () => {
  it('one chip per value, "All" first, with counts', async () => {
    const { el } = await mount(table(rows()));
    const labels = [...chipsBar(el).querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['All', 'Food3', 'Drink3', 'Other2']);
  });

  it('a chip writes f_<column> and keeps only those rows; the other chips count what the search leaves', async () => {
    const { el } = await mount(table(rows()));
    await act(async () => chip(el, 'Drink').click());
    expect(replaced.at(-1)).toBe('/x?f_kind=Drink');
    setQuery('f_kind=Drink');
    const filtered = await mount(table(rows()));
    expect(names(filtered.el)).toHaveLength(3);
    expect(chip(filtered.el, 'Drink').getAttribute('aria-pressed')).toBe('true');
    setQuery('q=co');
    const narrowed = await mount(table(rows()));
    // "co" leaves Café Latte (Food)? no - "co" matches Coke Zero (Drink) and Cola (Other).
    expect([...chipsBar(narrowed.el).querySelectorAll('button')].map((b) => b.textContent)).toEqual(['All', 'Food0', 'Drink1', 'Other1']);
  });

  it('a chip click on the pressed chip clears it', async () => {
    setQuery('f_kind=Food');
    const { el } = await mount(table(rows()));
    await act(async () => chip(el, 'Food').click());
    expect(replaced.at(-1)).toBe('/x');
  });
});

describe('prefix', () => {
  it('q, sort, dir and f_ read the table prefix: the other table does not see them', async () => {
    setQuery('remitted_q=water&remitted_sort=amount&remitted_dir=desc');
    const { el } = await mount(h('div', null, table(rows(30), { label: 'A' }), table(rows(30), { label: 'B', pagePrefix: 'remitted' })));
    expect(names(el, 'A')).toHaveLength(10);
    expect(names(el, 'B').every((n) => /^Water/.test(n!))).toBe(true);
    expect(names(el, 'B').length).toBeGreaterThan(0);
    setQuery('remitted_f_kind=Food');
    const f = await mount(h('div', null, table(rows(30), { label: 'A' }), table(rows(30), { label: 'B', pagePrefix: 'remitted' })));
    expect(f.el.querySelector('table[aria-label="B"]')!.textContent).not.toContain('Drink');
    expect(f.el.querySelector('table[aria-label="A"]')!.textContent).toContain('Drink');
  });

  it('writes with the prefix', async () => {
    const { el } = await mount(h('div', null, table(rows(30), { label: 'A' }), table(rows(30), { label: 'B', pagePrefix: 'remitted' })));
    const boxes = [...el.querySelectorAll('input[type="search"]')] as HTMLInputElement[];
    await typeInto(boxes[1]!, 'tea');
    await act(async () => vi.advanceTimersByTime(200));
    expect(replaced.at(-1)).toBe('/x?remitted_q=tea');
    const sortBtn = el.querySelectorAll('table[aria-label="B"] th button')[1] as HTMLButtonElement;
    await act(async () => sortBtn.click());
    expect(replaced.at(-1)).toBe('/x?remitted_q=tea&remitted_sort=amount'); // the pending-then-live read keeps the search
  });
});

describe('empty result', () => {
  it('says what matched nothing and Clear search clears q and every filter', async () => {
    setQuery('q=coke&f_kind=Food&page=2');
    const { el } = await mount(table(rows()));
    const p = el.querySelector('[data-table-state="no-match"]')!;
    expect(p.textContent).toBe('No items match "coke". Clear search');
    expect(el.querySelector('table')).toBeNull();
    expect(el.querySelector('[data-table-controls]')).not.toBeNull(); // the way back stays on screen
    await act(async () => (p.querySelector('button') as HTMLButtonElement).click());
    expect(replaced.at(-1)).toBe('/x');
  });
});

describe('noise rule', () => {
  it('6 rows and nothing active: no control row, no pager', async () => {
    const { el } = await mount(table(rows(6)));
    expect(el.querySelector('[data-table-controls]')).toBeNull();
    expect(el.querySelector('[data-table-pager]')).toBeNull();
    expect(names(el)).toHaveLength(6);
  });
  it('7 rows get the control row', async () => {
    const { el } = await mount(table(rows(7)));
    expect(el.querySelector('[data-table-controls]')).not.toBeNull();
  });
  it('6 rows with a search active keep the control row (so it can be cleared)', async () => {
    setQuery('q=co');
    const { el } = await mount(table(rows(6)));
    expect(el.querySelector('[data-table-controls]')).not.toBeNull();
  });
});

describe('toolbar mode', () => {
  it('no second search box; ?q= is not applied here; sorting, the count and the column chips stay', async () => {
    setQuery('q=zzz');
    const { el } = await mount(table(rows(), { toolbar: true }));
    expect(el.querySelector('input[type="search"]')).toBeNull();
    expect(chipsBar(el)).not.toBeNull();
    expect(names(el)).toHaveLength(8);
    expect(th(el, 'Amount').querySelector('button')).not.toBeNull();
  });
});

describe('phone', () => {
  it('Filter · n and Sort: <column> buttons open 44px bottom sheets', async () => {
    setQuery('f_kind=Food&sort=amount&dir=desc');
    const { el } = await mount(table(rows()));
    const filterBtn = el.querySelector('[data-open-sheet="filter"]') as HTMLButtonElement;
    const sortBtn = el.querySelector('[data-open-sheet="sort"]') as HTMLButtonElement;
    expect(filterBtn.textContent).toBe('Filter · 1');
    expect(sortBtn.textContent).toBe('Sort: Amount ↓');
    await act(async () => sortBtn.click());
    const items = [...el.querySelectorAll('[data-sort-sheet] button')];
    expect(items.map((b) => b.textContent)).toEqual(['Default order', 'Name ↑', 'Name ↓', 'Amount ↑', 'Amount ↓', 'Date ↑', 'Date ↓', 'Kind ↑', 'Kind ↓']);
    expect(items.every((b) => b.className.includes('min-h-11'))).toBe(true);
    await act(async () => (items[3] as HTMLButtonElement).click());
    expect(replaced.at(-1)).toBe('/x?f_kind=Food&sort=amount');
    await act(async () => filterBtn.click());
    const chips = [...el.querySelectorAll('[data-filter-sheet] [role="group"] button')];
    expect(chips.length).toBe(4);
    expect(chips.every((b) => b.className.includes('min-h-11'))).toBe(true);
    await act(async () => (chips[2] as HTMLButtonElement).click());
    expect(replaced.at(-1)).toContain('f_kind=Drink');
  });
});
