// @vitest-environment happy-dom
import { createElement, act, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { money } from '@shareat/core/money';
import CartPage from '@/app/cart/page';
import { BillRequest } from '@/components/bill-request';
import { CallStaffButton } from '@/components/call-staff';
import { CustomerProvider, useCart, useNotice } from '@/data/provider';
import type { CustomerData } from '@/data/customer-data';
import type { OrderEvent } from '@/data/types';
import { newUuid } from '@/lib/ids';

/** T-812 (walk of 2 Jan 2027): the server takes only a plain uuid (`uuidInput`), but the phone sent `req-<uuid>`, so every order, staff call and bill request was refused. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/' }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // the server's own rule, packages/domain/src/pos/shared.ts
const SESSION = { sessionId: 's1', participantId: 'p1', tableLabel: 'T1', store: { id: 'st', name: 'Store' } };

let sent: string[] = [];
let push: (e: OrderEvent) => void = () => undefined;
const take = (i: number) => async (...a: unknown[]) => (sent.push(a[i] as string), { ok: true, value: { alreadyCalled: false } });
const source = {
  getMenu: async () => ({ ok: true, value: [{ id: 'cola', name: 'Cola', category: 'Drinks', kind: 'addon', price: money('80.00') }] }),
  getServiceState: async () => ({ ok: true, value: { requests: [], callOpen: false, griller: null, billRequest: null } }),
  placeOrder: take(2),
  callStaff: take(1),
  requestBill: take(1),
  subscribe: (_s: string, l: (e: OrderEvent) => void) => ((push = l), () => undefined),
} as unknown as CustomerData;

let notice: string | null = null;
function Seed(): ReactNode {
  const { addToCart } = useCart();
  notice = useNotice().notice?.text ?? null;
  useEffect(() => addToCart('cola'), []); // eslint-disable-line react-hooks/exhaustive-deps -- seed once
  return null;
}
async function mount(...screens: (() => ReactNode)[]) {
  window.sessionStorage.setItem('shareat.customer.session', JSON.stringify(SESSION));
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CustomerProvider, { data: source, children: [Seed, ...screens].map((c, n) => createElement(c, { key: n })) })));
  await act(async () => undefined);
  return root;
}
const press = (find: (b: HTMLButtonElement) => boolean) => act(async () => void [...document.querySelectorAll('button')].filter(find).at(-1)!.click());

afterEach(() => {
  sent = [];
  document.body.innerHTML = '';
});

describe('T-812 what the phone sends', () => {
  it('an order, a staff call and a bill request each carry a plain uuid [kills: a prefix the server refuses]', async () => {
    const root = await mount(CartPage as () => ReactNode, CallStaffButton, BillRequest);
    await press((b) => b.title === 'Send your order to your server');
    await press((b) => b.title === 'Call a staff member to your table');
    await press((b) => b.textContent === 'Call staff' && !b.title);
    await press((b) => b.textContent === 'Request bill');
    expect(sent).toHaveLength(3);
    for (const id of sent) expect(id).toMatch(UUID);
    expect(new Set(sent).size).toBe(3);
    await act(async () => root.unmount());
  });

  it('the 5-second refresh tick is not news; a real status is [kills: "Your order was sent" before anyone ordered]', async () => {
    const root = await mount();
    await act(async () => push({ orderId: '', status: 'waiting' }));
    expect(notice).toBeNull();
    await act(async () => push({ orderId: 'o1', status: 'confirmed' }));
    expect(notice).toBe('Your order was confirmed.');
    await act(async () => root.unmount());
  });
});

describe('T-812 newUuid', () => {
  it('is a version 4 uuid with and without crypto.randomUUID [kills: a phone on plain http sending a made-up shape]', () => {
    const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newUuid()).toMatch(V4);
    vi.stubGlobal('crypto', { getRandomValues: (b: Uint8Array) => b.fill(255) });
    expect(newUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    vi.unstubAllGlobals();
  });
});
