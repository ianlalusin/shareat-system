// @vitest-environment happy-dom
/**
 * T-764 - the top-bar picker: "All stores" is offered only where the screen can show several stores, only with two or more stores, and (dashboard and reports)
 * only to a viewer who covers the whole organisation; choosing it pushes ?store=all and the cookie keeps the last single store behind it.
 * Mutants: drop the route check, drop the orgWide check, drop the two-store floor, write the cookie by hand - the matching test goes red.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const nav = vi.hoisted(() => ({ path: '/expenses', query: '', pushed: [] as string[] }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (u: string) => nav.pushed.push(u) }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.query),
}));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; className?: string }) => h('a', { href: p.href, className: p.className }, p.children as never) }));

import { HeaderStorePicker } from '../src/components/shell/HeaderStorePicker';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
afterEach(async () => {
  nav.path = '/expenses';
  nav.query = '';
  nav.pushed.length = 0;
  document.cookie = 'shareat_store=; path=/; max-age=0';
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
const stores = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, name: `Store ${i + 1}` }));
async function mount(props: { n?: number; initialId?: string; initialAll?: boolean; chosen?: boolean; orgWide?: boolean } = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(HeaderStorePicker, { stores: stores(props.n ?? 3), initialId: props.initialId ?? 's2', initialAll: props.initialAll, chosen: props.chosen, orgWide: props.orgWide })));
  mounted.push(() => root.unmount());
  return host;
}
const labels = (host: HTMLElement) => [...host.querySelector('select')!.options].map((o) => o.textContent);
const cookieValue = () => /(?:^|;\s*)shareat_store=([^;]*)/.exec(document.cookie)?.[1];

describe('HeaderStorePicker - All stores', () => {
  it('the option is first on a screen that can show several stores [kills: no option / wrong place]', async () => {
    const host = await mount();
    expect(labels(host)).toEqual(['All stores', 'Store 1', 'Store 2', 'Store 3']);
  });
  it('the option is absent on a one-store screen, which names the store it uses [kills: option everywhere]', async () => {
    nav.path = '/till';
    const host = await mount({ initialAll: true });
    expect(labels(host)).toEqual(['Store 1', 'Store 2', 'Store 3']);
    expect(host.querySelector('select')!.value).toBe('s2');
  });
  it('a path that merely starts like an opted-in one does not offer it [kills: startsWith on every route]', async () => {
    nav.path = '/expenses/new';
    expect(labels(await mount())).not.toContain('All stores');
  });
  it('absent with one store (the picker renders nothing at all)', async () => {
    const host = await mount({ n: 1 });
    expect(host.querySelector('select')).toBeNull();
  });
  it('absent on an orgWideOnly path for a viewer who is not org-wide; present for one who is [kills: orgWide ignored]', async () => {
    nav.path = '/reports/income-statement';
    expect(labels(await mount({ orgWide: false }))).not.toContain('All stores');
    expect(labels(await mount({ orgWide: true }))).toContain('All stores');
    nav.path = '/';
    document.body.replaceChildren();
    expect(labels(await mount({ orgWide: false }))).not.toContain('All stores');
  });
  it('choosing it pushes ?store=all and keeps the other query', async () => {
    nav.query = 'status=draft&ok=1';
    const host = await mount();
    const select = host.querySelector('select')!;
    await act(async () => {
      select.value = 'all';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(nav.pushed).toEqual(['/expenses?status=draft&store=all']);
  });
  it('?store=all shows All stores and the cookie written is all:<last single store> [kills: hand-built cookie / lost last store]', async () => {
    nav.query = 'store=all';
    const host = await mount({ initialId: 's3', initialAll: true });
    expect(host.querySelector('select')!.value).toBe('all');
    expect(cookieValue()).toBe('all:s3');
  });
  it('choosing a single store after All writes that store and shows it', async () => {
    nav.query = 'store=s1';
    const host = await mount({ initialId: 's3', initialAll: true });
    expect(host.querySelector('select')!.value).toBe('s1');
    expect(cookieValue()).toBe('s1');
  });
  it('a remembered All stores shows on the next list screen with no ?store=, and loading it rewrites nothing', async () => {
    const host = await mount({ initialId: 's3', initialAll: true });
    expect(host.querySelector('select')!.value).toBe('all');
    expect(cookieValue()).toBeUndefined();
  });
  it('a remembered single store shows that store; nothing remembered at all shows All stores on a list screen', async () => {
    expect((await mount({ initialId: 's3', initialAll: false })).querySelector('select')!.value).toBe('s3');
    document.body.replaceChildren();
    expect((await mount({ initialId: 's1', chosen: false })).querySelector('select')!.value).toBe('all');
  });
  it('an unknown ?store= is ignored: the remembered choice shows and nothing is written', async () => {
    nav.query = 'store=zzz';
    const host = await mount({ initialId: 's2' });
    expect(host.querySelector('select')!.value).toBe('s2');
    expect(cookieValue()).toBeUndefined();
  });
});
