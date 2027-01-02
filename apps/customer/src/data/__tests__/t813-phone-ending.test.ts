// @vitest-environment happy-dom
/**
 * WO-41 / T-813 — phone weak signal (DEF-1124) and end-of-meal thank-you/feedback screen.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpCustomerData } from '../http-customer-data';
import { CustomerProvider, useCart, useCustomerData, useSession } from '../provider';
import { RequireSession } from '@/components/app-shell';
import FeedbackPage from '@/app/feedback/page';
import { createFixtureCustomerData } from '../fixture-data';
import type { CustomerData } from '../customer-data';
import type { TableSession } from '../types';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/feedback' }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION: TableSession = {
  sessionId: 'sess-1',
  participantId: 'part-1',
  store: { id: 'st-1', name: 'SharEat Practice', googleReviewUrl: null },
  tableLabel: 'Table 1',
};

const makeData = (over: Partial<CustomerData> = {}): CustomerData => ({
  joinByPin: async () => ({ ok: true, value: SESSION }),
  joinByQr: async () => ({ ok: true, value: SESSION }),
  getMenu: async () => ({ ok: true, value: [] }),
  getMenuHash: async () => ({ ok: true, value: 'h1' }),
  getBanners: async () => ({ ok: true, value: [] }),
  placeOrder: async () => ({ ok: false, reason: 'Could not reach the server.' }),
  getOrders: async () => ({ ok: true, value: [] }),
  getBill: async () => ({ ok: false, reason: 'n/a' }),
  getServiceState: async () => ({ ok: false, reason: 'n/a' }),
  callStaff: async () => ({ ok: false, reason: 'n/a' }),
  requestGriller: async () => ({ ok: false, reason: 'n/a' }),
  requestBill: async () => ({ ok: false, reason: 'n/a' }),
  cancelBillRequest: async () => ({ ok: false, reason: 'n/a' }),
  submitFeedback: async () => ({ ok: true, value: { managerAlerted: false, googleReviewUrl: null } }),
  getFeedbackState: async () => ({ ok: true, value: { sent: false, rating: null, outcome: null } }),
  requestSignUpCode: async () => ({ ok: false, reason: 'n/a' }),
  signUp: async () => ({ ok: false, reason: 'n/a' }),
  signIn: async () => ({ ok: false, reason: 'n/a' }),
  subscribe: () => () => undefined,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('WO-41 / T-813 - HTTP 410 sets ended: true', () => {
  it('sets ended: true ONLY on HTTP 410, never on 500/403/network error', async () => {
    const http = createHttpCustomerData('');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'This table is closed.' }), { status: 410 })));
    const r410 = await http.getMenu('s1');
    expect(r410.ok).toBe(false);
    if (!r410.ok) expect(r410.ended).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'Server error.' }), { status: 500 })));
    const r500 = await http.getMenu('s1');
    expect(r500.ok).toBe(false);
    if (!r500.ok) expect(r500.ended).toBeUndefined();

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'Forbidden.' }), { status: 403 })));
    const r403 = await http.getMenu('s1');
    expect(r403.ok).toBe(false);
    if (!r403.ok) expect(r403.ended).toBeUndefined();

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const rNet = await http.getMenu('s1');
    expect(rNet.ok).toBe(false);
    if (!rNet.ok) expect(rNet.ended).toBeUndefined();
  });
});

describe('WO-41 / T-813 - weak signal keeps session and cart; 410 ends it', () => {
  it('a network failure on placeOrder keeps session and cart intact', async () => {
    window.sessionStorage.setItem('shareat.customer.session', JSON.stringify(SESSION));
    const data = makeData({
      getMenu: async () => ({ ok: false, reason: 'offline' }),
      placeOrder: async () => ({ ok: false, reason: 'offline' }),
    });
    let ctxRef!: {
      session: TableSession | null;
      cartSize: number;
      add: () => void;
      send: () => Promise<void>;
    };
    function Probe() {
      const s = useSession();
      const c = useCart();
      const d = useCustomerData();
      ctxRef = {
        session: s.session,
        cartSize: c.cart.lines.length,
        add: () => c.addToCart('item-1', { variantId: 'v1' }),
        send: async () => {
          await d.placeOrder(SESSION.sessionId, c.cart.lines, 'req-1', 'addon');
        },
      };
      return createElement('p', null, s.session ? 'active' : 'none');
    }
    await act(async () => root.render(createElement(CustomerProvider, { data, children: null }, createElement(Probe))));
    expect(ctxRef.session?.sessionId).toBe('sess-1');
    await act(async () => ctxRef.add());
    expect(ctxRef.cartSize).toBe(1);
    await act(async () => ctxRef.send());
    expect(ctxRef.session?.sessionId).toBe('sess-1');
    expect(ctxRef.cartSize).toBe(1);
    expect(window.sessionStorage.getItem('shareat.customer.session')).toBeTruthy();
  });

  it('a 410 ends the visit, saves finished visit, empties cart, and RequireSession offers Rate us + Join (never "paid")', async () => {
    window.sessionStorage.setItem('shareat.customer.session', JSON.stringify(SESSION));
    const data = makeData({
      getMenu: async () => ({ ok: false, reason: 'This table has ended.', ended: true }),
    });
    await act(async () =>
      root.render(
        createElement(CustomerProvider, { data, children: null }, createElement(RequireSession, null, createElement('p', null, 'inner'))),
      ),
    );
    expect(host.textContent).toContain('Thank you!');
    expect(host.textContent).toContain('Your visit has ended.');
    expect(host.textContent).toContain('Rate us');
    expect(host.textContent).toContain('Join');
    expect(host.textContent?.toLowerCase()).not.toContain('paid');
    expect(window.sessionStorage.getItem('shareat.customer.session')).toBeNull();
    expect(window.sessionStorage.getItem('shareat.customer.finished')).toBeTruthy();
  });

  it('a finished visit older than 24 hours (25h) is dropped automatically', async () => {
    const old = {
      sessionId: 'sess-old',
      participantId: 'part-old',
      storeName: 'SharEat Practice',
      tableLabel: 'Table 1',
      closedAt: Date.now() - 25 * 60 * 60 * 1000,
    };
    window.sessionStorage.setItem('shareat.customer.finished', JSON.stringify(old));
    await act(async () =>
      root.render(
        createElement(CustomerProvider, { data: makeData(), children: null }, createElement(RequireSession, null, createElement('p', null, 'inner'))),
      ),
    );
    expect(host.textContent).toContain('Join a table first');
    expect(window.sessionStorage.getItem('shareat.customer.finished')).toBeNull();
  });

  const FINISHED = { sessionId: 'sess-old', participantId: 'part-old', storeName: 'SharEat Practice', tableLabel: 'Table 1', closedAt: Date.now() };

  it('no Rate us once this phone sent its stars', async () => {
    window.sessionStorage.setItem('shareat.customer.finished', JSON.stringify({ ...FINISHED, rated: true }));
    await act(async () => root.render(createElement(CustomerProvider, { data: makeData(), children: null }, createElement(RequireSession, null, createElement('p', null, 'inner')))));
    expect(host.textContent).toContain('Thank you!');
    expect(host.textContent).not.toContain('Rate us');
  });

  it('feedback after the end goes out with the finished visit\'s ids and is remembered as sent', async () => {
    window.sessionStorage.setItem('shareat.customer.finished', JSON.stringify(FINISHED));
    const submitFeedback = vi.fn<CustomerData['submitFeedback']>(async () => ({ ok: true, value: { managerAlerted: false, googleReviewUrl: null } }));
    await act(async () => root.render(createElement(CustomerProvider, { data: makeData({ submitFeedback }), children: null }, createElement(FeedbackPage))));
    await act(async () => host.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')[4]!.click());
    await act(async () => [...host.querySelectorAll('button')].find((b) => /^send/i.test((b.textContent ?? '').trim()))!.click());
    expect(submitFeedback).toHaveBeenCalledWith('sess-old', 'part-old', 5, '', undefined);
    expect(JSON.parse(window.sessionStorage.getItem('shareat.customer.finished')!)).toMatchObject({ rated: true });
  });

  it('the demo data ends a table it no longer knows, so a reload does not leave the phone stuck', async () => {
    const r = await createFixtureCustomerData().getMenu('unknown');
    expect(r).toMatchObject({ ok: false, ended: true });
  });

  it('joining again clears the finished visit', async () => {
    const fin = {
      sessionId: 'sess-old',
      participantId: 'part-old',
      storeName: 'SharEat Practice',
      tableLabel: 'Table 1',
      closedAt: Date.now(),
    };
    window.sessionStorage.setItem('shareat.customer.finished', JSON.stringify(fin));
    let joinFn!: () => void;
    function Probe() {
      const s = useSession();
      joinFn = () => s.setSession(SESSION);
      return createElement('p', null, s.session ? 'active' : 'none');
    }
    await act(async () => root.render(createElement(CustomerProvider, { data: makeData(), children: null }, createElement(Probe))));
    await act(async () => joinFn());
    expect(window.sessionStorage.getItem('shareat.customer.finished')).toBeNull();
  });

  it('Orders empty hint says "Your add-ons and refills show up here."', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'app', 'orders', 'page.tsx'), 'utf8');
    expect(src).toContain('Your add-ons and refills show up here.');
    expect(src).not.toContain("Your server's package order");
  });
});
