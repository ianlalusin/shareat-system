// @vitest-environment happy-dom
/**
 * T-778 WO-7a - the Online tab in the real shell: who sees the tab, when the list is polled, the badge, the server's refusal word for word, blanked old orders,
 * offline, and Pay asking for the Pay screen. MUTANT INDEX: poll while offline; badge counting accepted orders.
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ online: true, push: vi.fn(), path: '/pos/online' }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => h.path, useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: h.push }) }));
vi.mock('@/app/sign-in/actions', () => ({ signOutAction: vi.fn() }));
vi.mock('@/app/pos/_shell/use-pos-state', () => ({ usePosState: () => ({ body: null, failures: 0, online: h.online }) }));
vi.mock('@/app/pos/_shell/use-device-sync', () => ({
  useDeviceSync: () => ({ offlineActor: null, setOfflineActor: () => undefined, pending: 0, sending: false, conflicts: 0, clearConflicts: () => undefined, needsInternet: false, unpaired: false }),
}));
vi.mock('@/app/pos/_shell/SwitchCashierDialog', () => ({ SwitchCashierDialog: () => null }));
vi.mock('@/app/pos/_lobby/use-lobby-poll', () => ({ useLobbyPoll: () => ({ list: null, loaded: false, error: null, refresh: async () => undefined }) }));
vi.mock('@/app/pos/_lobby/BirthdayPrompt', () => ({ BirthdayPrompt: () => null }));

import { PosShell, type PosShellProps } from '@/app/pos/_shell/PosShell';
import { usePos } from '@/app/pos/_shell/pos-context';
import { Online } from './Online';
import type { OnlineOrder } from './online-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const order = (over: Partial<OnlineOrder> = {}): OnlineOrder => ({
  orderId: 'o1', status: 'placed', fulfilment: 'pickup', payMethod: 'cod', name: 'Sample Diner', phone: '0900 000 0000', address: null, addressNotes: null, notes: null,
  lines: [{ name: 'Test bowl', variantLabel: null, optionNames: [], qty: 2 }], total: '100.00', sessionId: null, paymentConfirmed: false, paid: false, tableVoided: false, tenderId: null,
  createdAtMs: Date.now(), ...over,
});

let orders: OnlineOrder[] = [];
let refusal: string | null = null;
let calls: string[] = [];
let asked: string | null = null;
let listed: number[] = [];
const fetchStub = vi.fn(async (url: string) => {
  calls.push(url);
  if (url === '/api/pos/online/list') return new Response(JSON.stringify({ ok: true, orders }), { status: 200 });
  return refusal ? new Response(JSON.stringify({ ok: false, error: refusal }), { status: 409 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
});

function Spy({ children }: { children?: ReactNode }) {
  const pos = usePos();
  asked = pos?.payRequest ?? null;
  listed.push(pos?.siteOrders?.orders.length ?? 0);
  return children;
}

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function show(over: Partial<PosShellProps> = {}, facts = { on: true, open: false }) {
  await act(async () => {
    root.render(
      createElement(PosShell, {
        person: { personId: 'p1', displayName: 'Test Cashier' }, heldPos: ['record_sale'], stores: [{ id: 's1', name: 'Test store', online: facts }], pairedStoreId: 's1', erpHref: null,
        children: createElement(Spy, null, createElement(Online)),
        ...over,
      }),
    );
  });
  await flush();
}
const tab = () => [...host.querySelectorAll('nav a')].find((a) => a.textContent?.startsWith('Online'));
const listCalls = () => calls.filter((u) => u.endsWith('/list')).length;
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
const click = async (b: HTMLElement) => {
  await act(async () => b.click());
  await flush();
};

beforeEach(() => {
  h.online = true;
  h.path = '/pos/online';
  h.push.mockClear();
  orders = [order()];
  refusal = null;
  calls = [];
  asked = null;
  listed = [];
  vi.stubGlobal('fetch', fetchStub);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

describe('the tab', () => {
  it('is not offered without record_sale, and nothing is polled', async () => {
    await show({ heldPos: ['serve_pos_ticket'] });
    expect(tab()).toBeUndefined();
    expect(listCalls()).toBe(0);
  });
  it('is not offered and not polled where online ordering is off', async () => {
    await show({}, { on: false, open: false });
    expect(tab()).toBeUndefined();
    expect(listCalls()).toBe(0);
  });
  it('is offered with ordering off while an order is open', async () => {
    orders = [order({ status: 'accepted' })];
    await show({}, { on: false, open: true });
    expect(tab()).toBeDefined();
    expect(listCalls()).toBeGreaterThan(0);
  });
  it('badges only the orders still to accept', async () => {
    orders = [order(), order({ orderId: 'o2', status: 'accepted' }), order({ orderId: 'o3', status: 'ready' })];
    await show();
    expect(tab()!.textContent).toBe('Online1');
  });
});

describe('what the shell holds', () => {
  it('hands out no order once the cashier holds no record_sale', async () => {
    await show();
    expect(listed.at(-1)).toBe(1);
    listed = [];
    await show({ heldPos: ['serve_pos_ticket'] });
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((n) => n === 0)).toBe(true);
    expect(host.textContent).not.toContain('Sample Diner');
  });
  it('keeps a Pay request on /pos and drops it on any other tab', async () => {
    orders = [order({ status: 'accepted', sessionId: 'session-1' })];
    await show();
    await click(button('Preparing 1')!);
    await click(button('Pay')!);
    h.path = '/pos';
    await show();
    expect(asked).toBe('session-1');
    h.path = '/pos/kitchen';
    await show();
    expect(asked).toBeNull();
  });
});

describe('the poll', () => {
  it('asks nothing while offline, and the screen says so with every action off', async () => {
    await show();
    expect(listCalls()).toBeGreaterThan(0);
    h.online = false;
    calls = [];
    await show();
    expect(listCalls()).toBe(0);
    expect(host.textContent).toContain('Needs internet.');
    expect(button('Accept')!.disabled).toBe(true);
    expect(button('Reject')!.disabled).toBe(true);
  });
  it('never asks when the till starts offline', async () => {
    h.online = false;
    await show();
    expect(listCalls()).toBe(0);
  });
  it('asks nothing while the page is hidden', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await show();
    expect(listCalls()).toBe(0);
  });
  it('keeps the last list with a note when one poll fails', async () => {
    await show();
    fetchStub.mockImplementationOnce(async () => new Response('', { status: 502 }));
    await click(button('Accept')!);
    fetchStub.mockImplementationOnce(async () => new Response('', { status: 502 }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(host.textContent).toContain('Sample Diner');
    expect(host.textContent).toContain('could not be refreshed');
  });
});

describe('the rows', () => {
  it('shows a refusal in the server\'s own words and reads the list again', async () => {
    refusal = 'The price of this order changed. Call the customer.';
    await show();
    calls = [];
    await click(button('Accept')!);
    expect(host.textContent).toContain(refusal);
    expect(calls).toEqual(['/api/pos/online/accept', '/api/pos/online/list']);
  });
  it('sends one request for a double tap', async () => {
    await show();
    calls = [];
    const b = button('Accept')!;
    await act(async () => { b.click(); b.click(); });
    await flush();
    expect(calls.filter((u) => u.endsWith('/accept'))).toHaveLength(1);
  });
  it('reads "Old order" for a blanked one, with no "null", and still offers its actions', async () => {
    orders = [order({ name: null, phone: null, address: null, fulfilment: 'delivery' })];
    await show();
    expect(host.textContent).toContain('Old order');
    expect(host.textContent).not.toContain('null');
    expect(button('Accept')!.disabled).toBe(false);
  });
  it('turns off Pay for an unconfirmed wallet order and says why', async () => {
    orders = [order({ status: 'accepted', payMethod: 'wallet', sessionId: 'o1' })];
    await show();
    await click(button('Preparing 1')!);
    expect(button('Pay')!.disabled).toBe(true);
    expect(host.textContent).toContain('Confirm the wallet payment first.');
  });
  it('Pay asks for the Pay screen of the session and goes to Orders, posting nothing', async () => {
    orders = [order({ status: 'accepted', sessionId: 'session-1' })];
    await show();
    await click(button('Preparing 1')!);
    calls = [];
    expect(button('Hand over')).toBeUndefined();
    expect(button('Pay')!.title).toBe('Open the Pay screen');
    await click(button('Pay')!);
    expect(h.push).toHaveBeenCalledWith('/pos');
    expect(asked).toBe('session-1');
    expect(calls.filter((u) => !u.endsWith('/list'))).toEqual([]);
  });
  it('once paid, the button is Hand over, which records it without opening Pay', async () => {
    orders = [order({ status: 'accepted', sessionId: 'session-1', paid: true })];
    await show();
    await click(button('Preparing 1')!);
    expect(button('Pay')).toBeUndefined();
    calls = [];
    await click(button('Hand over')!);
    expect(calls[0]).toBe('/api/pos/online/handed');
    expect(h.push).not.toHaveBeenCalled();
  });
});
