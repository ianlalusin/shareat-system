// @vitest-environment happy-dom
/**
 * T-778 WO-7b - a website order's table on the Orders screen: online prices, only items sold online, Void goes to the Online tab, Pay is filled in.
 * MUTANT INDEX: offer an item not sold online; price an added line at the store price; keep the Void button on an online table.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreMenuV2 } from '@shareat/domain';
import { IDS, MENU, SNAPSHOT, id, PERSON } from './helpers/t527-menu';
import { Orders } from '@/app/pos/_orders/Orders';
import { checkPendingOrders, PAYMENT_CHANGED } from '@/app/pos/_orders/pending';
import { onlineMenu } from '@/app/pos/_orders/online-menu';
import { pickerCatalog } from '@/app/pos/_orders/menu-filter';
import { projectOrders } from '@/app/pos/_orders/project';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';

const h = vi.hoisted(() => ({ enqueued: [] as unknown[] }));
vi.mock('@/lib/pos-device', async (orig) => ({ ...(await orig<Record<string, unknown>>()), reserveTerminalSeq: async () => 7, enqueue: async (e: object) => (h.enqueued.push(e), { seq: h.enqueued.length, ...e }) }));
vi.mock('@/lib/pos-print/adapter', () => ({ printLines: async () => 'printed', printerMode: () => 'browser', lastPrintFailure: () => null, printFailedNotice: (b: string) => b }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Item = StoreMenuV2['items'][number];
const sold = (amount: string) => ({ orderable: true as const, amount, bundleHeads: null, extraHeadAmount: null });
/** Pork belly (250 in store) and Unli Grill get an online price; so does a withdrawn-in-store Cola. Everything else is not sold online. */
const ONLINE_PRICES: Record<string, string> = { [IDS.pork]: '275.00', [IDS.unli]: '500.00', [IDS.plain]: '45.00' };
const priced: StoreMenuV2 = {
  ...MENU,
  items: MENU.items.map((i): Item => ({
    ...i,
    stationId: 'st1',
    variants: i.variants.map((v) => ({
      ...v,
      channels: { store: v.channels.store, online: ONLINE_PRICES[i.id] ? sold(ONLINE_PRICES[i.id]!) : v.channels.online },
      optionGroups: v.optionGroups.map((g) => ({ ...g, values: g.values.map((o) => ({ ...o, channels: { store: o.channels.store, online: { orderable: true as const, priceDelta: '20.00' } } })) })),
    })),
  })),
};
/** A price list cached before online prices existed. */
const older = { ...MENU, items: MENU.items.map((i) => ({ ...i, variants: i.variants.map((v) => ({ ...v, channels: { store: v.channels.store } })) })) } as unknown as StoreMenuV2;

const namesOf = (menu: StoreMenuV2) => pickerCatalog(menu, { packageOpen: false, takeOut: true }).flatMap((c) => c.items.map((i) => i.name));

describe('the online price list', () => {
  it('offers only what is sold online, at the online price', () => {
    const m = onlineMenu(priced)!;
    expect(m.items.map((i) => i.name).sort()).toEqual(['Plain rice', 'Pork belly']);
    expect(namesOf(m)).toEqual(['Pork belly', 'Plain rice']);
    const pork = m.items.find((i) => i.id === IDS.pork)!.variants[0]!;
    expect(pork.channels.store).toMatchObject({ amount: '275.00' });
    expect(pork.optionGroups[0]!.values[0]!.channels.store).toEqual({ orderable: true, priceDelta: '20.00' });
  });
  it('drops an item with no kitchen station, or a required choice with nothing sold online', () => {
    const noStation = { ...priced, items: priced.items.map((i) => (i.id === IDS.plain ? { ...i, stationId: null } : i)) };
    expect(namesOf(onlineMenu(noStation)!)).toEqual(['Pork belly']);
    const noSauce = {
      ...priced,
      items: priced.items.map((i) => (i.id === IDS.pork ? { ...i, variants: i.variants.map((v) => ({ ...v, optionGroups: v.optionGroups.map((g) => ({ ...g, values: g.values.map((o) => ({ ...o, channels: { store: o.channels.store, online: { orderable: false as const, notOffered: 'no_offer' as const } } })) })) })) } : i)),
    };
    expect(namesOf(onlineMenu(noSauce)!)).toEqual(['Plain rice']);
  });
  it('is absent from a price list without online prices', () => {
    expect(onlineMenu(older)).toBeNull();
  });
  it('prices a line this tablet added to an online table at the online price', () => {
    const stand = { sessionId: id(600), standId: null, standNumber: null, mode: 'take_out', headsCashier: 0, headsServer: null, openedAtDevice: '2026-11-07T09:00:00.000Z' };
    const added = { seq: 1, kind: 'lines.added', personId: PERSON, occurredAtDevice: '2026-11-07T10:00:00.000Z', payload: { sessionId: id(600), lines: [{ lineId: id(700), menuItemId: IDS.plain, variantId: IDS.plainV, qty: 1, addedAtDevice: '2026-11-07T10:00:00.000Z' }] } } as never;
    const price = (online: boolean) => projectOrders({ openStands: [{ ...stand, ...(online ? { online: true as const } : {}) }], sessions: {} }, [added], { stands: [], menu: priced }).sessions[id(600)]!.lines[0]!.unitPrice;
    expect(price(true)).toBe('45.00');
    expect(price(false)).toBe('40.00');
  });
});

const WEB = id(600);
const TILL = id(601);
const T = '2026-11-07T09:00:00.000Z';
const GCASH = id(902);
const stand = (sessionId: string, n: number, online: boolean) => ({ sessionId, standId: n === 5 ? IDS.stand5 : null, standNumber: n === 5 ? 5 : null, mode: n === 5 ? 'dine_in' : 'take_out', headsCashier: n === 5 ? 2 : 0, headsServer: n === 5 ? 2 : null, openedAtDevice: T, ...(online ? { online: true } : {}) });
const LINE = { id: id(700), kind: 'item', name: 'Plain rice', qty: 1, unitPrice: '45.00', kitchenStatus: 'queued', bundleHeads: null, menuItemId: IDS.plain, discounts: [] };

let host: HTMLDivElement;
let root: Root;

function till(menu: StoreMenuV2, takeOutOnline = true) {
  const value = {
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, online: true, openStands: [stand(WEB, 1, takeOutOnline), stand(TILL, 5, false)], stateVersion: 1, pendingEvents: [],
    ordersSnapshot: { stands: SNAPSHOT.stands, menu, payment: { discountPresets: [], chargePresets: [], tenders: [{ id: GCASH, name: 'GCash', kind: 'wallet' }], rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, staff: [], store: { vatRegistered: true, terminalNo: 1, code: 'TST', name: 'Test Store', receiptCopies: 1 } } },
    bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, payRequest: null, requestPay: () => undefined,
  } as unknown as PosContextValue;
  return createElement(PosContext.Provider, { value }, createElement(Orders));
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const show = async (menu: StoreMenuV2 = priced, takeOutOnline = true) => {
  await act(async () => root.render(till(menu, takeOutOnline)));
  await flush();
};
const tap = async (el: Element | undefined | null) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const tile = (label: RegExp) => [...host.querySelectorAll('button[aria-pressed]')].find((b) => label.test(b.textContent ?? ''));
const panelControl = (text: string) => [...host.querySelectorAll('aside button, aside a')].find((b) => (b.textContent ?? '').trim() === text) as HTMLButtonElement | undefined;

/** The website order as the server holds it, and every table read asked. */
const PAID = { orderId: WEB, status: 'accepted', payMethod: 'wallet', total: '45.00', tenderId: GCASH, tenderName: 'GCash', reference: '123456' };
const TAKEN_BACK = { orderId: WEB, status: 'accepted', payMethod: 'wallet', total: '45.00' };
let serverOrder: object;
let asked: number;
beforeEach(() => {
  serverOrder = PAID;
  asked = 0;
  h.enqueued = [];
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.startsWith('/api/pos/session/')) throw new Error('offline');
    const web = url.includes(WEB);
    asked++;
    return new Response(JSON.stringify({ session: { headsCashier: web ? 0 : 2, headsServer: web ? null : 2 }, lines: [LINE], ...(web ? { online: serverOrder } : {}) }), { status: 200 });
  });
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('an online table', () => {
  it('has Online where Void is, and it opens the Online tab', async () => {
    await show();
    await tap(tile(/Take-out/));
    const link = panelControl('Online')!;
    expect(link.getAttribute('href')).toBe('/pos/online');
    expect(link.getAttribute('title')).toBe('Cancel it from Online orders');
    expect(panelControl('Void table')).toBeUndefined();
    expect(panelControl('Voucher')).toBeUndefined();
    expect(tile(/Take-out/)!.textContent).toContain('Online order');
    await tap(tile(/Stand 5/));
    expect(panelControl('Void table')).toBeDefined();
    expect(panelControl('Voucher')).toBeDefined();
    expect(tile(/Stand 5/)!.textContent).not.toContain('Online order');
    expect(panelControl('Online')).toBeUndefined();
  });
  it('adds items from the online price list', async () => {
    await show();
    await tap(tile(/Take-out/));
    await tap(panelControl('Add items'));
    expect(host.textContent).toContain('Pork belly');
    expect(host.textContent).toContain('₱275.00');
    expect(host.textContent).not.toContain('₱250.00');
    for (const not of ['Unli Grill', 'Extra rice', 'Samgyup set', 'Soda']) expect(host.textContent).not.toContain(not);
  });
  it('cannot add items with a price list that has no online prices', async () => {
    await show(older);
    await tap(tile(/Take-out/));
    expect(panelControl('Add items')!.disabled).toBe(true);
    expect(host.querySelector('aside')!.textContent).toContain('Needs internet.');
    await tap(tile(/Stand 5/));
    expect(panelControl('Add items')!.disabled).toBe(false);
  });
  it('opens Pay with the diner money filled in', async () => {
    await show();
    await tap(tile(/Take-out/));
    await tap(panelControl('Pay'));
    expect(host.textContent).toContain('Paid by GCash. Reference 123456.');
  });
  const finish = () => [...host.querySelectorAll('button')].find((b) => /^Finish/.test(b.textContent ?? ''));
  it('Finish asks first: money taken back on another tablet queues nothing, and the screen is read again', async () => {
    await show();
    await tap(tile(/Take-out/));
    await tap(panelControl('Pay'));
    serverOrder = TAKEN_BACK;
    await tap(finish());
    await flush();
    expect(h.enqueued).toHaveLength(0);
    expect(host.textContent).toContain(PAYMENT_CHANGED);
    expect(host.textContent).toContain('Confirm the wallet payment on the Online tab first.');
  });
  it('an ordinary take-out table asks nothing before Finish', async () => {
    await show(priced, false);
    await tap(tile(/Take-out/));
    await tap(panelControl('Pay'));
    await tap([...host.querySelectorAll('[aria-label="Pay with"] button')].find((b) => b.textContent!.startsWith('GCash')));
    const ref = host.querySelector<HTMLInputElement>('input[aria-label="GCash Reference no."]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(ref, '123456');
      ref.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const before = asked;
    await tap(finish());
    await flush();
    expect(h.enqueued).toHaveLength(1);
    expect(asked).toBe(before);
  });
});

describe('the question at Finish for a website order', () => {
  const read = (over: { status?: string; online?: object | null } = {}) =>
    (async () => new Response(JSON.stringify({ session: { status: over.status ?? 'open' }, pending: { lines: [], phoneOrders: 0 }, ...(over.online === null ? {} : { online: over.online ?? PAID }) }), { status: 200 })) as unknown as typeof fetch;
  const ask = (fetch: typeof globalThis.fetch, online: typeof PAID | null = PAID) => checkPendingOrders({ storeId: 's1', sessionId: WEB, fetch, online });
  const changed = { kind: 'stopped', sentence: PAYMENT_CHANGED, reread: true };

  it('the same payment is clear', async () => {
    expect(await ask(read())).toEqual({ kind: 'clear' });
  });
  it.each([
    ['taken back', TAKEN_BACK],
    ['another tender', { ...PAID, tenderId: id(903) }],
    ['another reference', { ...PAID, reference: '999999' }],
    ['another total', { ...PAID, total: '46.00' }],
    ['another way of paying', { ...PAID, payMethod: 'cod' }],
    ['no order in the answer', null],
  ])('%s stops', async (_name, online) => {
    expect(await ask(read({ online }))).toEqual(changed);
  });
  it.each([['voided', 'This table was voided.'], ['paid', 'This table is already paid.']])('a %s table stops', async (status, sentence) => {
    expect(await ask(read({ status }))).toEqual({ kind: 'stopped', sentence });
  });
  it('no server is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect(await ask((async () => { throw new TypeError('offline'); }) as unknown as typeof fetch)).toEqual({ kind: 'unreachable' });
  });
  it('a call without an order looks at pending orders only', async () => {
    expect(await ask(read({ status: 'paid', online: null }), null)).toEqual({ kind: 'clear' });
  });
});
