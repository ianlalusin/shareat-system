// @vitest-environment happy-dom
/**
 * T-787 - the till: a dine-in table with a pending order cannot be paid or voided. The REAL Orders container, a faked session read.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { PENDING_UNCHECKED_NOTE, checkPendingOrders } from '@/app/pos/_orders/pending';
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

type Ctx = { version?: number; online?: boolean; held?: string[]; stuck?: boolean; offlineActor?: boolean; events?: unknown[] };
const event = (seq: number, kind: string, payload: Record<string, unknown>) => ({ seq, kind, payload: { sessionId: A, ...payload }, occurredAtDevice: '2026-11-07T10:00:00.000Z' });
const NEW_LINE = event(1, 'lines.added', { lines: [{ lineId: id(702), menuItemId: IDS.plain, variantId: IDS.plainV, qty: 1, addedAtDevice: '2026-11-07T10:00:00.000Z' }] });
const ctx = (o: Ctx = {}): PosContextValue =>
  ({
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: o.offlineActor ? PERSON : null, online: o.online !== false, stuck: o.stuck === true, openStands: [STAND], stateVersion: o.version ?? 1, pendingEvents: o.events ?? [],
    held: new Set(o.held ?? ['record_sale', 'serve_pos_ticket']),
    ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, payment: PAYMENT, reasons: [{ id: id(950), kind: 'table_void', label: 'Customer left' }] }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
  }) as unknown as PosContextValue;
const render = (o: Ctx = {}) => act(async () => root.render(createElement(PosContext.Provider, { value: ctx(o) }, createElement(Orders))));
const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));
const button = (text: RegExp | string, within: ParentNode = host) =>
  [...within.querySelectorAll('button')].find((b) => (typeof text === 'string' ? (b.textContent ?? '').trim() === text : text.test(b.textContent ?? ''))) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined | null) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const open = async (o: Ctx = {}) => {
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
    expect(count(PENDING_UNCHECKED_NOTE)).toBe(1);
    expect(count(SENTENCE)).toBe(0);
  });
});

const toFinish = async (o: Ctx = {}) => {
  await open(o);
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

  it.each([401, 404])('a %s is no list of pending orders: the sale goes through', async (status) => {
    await toFinish();
    answer = async () => ({ ok: false, status, json: async () => ({ ok: false, error: 'This tablet works at one store only.' }) });
    await click(button(/^Finish/));
    await flush();
    expect(h.enqueued.map((e) => e.kind)).toEqual(['sale.completed']);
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
describe('T-787 the check itself', () => {
  const check = (res: { ok: boolean; status: number; json: () => Promise<unknown> }) => checkPendingOrders({ storeId: 's1', sessionId: A, fetch: (async () => res) as unknown as typeof fetch });

  it.each([400, 401, 403, 404, 500])('a %s is unreachable', async (status) => {
    expect(await check({ ok: false, status, json: async () => ({ ok: false, error: 'No.' }) })).toEqual({ kind: 'unreachable' });
  });

  it('a broken body is unreachable; an ok answer with a pending order stops', async () => {
    expect(await check({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError('bad')) })).toEqual({ kind: 'unreachable' });
    expect(await check({ ok: true, status: 200, json: async () => body({ served: false }) })).toEqual({ kind: 'stopped', sentence: SENTENCE });
  });
});

describe('T-787 the kitchen cannot be asked although the tablet is online', () => {
  const cases: [string, Ctx][] = [
    ['not sending', { stuck: true }],
    ['an offline sign-in', { offlineActor: true }],
  ];

  it.each(cases)('%s with an unsent line: Pay and Void on, the note, no Served button', async (_name, o) => {
    await open({ ...o, events: [NEW_LINE] });
    expect(button('Pay')!.disabled).toBe(false);
    expect(button('Void table')!.disabled).toBe(false);
    expect(count(PENDING_UNCHECKED_NOTE)).toBe(1);
    expect(host.textContent).not.toContain('not served yet');
    expect(host.querySelector('button[aria-label^="Served "]')).toBeNull();
  });

  it.each(cases)('%s: Finish does not ask the server', async (_name, o) => {
    await toFinish({ ...o, events: [NEW_LINE] });
    let asked = 0;
    answer = () => {
      asked += 1;
      return ok(body({ served: false }))();
    };
    await click(button(/^Finish/));
    await flush();
    expect(asked).toBe(0);
    expect(h.enqueued.map((e) => e.kind)).toEqual(['sale.completed']);
  });

  it.each(cases)('%s: the void is recorded as offline', async (_name, o) => {
    await open({ ...o, events: [NEW_LINE] });
    await click(button('Void table'));
    const dialog = () => host.ownerDocument.querySelector('dialog') as HTMLElement;
    await click(button('Customer left', dialog()));
    await click([...dialog().querySelectorAll('button')].filter((b) => b.textContent === 'Void table').at(-1));
    await flush();
    expect(h.enqueued.map((e) => [e.kind, e.payload.offline])).toEqual([['session.voided', true]]);
  });

  it('sending again: held again', async () => {
    await open({ stuck: true, events: [NEW_LINE] });
    await render({ events: [NEW_LINE] });
    expect(button('Pay')!.disabled).toBe(true);
    expect(button('Void table')!.disabled).toBe(true);
    expect(count(PENDING_UNCHECKED_NOTE)).toBe(0);
  });

  it('the shell hands its own stuck state down', () => {
    const shell = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/app/pos/_shell/PosShell.tsx'), 'utf8');
    expect(shell).toContain('stuck: Boolean(stuck),');
  });
});

describe('T-787 what holds a table', () => {
  const pkg = { ...line(true), id: id(710), kind: 'package', name: 'Unli Grill' };
  const withLines = (lines: unknown[], waiting: { id: string; name: string }[] = []) => ok({ ...body(), lines, pending: { lines: waiting, phoneOrders: 0 } });

  it('a served package with a head-count change on its way does not hold', async () => {
    answer = withLines([pkg]);
    await open({ events: [event(1, 'heads.set', { headsCashier: 3 })] });
    expect(host.textContent).toContain('Sending');
    expect(button('Pay')!.disabled).toBe(false);
    expect(button('Void table')!.disabled).toBe(false);
  });

  it('a new line that is still being sent holds', async () => {
    await open({ events: [NEW_LINE] });
    expect(button('Pay')!.disabled).toBe(true);
    expect(host.textContent).toContain(SENTENCE);
  });

  it.each([
    ['unserved', line(false)],
    ['part-served', { ...line(false), servedQty: 1 }],
  ])('a cancel on its way does not hold, though the last server list still names the line (%s)', async (_name, l) => {
    answer = withLines([l, { ...line(true), id: id(711), name: 'Extra rice' }], [{ id: RICE, name: 'Plain rice' }]);
    await open({ events: [event(1, 'line.cancelled', { lineId: RICE })] });
    expect(button('Pay')!.disabled).toBe(false);
    expect(button('Void table')!.disabled).toBe(false);
    expect(host.textContent).not.toContain('not served yet');
  });

  it('nor does a refill whose cancel is on its way', async () => {
    answer = withLines([line(true)], [{ id: REFILL, name: 'Rice refill' }]);
    await open({ events: [event(1, 'line.cancelled', { lineId: REFILL })] });
    expect(button('Pay')!.disabled).toBe(false);
    expect(host.querySelector('button[aria-label="Cancel Rice refill"]')).toBeNull();
  });
});
