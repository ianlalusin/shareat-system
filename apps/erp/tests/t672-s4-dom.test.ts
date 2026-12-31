// @vitest-environment happy-dom
/**
 * T-672 S4 / S4b - the À la carte & add-ons and Flavours tabs in a real DOM. Server actions are stubbed: what is under test is what the person sees and what is sent.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const { calls, state, make } = vi.hoisted(() => {
  const calls: { name: string; fd: FormData }[] = [];
  const state: { answer: { ok: true; message: string; note?: string } | { ok: false; error: string } } = { answer: { ok: true, message: 'ok' } };
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    return state.answer;
  };
  return { calls, state, make };
});
vi.mock('../src/app/menu/package-actions', () => ({
  quickPriceAction: make('price'),
  quickSwitchAction: make('switch'),
  quickKitchenAction: make('kitchen'),
  savePackageSetupAction: make('save'),
  copyPriceToStoreAction: make('copy'),
  movePackageAction: make('move'),
}));
vi.mock('../src/app/menu/actions', () => ({ addItemsToCategoryAction: async () => undefined, editCategoryAction: async () => undefined, retireCategoryAction: async () => undefined }));
vi.mock('next/navigation', () => ({ usePathname: () => '/menu', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
vi.mock('../src/app/menu/item-actions', () => ({
  onlinePriceAction: make('online'),
  soldOutTodayAction: make('soldout'),
  moveCategoryAction: make('moveCat'),
  addToMenuAction: make('addToMenu'),
  startFlavourListTabAction: make('startFlavours'),
  addFlavourTabAction: make('addFlavour'),
  renameFlavourTabAction: make('renameFlavour'),
  flavourSwitchAction: make('flavourSwitch'),
  moveFlavourAction: make('moveFlavour'),
  quickStorePriceAction: make('quickStore'),
  keepPriceAction: make('keep'),
  reorderFlavoursListAction: make('reorderFlavours'),
}));
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, 'aria-label': p['aria-label'], 'data-edit-for': p['data-edit-for'], className: p.className }, p.children as never) }));

import { menuView, priced } from './helpers/menu-view';
import { ItemsTab } from '../src/app/menu/ItemsTab';
import { FlavoursTab } from '../src/app/menu/FlavoursTab';
import { OnlinePriceCell, CategoryPick, SoldOutSwitch } from '../src/app/menu/ItemControls';
import type { OnePageData } from '../src/app/menu/one-page-data';
import type { ItemRow, FlavourRow } from '../src/app/menu/items-data';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  state.answer = { ok: true, message: 'ok' };
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host;
}
async function typeInto(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(el: Element | null) {
  expect(el, 'element to click is missing').not.toBeNull();
  await act(async () => (el as HTMLElement).click());
}
const byLabel = (root: ParentNode, label: string): HTMLElement | null => root.querySelector(`[aria-label="${label}"]`);
const text = (el: Element | null): string => el?.textContent ?? '';

const S = '11111111-1111-4111-8111-111111111111';
const V1 = '22222222-2222-4222-8222-222222222221';
const V2 = '22222222-2222-4222-8222-222222222222';
const V3 = '22222222-2222-4222-8222-222222222223';
const view = { text: 'Same as store', amount: '150.00', kind: 'same' as const, figure: '' };
const item = (o: Partial<ItemRow> & { variantId: string; name: string }): ItemRow => ({
  key: o.variantId,
  itemId: `item-${o.variantId}`,
  categoryId: 'cat-drinks',
  categoryName: 'Drinks',
  on: true,
  slots: [{ daypartId: null, daypartName: null, amount: '150.00', bundleHeads: null, extraHeadAmount: null }],
  storePrice: '150.00',
  online: view,
  itemName: o.name,
  storeLive: true,
  price: priced(o.storePrice ?? '150.00'),
  onHand: '24.000000',
  onHandUnit: 'pcs',
  stationId: 'st1',
  soldOut: false,
  soldOutWhy: null,
  soldOutVariantId: null,
  mayFlip: true,
  notSoldHere: false,
  virtual: null,
  problems: [],
  status: 'ready',
  ...o,
});
const rows: ItemRow[] = [
  item({ variantId: V1, name: 'Coke' }),
  item({ variantId: V2, name: 'Sprite', storePrice: '120.00', onHand: null, soldOut: true, soldOutWhy: { auto: false, by: 'Ana', at: '2:05 pm' } }),
  item({ variantId: V3, name: 'Fries', categoryId: 'cat-sides', categoryName: 'Sides', storePrice: '80.00', slots: [{ daypartId: null, daypartName: null, amount: '80.00', bundleHeads: null, extraHeadAmount: null }] }),
];
const data = {
  storeId: S,
  storeName: 'Lipa',
  hasDayparts: false,
  stations: [{ id: 'st1', name: 'Bar' }],
  canPrice: true,
  canPair: true,
  canKitchen: true,
  canManage: true,
  canSell: true,
  otherStores: [],
  packages: [],
  refills: [],
  refillChoices: [],
  flavourChoices: [],
  items: rows,
  itemCategories: [
    { id: 'cat-drinks', name: 'Drinks' },
    { id: 'cat-sides', name: 'Sides' },
  ],
  itemsLeftOut: 2,
  flavours: [],
  flavourGroupId: 'grp1',
  counts: { packages: 0, refills: 0, flavours: 0, items: 3, hours: null, kitchen: null },
  setupCounts: { packages: 0, refills: 0, flavours: 0, items: 0, hours: 0, kitchen: 0 },
} as unknown as OnePageData;

describe('Items tab - T-696 "Not on the menu yet" rows', () => {
  const STOCK = '33333333-3333-4333-8333-333333333333';
  const virtualRow = (canAdd: boolean): ItemRow =>
    item({
      key: `stock:${STOCK}`,
      variantId: '',
      itemId: STOCK,
      name: 'Pork belly',
      categoryId: '',
      categoryName: '',
      on: false,
      slots: [],
      storePrice: null,
      mayFlip: false,
      virtual: { stockItemId: STOCK, code: 'PRK-001', canAdd },
      problems: [{ code: 'no_menu_row', words: 'Not on the menu yet. Add it to the menu, then set the price and the kitchen.', fixHref: null, info: false }],
      status: 'needs_setup',
    });
  it('a virtual row sits in its own first section with the name, the code and "Add to the menu" for someone who may price here; no price, no On switch, no batch tick [kills: Add shown without canAdd / the row drawn as a normal priced row]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: [virtualRow(true), ...rows] }));
    const sec = host.querySelector('section[aria-label="Not on the menu yet"]')!;
    expect(sec).not.toBeNull();
    expect(host.querySelector('section')).toBe(sec);
    expect(text(sec)).toContain('Pork belly');
    expect(text(sec)).toContain('PRK-001');
    const btn = sec.querySelector<HTMLButtonElement>('button[aria-label="Add Pork belly to the menu"]')!;
    expect(text(btn)).toBe('Add to the menu');
    expect(sec.querySelector('[role="switch"]')).toBeNull();
    expect(sec.querySelector('input')).toBeNull();
    expect(host.querySelectorAll('section[aria-label="Drinks"] li[id]').length).toBe(2);
  });
  it('a viewer without the prices permission sees the row and the words, but no button [kills: the button shown to staff]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: [virtualRow(false)] }));
    expect(text(host.querySelector('section[aria-label="Not on the menu yet"]'))).toContain('Pork belly');
    expect(host.querySelector('button[aria-label="Add Pork belly to the menu"]')).toBeNull();
  });
  it('T-702: pressing Add opens the kitchen picker; Confirm stays disabled until a station is picked, then sends the store, the STOCK item AND the station; a refusal is said in the picker [kills: the wrong id sent / a silent refusal / the station not required / the station not sent]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: [virtualRow(true)] }));
    state.answer = { ok: false, error: 'It is already on the menu.' };
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Add Pork belly to the menu"]')!.click());
    expect(calls).toHaveLength(0); // the first press only opens the picker
    const dlg = host.querySelector('dialog')!;
    const confirm = [...dlg.querySelectorAll<HTMLButtonElement>('button')].find((x) => text(x) === 'Add to the menu')!;
    expect(confirm.disabled).toBe(true);
    const sel = dlg.querySelector<HTMLSelectElement>('select[aria-label="Kitchen station"]')!;
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Pick a station', 'Bar']);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, 'st1');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(confirm.disabled).toBe(false);
    await act(async () => confirm.click());
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('addToMenu');
    expect(calls[0]!.fd.get('storeId')).toBe(S);
    expect(calls[0]!.fd.get('itemId')).toBe(STOCK);
    expect(calls[0]!.fd.get('stationId')).toBe('st1');
    expect(text(dlg.querySelector('[role="alert"]'))).toBe('It is already on the menu.');
  });
});

describe('Items tab - operational columns (prices & stock moved out)', () => {
  it('shows Kitchen, Category, Status dot, Online switch, On switch, Sold out switch, and Edit link — NO Store price, Online price, or Stock columns', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    expect(host.querySelectorAll('section[aria-label="Drinks"] li[id]').length).toBe(2);
    expect(host.querySelectorAll('section[aria-label="Sides"] li[id]').length).toBe(1);
    expect(host.querySelector('#row-' + V1 + ' [data-online-cell]')).toBeNull();
    expect(host.querySelector(`#row-${V1} input[aria-label="Store price"]`)).toBeNull();
    expect(text(host)).not.toContain('Stock (base unit)');
    expect(host.querySelector(`#row-${V1} [role="switch"][aria-label="Online for Coke"]`)).not.toBeNull();
    expect(host.querySelector(`#row-${V1} [role="switch"][aria-label="Coke at this store"]`)).not.toBeNull();
    expect(host.querySelector(`#row-${V1} [role="img"][aria-label="Ready"]`)).not.toBeNull();
    expect(host.querySelector(`#row-${V1} a[data-edit-for="item-${V1}"]`)).not.toBeNull();
  });
  it('Status dot reflects Ready, Off, and Needs setup with accessible problem labels', async () => {
    const offRow = item({ variantId: V1, name: 'Coke', on: false, status: 'off' });
    const badRow = item({ variantId: V2, name: 'Sprite', status: 'needs_setup', problems: [{ code: 'no_price_here', words: 'No store price yet.', fixHref: null, info: false }] });
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: [offRow, badRow] }));
    expect(host.querySelector(`#row-${V1} [role="img"][aria-label="Off"]`)).not.toBeNull();
    expect(host.querySelector(`#row-${V2} [role="img"][aria-label="No store price yet."]`)).not.toBeNull();
  });
  it('the Sold out today badge and switch reflect the row, and there is NO Add-on switch or badge any more (T-730) [kills: flags read from the wrong row / add-on switch left]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const sprite = host.querySelector(`#row-${V2}`)!;
    expect(text(host)).not.toContain('Add-on');
    expect(host.querySelector('[role="switch"][aria-label$="is an add-on"]')).toBeNull();
    expect(text(sprite)).toContain('Sold out');
    expect(sprite.querySelector('[role="switch"][aria-label="Sprite sold out today"]')?.getAttribute('aria-checked')).toBe('true');
    const coke = host.querySelector(`#row-${V1}`)!;
    expect(coke.querySelector('[role="switch"][aria-label="Coke sold out today"]')?.getAttribute('aria-checked')).toBe('false');
  });
  it('says what was left out, under its category, and links to the full list [kills: wholesale items silently vanishing]', async () => {
    const overview = [`item-${V1}`, `item-${V2}`, 'x', 'y'].map((id) => ({ id, categoryId: 'cat-drinks', name: id, itemType: 'a_la_carte' as const, status: 'active' as const, missingRule: false, offeredAtStore: true, variantLabels: [] }));
    const host = await mount(h(ItemsTab, { view: menuView({ overview }), data, rows }));
    expect(text(host.querySelector('section[aria-label="Drinks"] [data-not-listed]'))).toContain('2 more items are not listed here.');
    expect(host.querySelector(`a[href="/menu/stores/${S}"]`)).not.toBeNull();
  });
  it('narrow-screen ⋯ holds dropped columns (Kitchen station, Category), with no Store price, Online price, or Stock entries', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const li = host.querySelector(`#row-${V1}`)!;
    expect(li.querySelector('[data-row-more]')).not.toBeNull();
    const sheetLabels = [...li.querySelectorAll('[data-row-sheet-closed] > ul > li')].map((n) => n.textContent ?? '');
    expect(sheetLabels).toEqual(expect.arrayContaining([expect.stringContaining('Kitchen station'), expect.stringContaining('Category')]));
    expect(sheetLabels.join(' ')).not.toContain('Store price');
    expect(sheetLabels.join(' ')).not.toContain('Online price');
    expect(sheetLabels.join(' ')).not.toContain('Stock (base unit)');
  });
});

describe('Sold out today switch', () => {
  it('Sold out today sends the store, the item, and soldOut=1 (and 0 to put it back); a sized dish sends its size [kills: wrong flag / store missing / size dropped]', async () => {
    const host = await mount(h(SoldOutSwitch, { storeId: S, itemId: 'i1', variantId: V1, name: 'Coke', soldOut: false, lockedBecause: null }));
    await click(host.querySelector('[role="switch"]'));
    expect(calls[0]!.name).toBe('soldout');
    expect(Object.fromEntries(calls[0]!.fd.entries())).toEqual({ storeId: S, itemId: 'i1', variantId: V1, soldOut: '1' });
    document.body.replaceChildren();
    const host2 = await mount(h(SoldOutSwitch, { storeId: S, itemId: 'i1', variantId: null, name: 'Coke', soldOut: true, lockedBecause: null }));
    await click(host2.querySelector('[role="switch"]'));
    expect(Object.fromEntries(calls[1]!.fd.entries())).toMatchObject({ soldOut: '0', variantId: '' });
  });
  it('a person who may not mark sold out sees it disabled with the reason; a refusal is said in words [kills: lock ignored / error swallowed]', async () => {
    const host = await mount(h(SoldOutSwitch, { storeId: S, itemId: 'i1', variantId: null, name: 'Coke', soldOut: false, lockedBecause: 'Only people who take orders can.' }));
    const sw = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(sw.disabled).toBe(true);
    expect(sw.title).toBe('Only people who take orders can.');
    document.body.replaceChildren();
    state.answer = { ok: false, error: 'You cannot mark items sold out here.' };
    const host2 = await mount(h(SoldOutSwitch, { storeId: S, itemId: 'i1', variantId: null, name: 'Coke', soldOut: false, lockedBecause: null }));
    await click(host2.querySelector('[role="switch"]'));
    expect(text(host2.querySelector('[role="alert"]'))).toBe('You cannot mark items sold out here.');
  });
});

async function pickKind(body: ParentNode, kind: string) {
  const sel = body.querySelector<HTMLSelectElement>('select[aria-label="How the online price follows the store price"]')!;
  await act(async () => {
    sel.value = kind;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('Online price window', () => {
  const cellProps: { storeId: string; name: string; variantIds: string[]; view: typeof view; storePrice: string | null; lockedBecause: string | null } = { storeId: S, name: 'Coke', variantIds: [V1], view, storePrice: '150.00', lockedBecause: null };
  const open = async (props = cellProps) => {
    const host = await mount(h(OnlinePriceCell, props));
    await click(host.querySelector('[data-online-cell] button'));
    return document.body;
  };
  it('choosing + pesos and typing 5 previews "Customers pay ₱155 online" and Save sends kind pesos, value 5 for that variant [kills: preview not live / sign lost / wrong variant]', async () => {
    const body = await open();
    await pickKind(body, 'pesos');
    await typeInto(body.querySelector('input[aria-label="Pesos to add or take off"]')!, '5');
    expect(text(body.querySelector('[role="status"]'))).toBe('Customers pay ₱155 online.');
    await click([...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') ?? null);
    expect(calls[0]!.name).toBe('online');
    expect(calls[0]!.fd.getAll('variantId')).toEqual([V1]);
    expect(calls[0]!.fd.get('kind')).toBe('pesos');
    expect(calls[0]!.fd.get('value')).toBe('5');
  });
  it('the − button sends a negative figure [kills: − treated as +]', async () => {
    const body = await open();
    await pickKind(body, 'percent');
    await click([...body.querySelectorAll('[role="radio"]')].find((b) => b.textContent === '−') ?? null);
    await typeInto(body.querySelector('input[aria-label="Percent to add or take off"]')!, '1');
    expect(text(body.querySelector('[role="status"]'))).toBe('Customers pay ₱148.50 online.');
    await click([...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') ?? null);
    expect(calls[0]!.fd.get('kind')).toBe('percent');
    expect(calls[0]!.fd.get('value')).toBe('-1');
  });
  it('Save is disabled until a figure is typed, and "Not online" needs none [kills: saving a blank as 0]', async () => {
    const body = await open();
    await pickKind(body, 'pesos');
    const save = () => [...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    await pickKind(body, 'not_online');
    expect(save().disabled).toBe(false);
    await click(save());
    expect(calls[0]!.fd.get('kind')).toBe('not_online');
  });
  it('a refusal stays in the window in words [kills: error swallowed / window closed on a failure]', async () => {
    state.answer = { ok: false, error: 'Coke: It has no store price here.' };
    const body = await open();
    await click([...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') ?? null);
    expect(text(body.querySelector('[role="alert"]'))).toBe('Coke: It has no store price here.');
    expect(body.querySelector('dialog[open]')).not.toBeNull();
  });
  it('a locked cell cannot save and says why [kills: lock ignored]', async () => {
    const body = await open({ ...cellProps, lockedBecause: 'You can see prices here but not change them.' });
    const save = [...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(text(body)).toContain('You can see prices here but not change them.');
  });
});

describe('Online price window - an own price is kept', () => {
  const own = { text: '₱160 (its own price)', amount: '160.00', kind: 'own' as const, figure: '' };
  const props = { storeId: S, name: 'Coke', variantIds: [V1], view: own, storePrice: '150.00', lockedBecause: null as string | null };
  const open = async () => {
    const host = await mount(h(OnlinePriceCell, props));
    await click(host.querySelector('[data-online-cell] button'));
    return document.body;
  };
  it('opens on "Own price ₱160", NOT "Same as store"; Save with no change writes nothing and closes [kills: an own price silently replaced by Same as store on Save]', async () => {
    const body = await open();
    const select = body.querySelector('select') as HTMLSelectElement;
    expect(select.value).toBe('own');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Own price ₱160', 'Same as store', 'Store price + or − pesos', 'Store price + or − percent', 'Not online']);
    await click([...body.querySelectorAll('button')].find((b) => b.textContent === 'Save price') ?? null);
    expect(calls).toHaveLength(0);
    expect(body.querySelector('dialog[open]')).toBeNull();
  });
  it('a store-following row has no "Own price" option [kills: the option shown for every row]', async () => {
    const host = await mount(h(OnlinePriceCell, { ...props, view }));
    await click(host.querySelector('[data-online-cell] button'));
    expect([...(document.body.querySelector('select') as HTMLSelectElement).options].some((o) => o.value === 'own')).toBe(false);
  });
});

describe('Batch online pricing (S4b)', () => {
  it('a row this person cannot batch-price (menu-hour pricing, not a super admin) has its checkbox disabled with the reason, and Select all skips it [kills: a tick the domain will refuse]', async () => {
    const locked = [item({ variantId: V1, name: 'Coke' }), item({ variantId: V2, name: 'Sprite', mayFlip: false })];
    const host = await mount(h(ItemsTab, { view: menuView(), data: { ...data, itemCategories: [{ id: 'cat-drinks', name: 'Drinks' }] } as unknown as OnePageData, rows: locked }));
    const boxes = [...host.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
    expect(boxes.map((b) => b.disabled)).toEqual([false, true]);
    expect(host.querySelector(`#row-${V2} [title*="super admin"]`)).not.toBeNull();
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Select all in Drinks') ?? null);
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(1);
  });
  const tick = async (host: HTMLElement, name: string) => click([...host.querySelectorAll('label')].find((l) => l.textContent === `Select ${name}`)?.querySelector('input') ?? null);
  it('no bar until something is ticked; then "Online price for 2 items" with a preview line each [kills: bar always shown / count wrong / preview missing]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    expect(host.querySelector('section[aria-label="Online price for the ticked items"]')).toBeNull();
    await tick(host, 'Coke');
    await tick(host, 'Fries');
    const bar = host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    expect(text(bar)).toContain('Online price for 2 items:');
    await typeInto(bar.querySelector('input[aria-label="Amount to add or take off"]')!, '5');
    expect([...bar.querySelectorAll('ul[aria-label="Preview"] li')].map((l) => l.textContent)).toEqual(['Coke ₱150 → ₱155 online', 'Fries ₱80 → ₱85 online']);
  });
  it('Apply sends every ticked variant in ONE call with the rule, then clears the ticks and says so [kills: one call per item / unticked sent / ticks left behind]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    await tick(host, 'Coke');
    await tick(host, 'Sprite');
    const bar = () => host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    await typeInto(bar().querySelector('input[aria-label="Amount to add or take off"]')!, '5');
    state.answer = { ok: true, message: 'Online price set for 2 items.' };
    await click([...bar().querySelectorAll('button')].find((b) => b.textContent === 'Apply') ?? null);
    expect(calls.length).toBe(1);
    expect(calls[0]!.fd.getAll('variantId')).toEqual([V1, V2]);
    expect(Object.fromEntries([...calls[0]!.fd.entries()].filter(([k]) => k !== 'variantId'))).toEqual({ storeId: S, kind: 'pesos', value: '5' });
    expect(text(bar())).toContain('Online price set for 2 items.');
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(0);
  });
  it('the − and % choices change the rule sent [kills: sign/unit ignored]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    await tick(host, 'Coke');
    const bar = () => host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    await click([...bar().querySelectorAll('[role="radio"]')].find((b) => b.textContent === '−') ?? null);
    await click([...bar().querySelectorAll('[role="radio"]')].find((b) => b.textContent === '%') ?? null);
    await typeInto(bar().querySelector('input[aria-label="Amount to add or take off"]')!, '1');
    expect([...bar().querySelectorAll('ul[aria-label="Preview"] li')].map((l) => l.textContent)).toEqual(['Coke ₱150 → ₱148.50 online']);
    await click([...bar().querySelectorAll('button')].find((b) => b.textContent === 'Apply') ?? null);
    expect(calls[0]!.fd.get('kind')).toBe('percent');
    expect(calls[0]!.fd.get('value')).toBe('-1');
  });
  it('an item with no store price is marked and Apply is disabled with the reason [kills: Apply allowed on a row the domain refuses]', async () => {
    const noPrice = [...rows, item({ variantId: '22222222-2222-4222-8222-222222222229', name: 'Tea', storePrice: null, on: false })];
    const host = await mount(h(ItemsTab, { view: menuView(), data: { ...data, items: noPrice } as OnePageData, rows: noPrice }));
    await tick(host, 'Tea');
    const bar = host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    await typeInto(bar.querySelector('input[aria-label="Amount to add or take off"]')!, '5');
    expect(text(bar.querySelector('ul[aria-label="Preview"] li'))).toBe('Tea: no store price here');
    const apply = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(apply.title).toContain('Untick');
  });
  it('a blank amount keeps Apply off and says what to type [kills: blank applied as 0]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    await tick(host, 'Coke');
    const bar = host.querySelector('section[aria-label="Online price for the ticked items"]')!;
    const apply = [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(apply.title).toBe('Type how many pesos to add or take off.');
  });
  it('"Select all in Drinks" ticks the category\'s rows only, and again clears them [kills: ticking every category / no toggle]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    const all = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Select all in Drinks')!;
    await click(all);
    expect([...host.querySelectorAll('input[type="checkbox"]:checked')].length).toBe(2);
    expect(text(host.querySelector('section[aria-label="Online price for the ticked items"]'))).toContain('2 items');
    expect(host.querySelector('section[aria-label="Sides"] input[type="checkbox"]')).toHaveProperty('checked', false);
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Clear Drinks') ?? null);
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(0);
  });
  it('a person who may not price sees no checkboxes or Select all [kills: checkboxes shown to read-only people]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data: { ...data, canPrice: false } as OnePageData, rows }));
    expect(host.querySelectorAll('input[type="checkbox"]').length).toBe(0);
    expect(host.querySelector('button[class*="underline"]')).toBeNull();
  });
});

describe('Flavours tab', () => {
  const flavours: FlavourRow[] = [
    { id: 'f1', name: 'Garlic', sortOrder: 1, on: true, priceDelta: '0.00', refills: 3, packages: 2, setupWords: null },
    { id: 'f2', name: 'Spicy', sortOrder: 2, on: false, priceDelta: null, refills: 1, packages: 1, setupWords: 'Off at Lipa, but Pork ticks it. Switch it on here, or untick it on the package.' },
  ];
  const fdata = { ...data, flavours } as unknown as OnePageData;
  it('lists each flavour with who uses it, the price change here, status and the switch [kills: used-by missing / status wrong]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    const garlic = host.querySelector('#row-f1')!;
    expect(text(garlic)).toContain('Used by 3 refills · 2 packages');
    expect(text(garlic)).toContain('Ready');
    expect(garlic.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    const spicy = host.querySelector('#row-f2')!;
    expect(text(spicy)).toContain('Needs setup');
    expect(spicy.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    expect(spicy.querySelector<HTMLInputElement>('input[aria-label="Spicy price change at this store"]')?.disabled).toBe(true);
  });
  it('switching a flavour on sends the store, the flavour, on, and a 0.00 change; off sends no change [kills: wrong direction / no default delta]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    await click(host.querySelector('#row-f2 [role="switch"]'));
    expect(Object.fromEntries(calls[0]!.fd.entries())).toEqual({ storeId: S, optionValueId: 'f2', mode: 'on', priceDelta: '0.00' });
    await click(host.querySelector('#row-f1 [role="switch"]'));
    expect(Object.fromEntries(calls[1]!.fd.entries())).toEqual({ storeId: S, optionValueId: 'f1', mode: 'off' });
  });
  it('the price change saves on Enter and Escape puts it back [kills: Enter ignored / Escape keeps the typing]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Garlic price change at this store"]')!;
    await typeInto(input, '10');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(input.value).toBe('0.00');
    expect(calls.length).toBe(0);
    await typeInto(input, '10');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(Object.fromEntries(calls[0]!.fd.entries())).toEqual({ storeId: S, optionValueId: 'f1', mode: 'on', priceDelta: '10' });
  });
  it('adding a flavour sends the name and clears the box; a refusal is said in words [kills: name not sent / box left full / error swallowed]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    const box = host.querySelector<HTMLInputElement>('input[aria-label="New flavour"]')!;
    await typeInto(box, 'Honey');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Add flavour') ?? null);
    expect(calls[0]!.fd.get('name')).toBe('Honey');
    expect(box.value).toBe('');
    state.answer = { ok: false, error: 'A flavour called Honey already exists.' };
    await typeInto(box, 'Honey');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Add flavour') ?? null);
    expect(text(host.querySelector('form [role="alert"]'))).toBe('A flavour called Honey already exists.');
  });
  it('rename sends the id and the new name [kills: rename sends the old name / wrong id]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    await click(byLabel(host.querySelector('#row-f1')!, 'Rename Garlic'));
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="Flavour name"]')!;
    await typeInto(input, 'Roasted garlic');
    await click([...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Save name') ?? null);
    expect(Object.fromEntries(calls[0]!.fd.entries())).toEqual({ id: 'f1', name: 'Roasted garlic' });
  });
  it('rename modal includes the Retire link for managers [kills: Retire unreachable after hiding ⋯]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    await click(byLabel(host.querySelector('#row-f1')!, 'Rename Garlic'));
    const link = [...document.body.querySelectorAll('dialog a')].find((a) => a.textContent?.includes('Retire'));
    expect(link?.getAttribute('href')).toBe('/menu/flavours');
  });
  it('dragging a flavour row saves the new order through reorderFlavoursListAction [kills: drag ignored / wrong payload]', async () => {
    const host = await mount(h(FlavoursTab, { data: fdata, rows: flavours, hasAny: true }));
    const f1 = host.querySelector<HTMLLIElement>('#row-f1')!;
    const f2 = host.querySelector<HTMLLIElement>('#row-f2')!;
    expect(f1.getAttribute('draggable')).toBe('true');
    const dt = {
      data: new Map<string, string>(),
      effectAllowed: '',
      dropEffect: '',
      setData(k: string, v: string) { this.data.set(k, v); },
      getData(k: string) { return this.data.get(k) ?? ''; },
    };
    const fire = (el: Element, type: string) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
      el.dispatchEvent(ev);
    };
    await act(async () => {
      fire(f2, 'dragstart');
      fire(f1, 'dragover');
      fire(f1, 'drop');
    });
    expect(calls.map((c) => c.name)).toEqual(['reorderFlavours']);
    expect(calls[0]!.fd.get('optionGroupId')).toBe('grp1');
    expect(JSON.parse(String(calls[0]!.fd.get('ids')))).toEqual(['f2', 'f1']);
  });
  it('with no flavour list yet it offers to start one (a manager) or says who can (everyone else) [kills: a blank tab]', async () => {
    const host = await mount(h(FlavoursTab, { data: { ...fdata, flavourGroupId: null } as unknown as OnePageData, rows: [], hasAny: false }));
    await click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Start your flavour list') ?? null);
    expect(calls[0]!.name).toBe('startFlavours');
    document.body.replaceChildren();
    const host2 = await mount(h(FlavoursTab, { data: { ...fdata, flavourGroupId: null, canManage: false } as unknown as OnePageData, rows: [], hasAny: false }));
    expect(text(host2)).toContain('Only a menu manager can start it.');
  });
  it('a person who cannot manage sees no add, rename or row menu [kills: controls shown to read-only people]', async () => {
    const host = await mount(h(FlavoursTab, { data: { ...fdata, canManage: false } as unknown as OnePageData, rows: flavours, hasAny: true }));
    expect(host.querySelector('input[aria-label="New flavour"]')).toBeNull();
    expect(byLabel(host, 'Rename Garlic')).toBeNull();
    expect(host.querySelector('[data-row-sheet-closed] :is(a, button, input, select)')).toBeNull(); // T-790: the ⋯ only reads out the dropped column
  });
});

describe('T-730 S2 - the category in the row and in the batch bar', () => {
  const MOVE_TO = [{ id: 'cat-drinks', name: 'Drinks' }, { id: 'cat-sides', name: 'Sides' }, { id: 'cat-extra', name: 'Extras' }];
  const catSelect = (root: ParentNode, name: string) => root.querySelector<HTMLSelectElement>(`select[aria-label="Category of ${name}"]`);
  const choose = async (sel: HTMLSelectElement, value: string) => act(async () => {
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  it('each row has a category select on its current category; picking another sends the item and the category at once [kills: select that does not save / wrong item]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows, moveTo: MOVE_TO }));
    const sel = catSelect(host.querySelector(`#row-${V1}`)!, 'Coke')!;
    expect(sel.value).toBe('cat-drinks');
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Drinks', 'Sides', 'Extras']);
    await choose(sel, 'cat-extra');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('moveCat');
    expect(Object.fromEntries(calls[0]!.fd.entries())).toEqual({ itemId: `item-${V1}`, categoryId: 'cat-extra' });
  });
  it('a refusal is said under the select and the select goes back [kills: a refused move that looks saved]', async () => {
    state.answer = { ok: false, error: '"Packages" is for packages and refills only.' };
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows, moveTo: MOVE_TO }));
    const sel = catSelect(host.querySelector(`#row-${V1}`)!, 'Coke')!;
    await choose(sel, 'cat-extra');
    expect(text(host.querySelector(`#row-${V1} [role="alert"]`))).toBe('"Packages" is for packages and refills only.');
    expect(catSelect(host.querySelector(`#row-${V1}`)!, 'Coke')!.value).toBe('cat-drinks');
  });
  it('a person who may not manage the menu sees no Edit link or category editor [kills: lock ignored]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data: { ...data, canManage: false } as OnePageData, rows, moveTo: MOVE_TO }));
    expect(host.querySelector('a[data-edit-for]')).toBeNull();
    expect(catSelect(host.querySelector(`#row-${V1}`)!, 'Coke')).toBeNull();
  });
  it('the batch bar moves the ticked items: "Move 2 items to Extras", ONE call with each item once [kills: one call per item / a sized dish sent twice]', async () => {
    const two = [item({ variantId: V1, name: 'Coke' }), item({ variantId: V2, name: 'Coke (L)', itemId: `item-${V1}` }), item({ variantId: V3, name: 'Fries', categoryId: 'cat-sides', categoryName: 'Sides' })];
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: two, moveTo: MOVE_TO }));
    const tick = async (name: string) => click([...host.querySelectorAll('label')].find((l) => l.textContent === `Select ${name}`)?.querySelector('input') ?? null);
    await tick('Coke');
    await tick('Coke (L)');
    await tick('Fries');
    const block = host.querySelector('[data-move-block]')!;
    const sel = block.querySelector<HTMLSelectElement>('select[aria-label="Move the ticked items to category"]')!;
    const move = [...block.querySelectorAll('button')].find((b) => b.textContent === 'Move') as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    await choose(sel, 'cat-extra');
    expect(text(block.querySelector('[role="status"]'))).toBe('Move 2 items to Extras');
    state.answer = { ok: true, message: 'Moved 2 items to the new category.' };
    await click(move);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.fd.getAll('itemId')).toEqual([`item-${V1}`, `item-${V3}`]);
    expect(calls[0]!.fd.get('categoryId')).toBe('cat-extra');
    expect(text(host.querySelector('section[aria-label="Online price for the ticked items"]'))).toContain('Moved 2 items to the new category.');
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(0);
  });
  it('T-767 S2: the batch bar sets the kitchen station of the ticked items, one quick call per item; a refusal names the item and keeps the ticks; no kitchen right = locked [kills: no batch kitchen / one item skipped / a refusal swallowed / lock ignored]', async () => {
    const three = [item({ variantId: V1, name: 'Coke' }), item({ variantId: V3, name: 'Fries', categoryId: 'cat-sides', categoryName: 'Sides' })];
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows: three, moveTo: MOVE_TO }));
    const tick = async (name: string) => click([...host.querySelectorAll('label')].find((l) => l.textContent === `Select ${name}`)?.querySelector('input') ?? null);
    await tick('Coke');
    await tick('Fries');
    const block = host.querySelector('[data-kitchen-block]')!;
    const sel = block.querySelector<HTMLSelectElement>('select[aria-label="Kitchen station for the ticked items"]')!;
    const set = [...block.querySelectorAll('button')].find((b) => b.textContent === 'Set') as HTMLButtonElement;
    expect(set.disabled).toBe(true);
    await choose(sel, 'st1');
    state.answer = { ok: false, error: 'Not allowed.' };
    await click(set);
    expect(calls.filter((c) => c.name === 'kitchen').map((c) => Object.fromEntries(c.fd.entries()))).toEqual([
      { storeId: S, itemId: `item-${V1}`, stationId: 'st1' },
      { storeId: S, itemId: `item-${V3}`, stationId: 'st1' },
    ]);
    expect(text(block.querySelector('[role="alert"]'))).toContain('Coke: Not allowed.');
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(2);
    calls.length = 0;
    state.answer = { ok: true, message: 'ok' };
    await click(set);
    expect(calls.filter((c) => c.name === 'kitchen')).toHaveLength(2);
    expect(host.querySelectorAll('input[type="checkbox"]:checked').length).toBe(0);
    document.body.replaceChildren();
    const locked = await mount(h(ItemsTab, { view: menuView(), data: { ...data, canKitchen: false } as OnePageData, rows: three, moveTo: MOVE_TO }));
    await click([...locked.querySelectorAll('label')].find((l) => l.textContent === 'Select Coke')?.querySelector('input') ?? null);
    const lsel = locked.querySelector<HTMLSelectElement>('select[aria-label="Kitchen station for the ticked items"]')!;
    expect(lsel.disabled).toBe(true);
    expect(lsel.title).toBe('You can see the kitchen station but not change it.');
  });
  it('without a category list there is no Move block (the Items tab of a store with no owner categories) [kills: an empty select offered]', async () => {
    const host = await mount(h(ItemsTab, { view: menuView(), data, rows }));
    await click([...host.querySelectorAll('label')].find((l) => l.textContent === 'Select Coke')?.querySelector('input') ?? null);
    expect(host.querySelector('[data-move-block]')).toBeNull();
    expect(host.querySelector('select[aria-label^="Category of"]')).toBeNull();
  });
  it('CategoryPick keeps a retired current category as a disabled option [kills: the select jumping to the first category]', async () => {
    const host = await mount(h(CategoryPick, { itemId: 'i1', name: 'Coke', categoryId: 'cat-old', categoryName: 'Old', options: MOVE_TO, lockedBecause: null }));
    const sel = host.querySelector('select')!;
    expect(sel.value).toBe('cat-old');
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Old', 'Drinks', 'Sides', 'Extras']);
  });
});
