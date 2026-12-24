// @vitest-environment happy-dom
/**
 * T-787 - the till: a dine-in table with a pending order cannot be paid or voided. The REAL Orders container, a faked session read.
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, MENU, SNAPSHOT, id, PERSON } from './helpers/t527-menu';

const h = vi.hoisted(() => ({ enqueued: [] as { kind: string; payload: Record<string, unknown> }[], reserved: 0, served: [] as unknown[] }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('@/app/pos/refills/actions', () => ({
  listPhoneRequestsAction: async () => ({ ok: true, rows: [], counts: {} }),
  listPhoneServiceAction: async () => ({ ok: true, rows: [], grillerAmount: null }),
}));
vi.mock('@/app/pos/kitchen/actions', () => ({
  serveLineAction: async (i: unknown) => {
    h.served.push(i);
    return { ok: true, wrote: true };
  },
}));
vi.mock('@/lib/pos-device', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reserveTerminalSeq: async () => ++h.reserved,
  enqueue: async (e: { kind: string; payload: Record<string, unknown> }) => {
    h.enqueued.push(e);
    return { seq: h.enqueued.length, ...e };
  },
}));
vi.mock('@/lib/pos-print/adapter', () => ({ printLines: async () => 'printed', printerMode: () => 'browser', lastPrintFailure: () => null, printFailedNotice: (b: string) => b }));

import { Orders } from '@/app/pos/_orders/Orders';
import { PENDING_OFFLINE_NOTE } from '@/app/pos/_orders/pending';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = id(600);
const RICE = id(700);
const REFILL = id(701);
const STAND = { sessionId: A, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer: 2, openedAtDevice: '2026-11-07T09:00:00.000Z' };
const SENTENCE = '1 order is not served yet: Plain rice. Serve or cancel it first.';
const line = (served: boolean) => ({ id: RICE, kind: 'item', name: 'Plain rice', qty: 2, unitPrice: '40.00', kitchenStatus: served ? 'served' : 'queued', servedQty: served ? 2 : 0, bundleHeads: null, menuItemId: IDS.plain, discounts: [] });
const body = (o: { served?: boolean; refill?: boolean; phone?: number } = {}) => ({
  session: { id: A, mode: 'dine_in', standId: IDS.stand5, status: 'open', headsCashier: 2, headsServer: 2 },
  lines: [line(o.served !== false)],
  pending: {
    lines: [...(o.served === false ? [{ id: RICE, name: 'Plain rice' }] : []), ...(o.refill ? [{ id: REFILL, name: 'Rice refill' }] : [])],
    phoneOrders: o.phone ?? 0,
  },
});
const T_CASH = id(901);
const PAYMENT = {
  store: { storeId: id(1), name: 'Shareat Lipa', terminalNo: 1, vatRegistered: false, autoPrintReceipt: true, identity: { businessName: 'Test Legal Co', addressLines: ['1 Test St'], tin: '123-456-789-00002' } },
  tenders: [{ id: T_CASH, name: 'Cash', kind: 'cash' }],
  discountPresets: [],
  rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 },
  staff: [],
};

let host: HTMLDivElement;
let root: Root;
/** What the session read answers right now. */
let answer: () => Promise<unknown>;
const ok = (b: unknown) => async () => ({ ok: true, status: 200, json: async () => b });
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  h.enqueued = [];
  h.reserved = 0;
  h.served = [];
  answer = ok(body());
  vi.stubGlobal('fetch', () => answer());
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = () => undefined;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ctx = (o: { version?: number; online?: boolean; held?: string[] } = {}): PosContextValue =>
  ({
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, online: o.online !== false, openStands: [STAND], stateVersion: o.version ?? 1, pendingEvents: [],
    held: new Set(o.held ?? ['record_sale', 'serve_pos_ticket']),
    ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, payment: PAYMENT, reasons: [{ id: id(950), kind: 'table_void', label: 'Customer left' }] }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
  }) as unknown as PosContextValue;
const render = (o: Parameters<typeof ctx>[0] = {}) => act(async () => root.render(createElement(PosContext.Provider, { value: ctx(o) }, createElement(Orders))));
const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
const button = (text: RegExp | string, within: ParentNode = host) =>
  [...within.querySelectorAll('button')].find((b) => (typeof text === 'string' ? (b.textContent ?? '').trim() === text : text.test(b.textContent ?? ''))) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const open = async (o: Parameters<typeof ctx>[0] = {}) => {
  await render(o);
  await flush();
  await flush();
  await click(host.querySelector('button[aria-pressed]'));
};
const count = (s: string) => (host.textContent ?? '').split(s).length - 1;
const servedButton = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Served ${name}"]`);

describe('T-787 the table panel', () => {
  it('Pay and Void table are off with the sentence, shown once, and a poll that says served frees them', async () => {
    answer = ok(body({ served: false }));
    await open();
    expect(button('Pay')!.disabled).toBe(true);
    expect(button('Void table')!.disabled).toBe(true);
    expect(count(SENTENCE)).toBe(1);
    answer = ok(body());
    await render({ version: 2 });
    await flush();
    expect(button('Pay')!.disabled).toBe(false);
    expect(button('Void table')!.disabled).toBe(false);
    expect(count(SENTENCE)).toBe(0);
  });

  it('a waiting phone order holds them too', async () => {
    answer = ok(body({ phone: 1 }));
    await open();
    expect(button('Pay')!.disabled).toBe(true);
    expect(button('Void table')!.disabled).toBe(true);
    expect(host.textContent).toContain('A phone order is waiting. Confirm or decline it first.');
  });

  it('Served marks all that is left of the line; a queued refill has its own row', async () => {
    answer = ok(body({ served: false, refill: true }));
    await open();
    await click(servedButton('Plain rice'));
    await click(servedButton('Rice refill'));
    expect(h.served).toEqual([{ storeId: 's1', lineId: RICE }, { storeId: 's1', lineId: REFILL }]);
    expect(host.querySelector('button[aria-label="Cancel Rice refill"]')).toBeTruthy();
  });

  it('no Served button without the right, or offline', async () => {
    answer = ok(body({ served: false }));
    await open({ held: ['record_sale'] });
    expect(servedButton('Plain rice')).toBeNull();
    await render({ online: false });
    expect(servedButton('Plain rice')).toBeNull();
  });

  it('offline Pay and Void stay usable, with the note', async () => {
    answer = ok(body({ served: false }));
    await open({ online: true });
    await render({ online: false });
    expect(button('Pay')!.disabled).toBe(false);
    expect(button('Void table')!.disabled).toBe(false);
    expect(count(PENDING_OFFLINE_NOTE)).toBe(1);
    expect(count(SENTENCE)).toBe(0);
  });
});

const toFinish = async () => {
  await open();
  await click(button('Pay'));
  await click([...host.querySelectorAll('[aria-label="Pay with"] button')].find((b) => /^Cash/.test(b.textContent ?? '')));
};

describe('T-787 Finish asks first', () => {
  it('a pending order: the sentence shows, nothing is saved, no receipt number is used, the typed payment stays', async () => {
    await toFinish();
    answer = ok(body({ served: false }));
    await click(button(/^Finish/));
    await flush();
    expect(host.textContent).toContain(SENTENCE);
    expect(h.enqueued).toEqual([]);
    expect(h.reserved).toBe(0);
    expect(host.querySelectorAll('ul[aria-label="Payments"] > li')).toHaveLength(1);
    expect(button(/^Finish/)!.disabled).toBe(false);
  });

  it('a refusal for another reason shows its own sentence and saves nothing', async () => {
    await toFinish();
    answer = async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'This tablet works at one store only.' }) });
    await click(button(/^Finish/));
    await flush();
    expect(host.textContent).toContain('This tablet works at one store only.');
    expect(h.enqueued).toEqual([]);
  });

  it('no answer in 4 seconds: the sale goes through', async () => {
    await toFinish();
    vi.useFakeTimers();
    answer = () => new Promise(() => undefined);
    await click(button(/^Finish/));
    await act(async () => vi.advanceTimersByTimeAsync(3900));
    expect(h.enqueued).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(h.enqueued.map((e) => e.kind)).toEqual(['sale.completed']);
  });

  it('a network failure: the sale goes through', async () => {
    await toFinish();
    answer = async () => Promise.reject(new TypeError('Failed to fetch'));
    await click(button(/^Finish/));
    await flush();
    expect(h.enqueued.map((e) => e.kind)).toEqual(['sale.completed']);
  });

  it('a double tap while it asks pays once', async () => {
    await toFinish();
    let reply!: (v: unknown) => void;
    let asked = 0;
    answer = () => {
      asked += 1;
      return new Promise((r) => (reply = r));
    };
    const finish = button(/^Finish/)!;
    await act(async () => {
      finish.click();
      finish.click();
    });
    expect(button('Saving…')!.disabled).toBe(true);
    await act(async () => reply(await ok(body())()));
    await flush();
    expect(asked).toBe(1);
    expect(h.enqueued).toHaveLength(1);
    expect(h.reserved).toBe(1);
  });
});

describe('T-787 Void asks first', () => {
  const toConfirm = async () => {
    await open();
    await click(button('Void table'));
    const dialog = () => host.ownerDocument.querySelector('dialog') as HTMLElement;
    await click(button('Customer left', dialog()));
    return dialog;
  };
  const confirm = async (dialog: () => HTMLElement) => {
    await click([...dialog().querySelectorAll('button')].filter((b) => b.textContent === 'Void table').at(-1));
  };

  it('a pending order: the sentence shows in the dialog and nothing is saved', async () => {
    const dialog = await toConfirm();
    expect(dialog().textContent).not.toContain('kitchen lines are cancelled');
    answer = ok(body({ served: false }));
    await confirm(dialog);
    await flush();
    expect(dialog().textContent).toContain(SENTENCE);
    expect(h.enqueued).toEqual([]);
  });

  it('clear: an online void; no answer in 4 seconds: recorded as an offline void', async () => {
    const dialog = await toConfirm();
    await confirm(dialog);
    await flush();
    expect(h.enqueued.map((e) => [e.kind, e.payload.offline])).toEqual([['session.voided', false]]);

    await act(async () => root.unmount());
    root = createRoot(host);
    h.enqueued = [];
    const second = await toConfirm();
    vi.useFakeTimers();
    answer = () => new Promise(() => undefined);
    await confirm(second);
    await act(async () => vi.advanceTimersByTimeAsync(4100));
    expect(h.enqueued.map((e) => [e.kind, e.payload.offline])).toEqual([['session.voided', true]]);
  });
});
