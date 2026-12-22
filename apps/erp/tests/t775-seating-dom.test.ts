// @vitest-environment happy-dom
/** T-775 - the seat and take-out sheets and the table's details dialog, rendered in happy-dom. */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MENU } from './helpers/t527-menu';

vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('@/app/pos/_lobby/sheet-open', () => ({ useHoldSheetOpen: () => undefined }));

import { DetailsDialog, OrderDialog, type OrderSend } from '@/app/pos/_orders/OrderDialogs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name)!;
const click = (name: string) => act(async () => button(name).click());
const field = (label: string) => [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.querySelector<HTMLInputElement>('input, textarea')!;
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const count = (label: string) => host.querySelector(`[role="group"][aria-label="${label}"] [data-qty]`)!.textContent;
const stands = [{ id: 'st1', number: 1 }];
const render = (props: Record<string, unknown>) =>
  act(async () => root.render(createElement(OrderDialog, { menu: MENU, stands, tiles: [], onClose: () => undefined, onSend: async () => null, countLabels: ['Rice', 'Cheese'], mode: { kind: 'seat' }, ...props } as never)));

describe('the seat sheet', () => {
  it('counts follow the heads until one is changed, and the details row starts closed', async () => {
    const sent: OrderSend[] = [];
    await render({ onSend: async (o: OrderSend) => (sent.push(o), null) });
    expect([count('Rice'), count('Cheese')]).toEqual(['2', '2']);
    await click('More heads');
    expect([count('Rice'), count('Cheese')]).toEqual(['3', '3']);
    await click('Fewer Cheese');
    await click('More heads');
    expect([count('Rice'), count('Cheese')]).toEqual(['4', '2']);
    expect(host.querySelector('input')).toBeNull();
    await click('Table 1');
    await click('Start order · send to kitchen');
    expect(sent[0]!.seating).toEqual({ counts: [{ label: 'Rice', qty: 4 }, { label: 'Cheese', qty: 2 }], note: '', name: '', tin: '', address: '' });
  });

  it('opens Note, Name, TIN and Address, and pre-fills the name', async () => {
    await render({ prefill: { title: 'Seat Santos', heads: 3, cart: [], byHand: [], name: 'Santos' } });
    await click('Details');
    expect(field('Name').value).toBe('Santos');
    for (const l of ['Note', 'TIN', 'Address']) expect(field(l).value).toBe('');
  });

  it('a store with no counts shows none', async () => {
    await render({ countLabels: [] });
    expect(host.querySelector('[data-qty]')).toBeNull();
  });
});

describe('the take-out sheet', () => {
  it('Send stays off, with a hint, until there is a name', async () => {
    await render({ mode: { kind: 'take_out' }, prefill: { title: 'x', heads: 0, cart: [{ itemId: MENU.items.find((i) => i.name === 'Cola')!.id, qty: 1 }], byHand: [] } });
    expect(button('Send take-out order').disabled).toBe(true);
    expect(host.textContent).toContain('Enter a name first.');
    await type(field('Name'), 'Ana');
    expect(button('Send take-out order').disabled).toBe(false);
  });
});

describe('the details dialog', () => {
  it('starts with the table values and saves all four', async () => {
    const saved: unknown[] = [];
    await act(async () => root.render(createElement(DetailsDialog, { label: 'Table 1', values: { note: 'n', name: 'A', tin: '', address: 'x' }, onClose: () => undefined, onConfirm: async (v: unknown) => (saved.push(v), null) })));
    await type(field('Name'), 'B');
    await click('Save');
    expect(saved).toEqual([{ note: 'n', name: 'B', tin: '', address: 'x' }]);
  });
});
