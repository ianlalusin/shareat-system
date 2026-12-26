// @vitest-environment happy-dom
/** DEF-1098: opening a record from a list must not save the record's title under the list's path ("Opening prep > Opening prep"). */
import { afterEach, expect, it, vi } from 'vitest';
import { createElement as h, startTransition } from 'react';
import { createRoot } from 'react-dom/client';

let path = '/customers';
vi.mock('next/navigation', () => ({ usePathname: () => path }));
import { Breadcrumbs } from '../src/components/shell/Breadcrumbs';

const observers: Array<{ live: boolean; fire: () => void }> = [];
vi.stubGlobal(
  'MutationObserver',
  class {
    entry: { live: boolean; fire: () => void };
    constructor(cb: () => void) {
      this.entry = { live: false, fire: cb };
      observers.push(this.entry);
    }
    observe() { this.entry.live = true; }
    disconnect() { this.entry.live = false; }
  },
);
afterEach(() => sessionStorage.clear());

const titles = () => JSON.parse(sessionStorage.getItem('erp-crumb-titles') ?? '{}') as Record<string, string>;
const until = (ok: () => boolean) => vi.waitFor(() => { if (!ok()) throw new Error('not yet'); });

it('the list keeps its own title when a record opens', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  // A real browser runs observers in the microtask after the commit, before passive effects; this ref callback stands at that point.
  const heading = (title: string) => h('h1', { key: title, ref: (el: Element | null) => { if (el) queueMicrotask(() => observers.filter((o) => o.live).forEach((o) => o.fire())); } }, title);
  const page = (title: string) => h('main', null, h(Breadcrumbs, { held: [] }), heading(title));

  root.render(page('Customers'));
  await until(() => titles()['/customers'] === 'Customers');
  startTransition(() => {
    path = '/customers/abc';
    root.render(page('Juan'));
  });
  await until(() => titles()['/customers/abc'] === 'Juan');
  expect(titles()['/customers']).toBe('Customers');
  root.unmount();
});
