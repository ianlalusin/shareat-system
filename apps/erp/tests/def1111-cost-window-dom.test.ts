// @vitest-environment happy-dom
/**
 * DEF-1111 - the "Cost & price setup" window on /prices names exactly the sizes a new main price will change, and starts the
 * "Copy main item price" switch where the shared rule puts it. The names come from `sizeLinkOf`, as on the page.
 */
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h1 = vi.hoisted(() => ({ save: vi.fn(async (..._a: unknown[]) => ({ writtenPrice: null, updatedVariationIds: [] })) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/prices', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/flash', () => ({ redirectWithFlash: async () => undefined }));
vi.mock('../src/lib/session', () => ({ requireActor: async () => ({ personId: 'p1', orgId: 'o1' }) }));
vi.mock('../src/app/menu/lib', () => ({
  isUuid: () => true,
  menuErrorMessage: (e: unknown) => String(e),
  opt: (fd: FormData, k: string) => (typeof fd.get(k) === 'string' && String(fd.get(k)).trim() !== '' ? String(fd.get(k)).trim() : undefined),
  str: (fd: FormData, k: string) => String(fd.get(k) ?? ''),
  requireId: (fd: FormData, k: string) => String(fd.get(k)),
  withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('@shareat/auth', async (orig) => ({ ...(await orig<object>()), authorize: async () => undefined, can: async () => true }));
vi.mock('@shareat/domain', async (orig) => ({ ...(await orig<object>()), saveVariantCostPricing: h1.save, assertVariantHasKitchenToSwitchOn: async () => undefined }));

import { CostPricingModal, type CostPricingModalProps } from '../src/app/prices/CostPricingModal';
import { saveCostPricingAction } from '../src/app/prices/cost-actions';
import { sizeLinkOf } from '../src/app/prices/size-link';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  h1.save.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

type Slots = Parameters<typeof sizeLinkOf>[0];
const slot = (variantId: string, amount: string | null, over: object = {}) =>
  ({ variantId, channel: 'store', daypartId: null, withdrawn: false, pricingMode: 'fixed', amount, bundleHeads: null, ...over }) as Slots[number];
const item = {
  name: 'Rice bowl',
  variants: [
    { id: 'main', label: null, isDefault: true },
    { id: 'reg', label: 'Regular', isDefault: false },
    { id: 'large', label: 'Large', isDefault: false },
    { id: 'party', label: 'Party', isDefault: false },
    { id: 'own', label: 'Own', isDefault: false },
    { id: 'lunch', label: 'Lunch', isDefault: false },
  ],
};
const slots: Slots = [slot('main', '199.00'), slot('reg', '199.00'), slot('large', '299.00'), slot('own', '199.00'), slot('lunch', '150.00', { daypartId: 'd1' })];
const rules = new Map([
  ['large', { inheritMainPrice: true }], // the DEF-1111 row: "copies the main price" stored beside a different price
  ['own', { inheritMainPrice: false }],
]);
const linkOf = (id: string, s = slots) => sizeLinkOf(s, rules, item, item.variants.find((v) => v.id === id)!);

const propsFor = (id: string, over: Partial<CostPricingModalProps> = {}): CostPricingModalProps => {
  const link = linkOf(id);
  return {
    storeId: 's1',
    variantId: id,
    label: 'Rice bowl',
    isDefault: id === 'main',
    followingSizes: link.followingSizes,
    lastDeliveryCost: null,
    initialManualCost: null,
    initialCostRuleMode: null,
    initialCostRuleValue: null,
    initialActiveSource: 'manual',
    initialLivePrice: slots.find((r) => r.variantId === id)?.amount ?? null,
    initialInheritMainPrice: link.followsMain,
    computedPrice: null,
    costRuleEnabled: false,
    trigger: 'Cost',
    triggerLabel: 'Edit cost',
    ...over,
  };
};
const show = (p: CostPricingModalProps) => act(async () => root.render(h(CostPricingModal, p)));
const input = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
/** What the server action hands the domain for the form as it stands. */
const sent = async () => {
  await saveCostPricingAction(new FormData(host.querySelector('form')!));
  return h1.save.mock.calls.at(-1)![1] as { manualCost: string | null; manualPrice: string | null; inheritMainPrice: boolean; activeSource: string; costRuleValue: string | null };
};

describe('the window of a main item', () => {
  it('names the sizes that follow it, with the right N: not a different price, an inherit-off rule or a menu-hour price', async () => {
    await show(propsFor('main'));
    expect(host.textContent).toContain('Updates 2 variations: Regular, Party');
    for (const other of ['Large', 'Own', 'Lunch']) expect(host.textContent).not.toContain(other);
    expect(host.querySelector('input[role="switch"]')).toBeNull();
  });

  it('one size reads "variation"; none shows no line', async () => {
    const one = linkOf('main', slots.concat(slot('party', '350.00'))).followingSizes;
    await show(propsFor('main', { followingSizes: one }));
    expect(host.textContent).toContain('Updates 1 variation: Regular');
    await show(propsFor('main', { followingSizes: [] }));
    expect(host.textContent).not.toContain('Updates');
  });

  it('typing only a cost sends no price; typing a price sends it', async () => {
    await show(propsFor('main'));
    await type(input('manualCost'), '80');
    expect(await sent()).toMatchObject({ manualCost: '80', manualPrice: null });
    await type(input('manualPrice'), '219');
    expect(await sent()).toMatchObject({ manualCost: '80', manualPrice: '219' });
  });

  it('after a save elsewhere the closed window restarts from the new price, so it cannot send the old one back', async () => {
    await show(propsFor('main'));
    await show(propsFor('main', { initialLivePrice: '219.00' }));
    expect(input('manualPrice').value).toBe('219');
    expect((await sent()).manualPrice).toBeNull();
  });

  it('a price with centavos is not filled in, so a cost still saves and the price is left alone', async () => {
    await show(propsFor('main', { initialLivePrice: '199.50' }));
    expect([input('manualPrice').value, input('manualPrice').placeholder]).toEqual(['', '199.50']);
    await type(input('manualCost'), '80');
    expect(await sent()).toMatchObject({ manualCost: '80', manualPrice: null });
  });

  it('"Use computed" fills a figure the form accepts and sends the cost rule', async () => {
    await show(propsFor('main', { initialManualCost: '100.00', initialCostRuleMode: 'fixed_markup', initialCostRuleValue: '119.0000', computedPrice: '219.00', costRuleEnabled: true }));
    const use = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use computed')!;
    await act(async () => use.click());
    expect(input('manualPrice').value).toBe('219');
    expect(await sent()).toMatchObject({ activeSource: 'cost_rule', costRuleValue: '119' });
  });

  it('a stored +₱ markup is filled in as a figure the form accepts', async () => {
    await show(propsFor('main', { initialManualCost: '100.00', initialCostRuleMode: 'fixed_markup', initialCostRuleValue: '119.0000' }));
    expect(input('costRuleValue').value).toBe('119');
  });
});

describe('the window of a size', () => {
  it.each([
    ['reg', true],
    ['party', true],
    ['large', false],
    ['own', false],
    ['lunch', false],
  ])('%s: the copy switch starts %s', async (id, on) => {
    await show(propsFor(id));
    expect(input('inheritMainPrice').checked).toBe(on);
    expect((await sent()).inheritMainPrice).toBe(on);
    expect(host.textContent).not.toContain('Updates');
  });
});
