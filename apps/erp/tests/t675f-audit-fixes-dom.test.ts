// @vitest-environment happy-dom
/**
 * T-675 F (audit fixes). Mutants, each turns a test below red: `/s+/g` for `/\s+/g` in DataTable (chip "Closed" reads "Clo ed"); go() reading the params of the
 * render instead of the live URL; a chip click leaving the debounce timer running (the typed search is lost or lands later); router.replace instead of
 * history.replaceState (a server round-trip per click); sortable header buttons staying in the tab order on a phone; a 32px header tap area; readPaging taking NaN or
 * a negative page; the remittance split dropping nothing-owed days or the newest-first order; "Ready to remit" repeated on the bottom table.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const realReplaceState = History.prototype.replaceState;
const writes: string[] = [];
const router = { replace: vi.fn() };
vi.mock('next/navigation', () => ({
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => router,
}));

import { DataTable } from '../src/components/ui/DataTable';
import { readPaging } from '../src/components/ui/PagedTable';
import { splitDays } from '../src/app/remittance/split-days';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers();
  writes.length = 0;
  router.replace.mockClear();
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('http://localhost/x');
  vi.spyOn(window.history, 'replaceState').mockImplementation((st, t, url) => {
    realReplaceState.call(window.history, st, t, url);
    writes.push(String(url));
  });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const u of mounted.splice(0)) await act(async () => u());
  document.body.innerHTML = '';
});

interface R { id: string; name: string; kind: string }
const KINDS = ['Closed', 'Waste', 'Sales'];
const rows: R[] = Array.from({ length: 9 }, (_, i) => ({ id: `r${i}`, name: `Item ${i}`, kind: KINDS[i % 3]! }));
const COLS = [
  { key: 'name', header: 'Name', cell: (r: R) => r.name },
  { key: 'kind', header: 'Kind', filter: 'values' as const, cell: (r: R) => r.kind },
];
async function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(h(DataTable<R>, { label: 'T', noun: 'items', columns: COLS, rows, rowKey: (r) => r.id, emptyWords: 'none' })));
  mounted.push(() => root.unmount());
  return el;
}
const chipsOf = (el: HTMLElement) => [...el.querySelectorAll('[data-table-chips] button')].map((b) => b.textContent);
const chipButton = (el: HTMLElement, start: string) => [...el.querySelectorAll('[data-table-chips] button')].find((b) => b.textContent!.startsWith(start)) as HTMLButtonElement;
async function typeItem(el: HTMLElement) {
  const box = el.querySelector('input[type="search"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'item');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('audit fixes', () => {
  it('chip values keep their letter s (Closed, Waste, Sales) [kills: /s+/g]', async () => {
    const el = await mount();
    expect(chipsOf(el)).toEqual(['All', 'Closed3', 'Waste3', 'Sales3']);
  });

  it('the URL is written with history.replaceState, never router.replace [kills: server round-trip per click]', async () => {
    const el = await mount();
    await act(async () => chipButton(el, 'Waste').click());
    expect(writes.at(-1)).toBe('/x?f_kind=Waste');
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('a chip click while a search is pending keeps the search and the timer never fires later [kills: timer left running]', async () => {
    const el = await mount();
    await typeItem(el);
    await act(async () => chipButton(el, 'Waste').click());
    expect(writes.at(-1)).toBe('/x?q=item&f_kind=Waste');
    const count = writes.length;
    await act(async () => vi.advanceTimersByTime(500));
    expect(writes.length).toBe(count);
    expect(new URLSearchParams(window.location.search).get('f_kind')).toBe('Waste');
  });

  it('a timer that fires after the URL moved on builds on the live URL [kills: params captured at render]', async () => {
    const el = await mount();
    await typeItem(el);
    realReplaceState.call(window.history, null, '', '/x?sort=name');
    await act(async () => vi.advanceTimersByTime(200));
    expect(writes.at(-1)).toBe('/x?sort=name&q=item');
  });

  it('on a phone the header sort buttons are display:none (out of the tab order); on a desktop the tap area is 44px [kills: focusable hidden buttons / 32px]', async () => {
    const el = await mount();
    const btn = el.querySelector('th[scope="col"] button[data-sort-button]') as HTMLButtonElement;
    expect(btn.className).toContain('max-md:hidden');
    expect(btn.className).toContain('before:-inset-y-1.5');
    expect(btn.className).toContain('md:min-h-8');
    expect(btn.className).toContain('min-h-11');
    expect(el.querySelector('th[scope="col"] span.md\\:hidden')!.textContent).toBe('Name');
  });

  it('readPaging: NaN, text, zero and a negative page all land on page 1; past the end lands on the last [kills: raw Number(page)]', () => {
    for (const bad of ['abc', 'NaN', '-3', '0', '', '-0.5']) expect(readPaging(bad, null, 84).page).toBe(1);
    expect(readPaging('99', null, 84).page).toBe(9);
    expect(readPaging('2.9', null, 84).page).toBe(2);
  });
});

describe('remittance split', () => {
  const day = (businessDate: string, owed: string, state: string) => ({ businessDate, owed, state });
  const days = [day('2026-12-01', '500.00', 'unremitted'), day('2026-11-28', '0.00', 'remitted'), day('2026-11-30', '0.00', 'nothing_owed'), day('2026-11-29', '0.00', 'remitted'), day('2026-11-27', '20.00', 'partially_remitted')];
  it('owed days go on top; remitted AND nothing-owed days at the bottom, newest first [kills: dropped nothing-owed / unsorted]', () => {
    const { notRemitted, remittedNewestFirst } = splitDays(days);
    expect(notRemitted.map((d) => d.businessDate)).toEqual(['2026-12-01', '2026-11-27']);
    expect(remittedNewestFirst.map((d) => d.businessDate)).toEqual(['2026-11-30', '2026-11-29', '2026-11-28']);
  });
  const src = () => readFileSync(resolve(process.cwd(), 'apps/erp/src/app/remittance/page.tsx'), 'utf8');
  it('"Ready to remit" is printed once, above the first table, and the bottom table is titled "Remitted and closed days"', () => {
    const s = src();
    expect(s.match(/Ready to remit/g)).toHaveLength(1);
    expect(s.indexOf('Ready to remit')).toBeLessThan(s.indexOf('label="Not yet remitted"'));
    expect(s.indexOf('label="Not yet remitted"')).toBeLessThan(s.indexOf('label="Remitted and closed days"'));
    expect(s).not.toContain('"Remitted days"');
  });
  it('the custody-findings card folds like the variance card; the variance button counts the other stores too [kills: count 0 when variances are elsewhere]', () => {
    const s = src();
    expect(s).toContain('<AttentionDisclosure id="custody-findings"');
    expect(s).toContain('count={Math.max(variances.length, orgVarianceCount)}');
  });
});

describe('the header never covers the rows', () => {
  it('the table is its own scroll box, so a header offset for the page bars would push it onto the first rows', () => {
    const source = readFileSync(resolve(process.cwd(), 'apps/erp/src/components/ui/PagedTable.tsx'), 'utf8');
    const header = /className=\{`(sticky [^`]*)`\}/.exec(source)![1]!;
    expect(header.match(/(?:[a-z0-9]+:)?top-\S+/g)).toEqual(['top-0']);
  });
});
