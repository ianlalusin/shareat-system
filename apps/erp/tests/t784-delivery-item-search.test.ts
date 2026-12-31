// @vitest-environment happy-dom
/**
 * T-784 - the New delivery item box in a real DOM: usual items first, keyboard and touch pick the right id, typed words that
 * match nothing post nothing, and a half-filled line with no item stops the form.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { NewDeliveryForm } from '../src/app/inventory/deliveries/NewDeliveryForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});

const items = [
  { id: 'a', code: 'RM-001', name: 'Apple', baseUnit: 'kg' },
  { id: 'b', code: 'RM-002', name: 'Beef Belly', baseUnit: 'g' },
  { id: 'c', code: 'RM-003', name: 'Pork Belly', baseUnit: 'kg' },
  { id: 'd', code: 'DR-009', name: 'Cola', baseUnit: 'pcs' },
];

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      h(NewDeliveryForm, {
        action: () => {},
        storeId: 's',
        today: '2026-12-24',
        suppliers: [
          { id: 'meat', name: 'Meat Co', creditTermsDays: null },
          { id: 'new', name: 'New Co', creditTermsDays: null },
        ],
        items: items.map((i) => ({ ...i, hasCategory: true })),
        usual: { meat: ['c', 'b'] },
        hasReceivingRoom: true,
        billChoices: { moneyLines: { sources: [], staff: [] }, categories: [] },
        requestId: 'r',
      }),
    );
  });
  mounted.push(() => root.unmount());
  return host;
}

const boxes = (host: Element) => [...host.querySelectorAll<HTMLInputElement>('input[role="combobox"]')];
const posted = (host: Element) => [...host.querySelectorAll<HTMLInputElement>('input[name="itemId"]')].map((i) => i.value);
const field = (host: Element, name: string, n = 0) => host.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)[n]!;
const openList = (host: Element) => [...host.querySelectorAll<HTMLElement>('[data-combobox-pop]')].find((p) => !p.hidden);
const options = (host: Element) => [...(openList(host)?.querySelectorAll('[role="option"]') ?? [])].map((o) => o.textContent);
const groups = (host: Element) =>
  [...(openList(host)?.querySelectorAll('[role="group"]') ?? [])].map((g) => [
    g.getAttribute('aria-labelledby') ? g.firstElementChild!.textContent : null,
    [...g.querySelectorAll('[role="option"]')].map((o) => o.getAttribute('data-value')),
  ]);

const setValue = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
};
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    setValue(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const choose = (host: Element, supplier: string) =>
  act(async () => {
    const select = host.querySelector<HTMLSelectElement>('select[name="supplierId"]')!;
    setValue(select, supplier);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
const focus = (el: HTMLInputElement) => act(async () => el.focus());
const blur = (el: HTMLInputElement) => act(async () => el.blur());
const key = async (el: HTMLInputElement, k: string) => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  await act(async () => {
    el.dispatchEvent(event);
  });
  return event;
};
const tap = async (host: Element, id: string) => {
  const row = openList(host)!.querySelector<HTMLElement>(`[data-value="${id}"]`)!;
  await act(async () => {
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    row.click();
  });
};
const click = (el: HTMLElement) => act(async () => el.click());

describe('T-784 - the item box of a new delivery', () => {
  it('a line starts empty', async () => {
    const host = await mount();
    expect(posted(host)).toEqual(['']);
    expect(boxes(host)[0]!.value).toBe('');
    expect(field(host, 'purchaseUnit').value).toBe('');
  });

  it('the list opts out of the workspace rule that strips a bordered box of its fill', async () => {
    const host = await mount();
    expect(host.querySelector('[data-combobox-pop]')!.classList.contains('erp-keep-border')).toBe(true);
  });

  it('no supplier, or one with no history, shows no group', async () => {
    const host = await mount();
    await focus(boxes(host)[0]!);
    expect(groups(host)).toEqual([[null, ['a', 'b', 'c', 'd']]]);
    await blur(boxes(host)[0]!);
    await choose(host, 'new');
    await focus(boxes(host)[0]!);
    expect(groups(host)).toEqual([[null, ['a', 'b', 'c', 'd']]]);
  });

  it('a supplier puts its usual items on top, once; typed matches keep them on top', async () => {
    const host = await mount();
    await choose(host, 'meat');
    await focus(boxes(host)[0]!);
    expect(groups(host)).toEqual([
      ['Usual from Meat Co', ['c', 'b']],
      ['All items', ['a', 'd']],
    ]);
    await type(boxes(host)[0]!, 'BELL');
    expect(options(host)).toEqual(['Pork Belly (kg)', 'Beef Belly (g)']);
    await type(boxes(host)[0]!, 'dr-0');
    expect(options(host)).toEqual(['Cola (pcs)']);
  });

  it('keyboard: arrows and Enter pick the highlighted item and fill its unit', async () => {
    const host = await mount();
    const box = boxes(host)[0]!;
    await focus(box);
    await type(box, 'belly');
    await key(box, 'ArrowDown');
    const enter = await key(box, 'Enter');
    expect(enter.defaultPrevented).toBe(true);
    expect(posted(host)).toEqual(['c']);
    expect(box.value).toBe('Pork Belly (kg)');
    expect(box.getAttribute('aria-expanded')).toBe('false');
    expect(field(host, 'purchaseUnit').value).toBe('kg');
    expect(box.validity.valid).toBe(true);
  });

  it('Escape closes the list without reaching the dialog, and only then', async () => {
    const host = await mount();
    const box = boxes(host)[0]!;
    await focus(box);
    expect((await key(box, 'Escape')).defaultPrevented).toBe(true);
    expect(openList(host)).toBeUndefined();
    expect((await key(box, 'Escape')).defaultPrevented).toBe(false);
  });

  it('touch: a tap picks, and a typed purchase unit is never overwritten', async () => {
    const host = await mount();
    const box = boxes(host)[0]!;
    await focus(box);
    await tap(host, 'b');
    expect(posted(host)).toEqual(['b']);
    expect(field(host, 'purchaseUnit').value).toBe('g');
    await click(box);
    await tap(host, 'd');
    expect(field(host, 'purchaseUnit').value).toBe('pcs');
    await type(field(host, 'purchaseUnit'), 'kg');
    await click(box);
    await tap(host, 'b');
    expect(field(host, 'purchaseUnit').value).toBe('kg');
  });

  it('typed words that match nothing post nothing and say so', async () => {
    const host = await mount();
    const box = boxes(host)[0]!;
    await focus(box);
    await tap(host, 'a');
    await type(box, 'zzz');
    await blur(box);
    expect(posted(host)).toEqual(['']);
    expect(box.value).toBe('zzz');
    expect(host.textContent).toContain('Choose an item from the list.');
    expect(box.validity.valid).toBe(false);
  });

  it('leaving the box with an exact name or code picks it', async () => {
    const host = await mount();
    const box = boxes(host)[0]!;
    await focus(box);
    await type(box, 'rm-002');
    await blur(box);
    expect(posted(host)).toEqual(['b']);
  });

  it('changing the supplier never changes a chosen item', async () => {
    const host = await mount();
    await choose(host, 'meat');
    await focus(boxes(host)[0]!);
    await tap(host, 'a');
    await choose(host, 'new');
    expect(posted(host)).toEqual(['a']);
    expect(boxes(host)[0]!.value).toBe('Apple (kg)');
  });

  it('refuses a half-filled line with no item, and lets a completely empty extra line through', async () => {
    const host = await mount();
    const form = host.querySelector('form')!;
    const addLine = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Add line')!;
    await click(addLine);
    const [first, second] = boxes(host);
    await focus(first!);
    await tap(host, 'a');
    await type(field(host, 'orderedQuantity'), '2');
    await type(field(host, 'unitCost'), '5');
    expect(second!.validity.valid).toBe(true);
    for (const name of ['orderedQuantity', 'unitCost', 'purchaseUnit']) expect(field(host, name, 1).required).toBe(false);
    await type(field(host, 'unitCost', 1), '9');
    expect(second!.validity.customError).toBe(true);
    expect(second!.validationMessage).toBe('Choose an item from the list.');
    expect(form.checkValidity()).toBe(false);
  });
});
