// @vitest-environment happy-dom
/**
 * T-672 S1 - the store picker (spec S1): up to 4 stores = a side-by-side pill; 5 or more = one dropdown; a search box once the list passes 8; a dropdown on a phone.
 * Mutants: change PILL_MAX / SEARCH_MIN, drop the select, drop the router push - the matching test goes red.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const pushed: string[] = [];
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (u: string) => pushed.push(u) }) }));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; className?: string }) => h('a', { href: p.href, className: p.className }, p.children as never) }));

import { StorePicker } from '../src/components/ui/StorePicker';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
afterEach(async () => {
  pushed.length = 0;
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
const stores = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, name: `Store ${i + 1}` }));
async function mount(n: number) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(StorePicker, { stores: stores(n), currentId: 's2', basePath: '/menu', params: { tab: 'refills' } })));
  mounted.push(() => root.unmount());
  return host;
}

describe('StorePicker', () => {
  it('two to four stores: a side-by-side pill with the current store marked, plus a dropdown for phone width [kills: no pill / no phone dropdown]', async () => {
    for (const n of [2, 4]) {
      const host = await mount(n);
      const pill = host.querySelector('nav[aria-label="Store"]')!;
      expect(pill.querySelectorAll('a, span[aria-current="page"]')).toHaveLength(n);
      expect(pill.querySelector('[aria-current="page"]')?.textContent).toBe('Store 2');
      expect(pill.className).toContain('hidden');
      expect(host.querySelector('select')!.className).toContain('sm:hidden');
      expect(host.querySelector('input[type="search"]')).toBeNull();
      await act(async () => host.remove());
    }
  });
  it('five or more stores: one dropdown only, no pill [kills: pill for a long list]', async () => {
    const host = await mount(5);
    expect(host.querySelector('nav[aria-label="Store"]')).toBeNull();
    const sel = host.querySelector('select')!;
    expect(sel.options).toHaveLength(5);
    expect(sel.className).not.toContain('sm:hidden');
    expect(host.querySelector('input[type="search"]')).toBeNull();
  });
  it('a search box appears only above 8 stores and filters the list, always keeping the current store [kills: threshold / filter]', async () => {
    expect((await mount(8)).querySelector('input[type="search"]')).toBeNull();
    const host = await mount(9);
    const find = host.querySelectorAll('input[type="search"]')[0] as HTMLInputElement;
    expect(find).toBeTruthy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(find, 'store 7');
      find.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const names = [...host.querySelectorAll('select')].at(-1)!.options;
    expect([...names].map((o) => o.textContent)).toEqual(['Store 2', 'Store 7']);
  });
  it('choosing a store goes to it on the same tab [kills: navigation dropped]', async () => {
    const host = await mount(6);
    const sel = host.querySelector('select')!;
    await act(async () => {
      sel.value = 's4';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(pushed).toEqual(['/menu?tab=refills&store=s4']);
  });
  it('one store: nothing is drawn [kills: a pointless picker]', async () => {
    expect((await mount(1)).textContent).toBe('');
  });
});
