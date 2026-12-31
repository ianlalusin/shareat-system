// @vitest-environment happy-dom
/** T-795 section 5: the new-order choice, its price and hint; the delivery fill; the wording of a pack line. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { packQuantityText, packRecordText } from '@shareat/domain/pack';
import { NewOrderForm } from '../src/app/trade/orders/NewOrderForm';
import { PriceRateForm } from '../src/app/prices/PriceRateForm';
import { previewListRateAction } from '../src/app/customers/actions';
import { unitsFor } from '../src/app/inventory/deliveries/NewDeliveryForm';

vi.mock('../src/app/customers/actions', () => ({ setPriceAction: vi.fn(), previewListRateAction: vi.fn(async () => ({ cost: '40.00', price: '41.00' })) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});

async function mount(children: ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(children));
  mounted.push(() => root.unmount());
  return host;
}

const customer = (id: string, treatment: 'external' | 'internal' | 'inter_entity') => ({
  id, name: id, customerGroup: 'wholesale' as const, treatment, counterpartyStoreId: null, priceListId: null,
});

function form(opts: { treatment?: 'external' | 'internal' | 'inter_entity'; pack?: boolean; perPack?: boolean } = {}) {
  const pack = opts.pack === false ? null : { unit: 'pack' as const, size: '6' };
  return h(NewOrderForm, {
    action: () => undefined,
    storeId: 's', storeName: 'Store', today: '2026-01-15', branchPrices: { i1: '40.00' },
    customers: [customer('c1', opts.treatment ?? 'external')],
    items: [{ id: 'i1', code: 'ITM1', name: 'Milk drink', baseUnit: 'pcs', pack }],
    quotes: { c1: { i1: '54.17' } },
    packQuotes: { c1: { i1: { rate: '325.00', perPack: opts.perPack === true } } },
  });
}

const soldBy = (host: HTMLElement) =>
  [...host.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'pack'));
const rateBox = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[name="rate"]')!;
const hidden = (host: HTMLElement, name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value;

async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function choose(el: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('T-795 new order', () => {
  it('starts on Pcs unless the price row is marked per pack', async () => {
    const piece = await mount(form());
    expect(soldBy(piece)!.value).toBe('pcs');
    expect([...soldBy(piece)!.options].map((o) => o.text)).toEqual(['Pack (6 pcs)', 'Pcs']);
    expect(rateBox(piece).placeholder).toBe('₱54.17');
    const pack = await mount(form({ perPack: true }));
    expect(soldBy(pack)!.value).toBe('pack');
    expect(rateBox(pack).placeholder).toBe('₱325.00');
    expect(hidden(pack, 'sellBy')).toBe('pack');
    expect(hidden(pack, 'packSizeShown')).toBe('6');
  });

  it('the price default follows the choice, a typed price is cleared by changing it, and the hint counts pieces', async () => {
    const host = await mount(form());
    await type(rateBox(host), '50');
    await choose(soldBy(host)!, 'pack');
    expect(rateBox(host).value).toBe('');
    expect(rateBox(host).placeholder).toBe('₱325.00');
    await type(host.querySelector<HTMLInputElement>('input[name="quantity"]')!, '4');
    expect(host.textContent).toContain('4 packs = 24 pcs');
    await choose(soldBy(host)!, 'pcs');
    expect(host.textContent).not.toContain('= 24 pcs');
    expect(hidden(host, 'sellBy')).toBe('');
  });

  it('a refused save comes back with every line, the choice and the price', async () => {
    const node = form() as ReactElement<Record<string, unknown>>;
    const host = await mount(h(NewOrderForm, {
      ...(node.props as Parameters<typeof NewOrderForm>[0]),
      initial: { itemId: ['i1', 'i1'], quantity: ['1.5', '2'], sellBy: ['pack', ''], rate: ['300', ''], notes: 'call first' },
    }));
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="quantity"]')].map((i) => i.value)).toEqual(['1.5', '2']);
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="sellBy"]')].map((i) => i.value)).toEqual(['pack', '']);
    expect(rateBox(host).value).toBe('300');
    expect(host.querySelector<HTMLInputElement>('input[name="notes"]')!.value).toBe('call first');
  });

  it.each([
    ['our own store', { treatment: 'internal' as const, perPack: true }],
    ['another company', { treatment: 'inter_entity' as const, perPack: true }],
    ['an item with no pack', { pack: false, perPack: true }],
  ])('no choice for %s', async (_name, opts) => {
    const host = await mount(form(opts));
    expect(soldBy(host)).toBeUndefined();
    expect(hidden(host, 'sellBy')).toBe('');
  });
});

describe('T-795 price form', () => {
  const pack = { unit: 'pack' as const, size: '6' };
  it.each([[true, 'pack'], [false, 'pcs']] as const)('opens the way the item is priced today (per pack: %s)', async (perPack, unit) => {
    const host = await mount(h(PriceRateForm, { listId: 'l1', items: [{ id: 'i1', code: 'ITM1', name: 'Milk drink', baseUnit: 'pcs', pack, perPack }] }));
    expect(host.textContent).toContain(`priced per ${unit}`);
    await choose(host.querySelector<HTMLSelectElement>('select[name="itemId"]')!, 'i1');
    expect(host.querySelector<HTMLSelectElement>('select[name="unit"]')!.value).toBe(unit);
    await choose(host.querySelector<HTMLSelectElement>('select[name="pricingMode"]')!, 'fixed_markup');
    await type(host.querySelector<HTMLInputElement>('input[name="markupAmount"]')!, '6');
    await vi.waitFor(() => expect(previewListRateAction).toHaveBeenLastCalledWith(expect.objectContaining({ markupAmount: '6', unit })), { timeout: 5000 });
  });
});

describe('T-795 delivery fill', () => {
  const item = { id: 'i1', code: 'ITM1', name: 'Milk drink', baseUnit: 'pcs', hasCategory: true, pack: { unit: 'pack' as const, size: '6' } };
  const line = { key: 1, itemId: '', orderedQuantity: '', purchaseUnit: '', conversionFactor: '1', unitCost: '', unitTyped: false, factorTyped: false };

  it('fills both from the pack, and goes back to the base unit for an item with none', () => {
    const filled = unitsFor(line, item);
    expect(filled).toEqual({ purchaseUnit: 'pack', conversionFactor: '6', unitTyped: false });
    expect(unitsFor({ ...line, ...filled }, { ...item, pack: null })).toMatchObject({ purchaseUnit: 'pcs', conversionFactor: '1' });
  });

  it('never writes over what the person typed', () => {
    expect(unitsFor({ ...line, purchaseUnit: 'case', unitTyped: true }, item)).toMatchObject({ purchaseUnit: 'case', conversionFactor: '1' });
    expect(unitsFor({ ...line, conversionFactor: '12', factorTyped: true }, item)).toMatchObject({ purchaseUnit: 'pcs', conversionFactor: '12' });
    expect(unitsFor({ ...line, purchaseUnit: 'box', unitTyped: true, conversionFactor: '12', factorTyped: true }, item)).toMatchObject({ purchaseUnit: 'box', conversionFactor: '12' });
  });
});

describe('T-795 wording', () => {
  it('reads as packs and pieces', () => {
    expect(packQuantityText('24.000', '6.000', 'pack', 'pcs')).toBe('4 packs (24 pcs)');
    expect(packQuantityText('6.000', '6.000', 'box', 'pcs')).toBe('1 box (6 pcs)');
    expect(packRecordText('pack', '6.000000', 'pcs')).toBe('1 pack = 6 pcs');
  });
});
