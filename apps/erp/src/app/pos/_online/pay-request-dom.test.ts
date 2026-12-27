// @vitest-environment happy-dom
/**
 * T-778 WO-7a - the Orders tab answering the Online tab's Pay. The Payment panel is a stand-in that names its table.
 * MUTANT INDEX: remove `key={paying}`; drop the paid check; drop the "something is open" check.
 */
import { createElement, act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, MENU, SNAPSHOT, id, PERSON } from '../../../../tests/helpers/t527-menu';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('../_payment/PaymentPanel', () => ({ PaymentPanel: ({ sessionId }: { sessionId: string }) => createElement('p', { 'data-pay': sessionId }) }));

import { Orders } from '../_orders/Orders';
import { PosContext, type PosContextValue } from '../_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = id(600);
const B = id(601);
const T = '2026-11-07T09:00:00.000Z';
const stand = (sessionId: string, standNumber: number) => ({ sessionId, standId: IDS.stand5, standNumber, mode: 'dine_in', headsCashier: 2, headsServer: null, openedAtDevice: T });

let host: HTMLDivElement;
let root: Root;
let request: string | null;
let ask: (sessionId: string | null) => void;
let loadLines: () => void;
let events: unknown[];

function Till() {
  const [payRequest, requestPay] = useState<string | null>(null);
  request = payRequest;
  ask = requestPay;
  const value = {
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, online: true, openStands: [stand(A, 5), stand(B, 6)], stateVersion: 1, pendingEvents: events,
    ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, payment: { discountPresets: [], chargePresets: [], tenders: [], rules: {}, staff: [], store: {} } },
    bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, payRequest, requestPay,
  } as unknown as PosContextValue;
  return createElement(PosContext.Provider, { value }, createElement(Orders));
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const show = async () => {
  await act(async () => root.render(createElement(Till)));
  await flush();
};
const want = async (sessionId: string) => {
  await act(async () => ask(sessionId));
  await flush();
};
const paying = () => host.querySelector('[data-pay]')?.getAttribute('data-pay') ?? null;
const tile = (n: number) => [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((b) => b.textContent?.includes(`Stand ${n}`))!;

beforeEach(() => {
  events = [];
  // Every table read waits for loadLines(), so a slow connection can be played.
  const gate = new Promise<void>((r) => { loadLines = r; });
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.startsWith('/api/pos/session/')) throw new Error('offline');
    await gate;
    return new Response(JSON.stringify({ session: { headsCashier: 2, headsServer: null }, lines: [] }), { status: 200 });
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const load = async () => {
  await act(async () => loadLines());
  await flush();
};

describe('the Online tab asks for Pay', () => {
  it('for the asked table, once its lines are loaded', async () => {
    await show();
    await want(B);
    expect(paying()).toBeNull();
    expect(request).toBe(B);
    await load();
    expect(paying()).toBe(B);
    expect(request).toBeNull();
  });
  it('not over another table\'s Pay screen', async () => {
    await show();
    await load();
    await want(A);
    await want(B);
    expect(paying()).toBe(A);
    expect(request).toBeNull();
  });
  it('not after the cashier opened a table while it loaded', async () => {
    await show();
    await want(B);
    await act(async () => tile(5).click());
    expect(request).toBeNull();
    await load();
    expect(paying()).toBeNull();
  });
  it('not after the cashier touched anything, even if it is closed again', async () => {
    await show();
    await want(B);
    await act(async () => tile(5).click());
    await act(async () => tile(5).click());
    await load();
    expect(paying()).toBeNull();
  });
  // The phone-request and approval boxes keep their open state to themselves, so a tap anywhere counts.
  it('not after a tap that opens nothing Orders can see', async () => {
    await show();
    await want(B);
    await act(async () => (host.firstElementChild as HTMLElement).click());
    expect(request).toBeNull();
    await load();
    expect(paying()).toBeNull();
  });
  it('not for a table already paid', async () => {
    events = [{ seq: 1, kind: 'sale.completed', personId: PERSON, occurredAtDevice: T, payload: { sessionId: B } }];
    await show();
    await load();
    await want(B);
    expect(paying()).toBeNull();
    expect(request).toBeNull();
    expect(tile(6)).toBeDefined();
  });
  // The drop rule leaves no tap that swaps the table under an open Pay screen, so the key itself is read.
  it('keys the Payment panel by the table, so nothing typed carries to another', async () => {
    await show();
    await load();
    await want(B);
    const el = host.querySelector('[data-pay]')!;
    let fiber = (el as unknown as Record<string, { key: string | null; return: unknown }>)[Object.keys(el).find((k) => k.startsWith('__reactFiber'))!] as { key: string | null; return: unknown } | null;
    while (fiber && fiber.key === null) fiber = fiber.return as typeof fiber;
    expect(fiber?.key).toBe(B);
  });
});
