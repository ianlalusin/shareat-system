// @vitest-environment happy-dom
/** T-782: the two "Retire" lines of the menu's ⋯ open the page that retires, not the menu. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/menu/package-actions', () => ({}));
vi.mock('../src/app/menu/item-actions', () => ({}));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown }) => h('a', { href: p.href }, p.children as never) }));

import { FlavourMore } from '../src/app/menu/FlavourControls';
import { MoreActions } from '../src/app/menu/PackageControls';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
async function retireHref(el: ReturnType<typeof h>, label: string) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return [...host.querySelectorAll('a')].find((a) => a.textContent === label)?.getAttribute('href');
}

describe('T-782 Retire links', () => {
  it('a package: that item\'s own page', async () => {
    const el = h(MoreActions, { storeId: 's', itemId: 'item-9', name: 'Set', variantId: 'v', slots: [], otherStores: [], canPrice: true, canManage: true });
    expect(await retireHref(el, 'Retire (on the item page)')).toBe('/menu/items/item-9');
  });

  it('a flavour: the flavours page', async () => {
    const el = h(FlavourMore, { groupId: 'g', id: 'f', name: 'Plain', canManage: true });
    expect(await retireHref(el, 'Retire (on the flavours page)')).toBe('/menu/flavours');
  });
});
