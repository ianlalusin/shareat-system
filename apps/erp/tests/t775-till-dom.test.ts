// @vitest-environment happy-dom
/** T-775 - the REAL Orders container: the customer reaches the paper at payment, the counts reach the offline ticket, and Details is a cashier's button. */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDS, MENU, SNAPSHOT, id, PERSON } from './helpers/t527-menu';
import { MENU as KITCHEN_MENU } from './helpers/t529-fixtures';

const h = vi.hoisted(() => ({ printed: [] as string[][], enqueued: [] as { kind: string }[] }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
vi.mock('@/lib/pos-device', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  reserveTerminalSeq: async () => 1,
  getMeta: async () => undefined,
  setMeta: async () => undefined,
  enqueue: async (e: { kind: string }) => {
    h.enqueued.push(e);
    return { seq: h.enqueued.length, ...e };
  },
}));
vi.mock('@/lib/pos-print/adapter', () => ({
  printLines: async (lines: string[]) => {
    h.printed.push(lines);
    return 'printed';
  },
  printerMode: () => 'browser',
  lastPrintFailure: () => null,
  printFailedNotice: (base: string) => base,
}));

import { Orders } from '@/app/pos/_orders/Orders';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = id(600);
const STAND = {
  sessionId: A, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer: 2, openedAtDevice: '2026-11-07T09:00:00.000Z',
  seatingCounts: [{ label: 'Rice', qty: 4 }], seatingNote: 'No onions', customerName: 'Acme Trading', customerTin: '123-456', customerAddress: '12 Mabini',
};
const PAYMENT = {
  store: { storeId: id(1), name: 'S', terminalNo: 1, vatRegistered: false, autoPrintReceipt: true, identity: { businessName: 'Test Co', addressLines: ['1 Test St'], tin: '123-456-789-00002' } },
  tenders: [{ id: id(901), name: 'Cash', kind: 'cash' }],
  discountPresets: [],
  rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 },
  staff: [],
};
const PAID_LINE = { id: id(700), kind: 'item', name: 'Plain rice', qty: 2, unitPrice: '40.00', kitchenStatus: 'sent', bundleHeads: null, menuItemId: IDS.plain, discounts: [] };

let host: HTMLDivElement;
let root: Root;
let lines: unknown[] = [];
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  h.printed = [];
  h.enqueued = [];
  lines = [];
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ session: { id: A, mode: 'dine_in', standId: IDS.stand5, status: 'open', headsCashier: 2, headsServer: 2 }, lines }) }));
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = () => undefined;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (over: Record<string, unknown> = {}) => {
  const value = {
    storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, online: true, openStands: [STAND], stateVersion: 1, pendingEvents: [], held: new Set(['record_sale']),
    ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, payment: PAYMENT }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
    ...over,
  } as unknown as PosContextValue;
  await act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Orders))));
  await act(async () => new Promise<void>((r) => setTimeout(r, 0)));
  await click(host.querySelector('button[aria-pressed]'));
};
const button = (text: RegExp | string) =>
  [...host.querySelectorAll('button')].find((b) => (typeof text === 'string' ? (b.textContent ?? '').trim() === text : text.test(b.textContent ?? '')));
async function click(el: Element | undefined | null) {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
}

describe('the till passes the seating on', () => {
  it('prints the name, TIN and address on the paper at payment', async () => {
    lines = [PAID_LINE];
    await show();
    await click(button('Pay'));
    await click([...host.querySelectorAll('[aria-label="Pay with"] button')].find((b) => /^Cash/.test(b.textContent ?? '')));
    await click(button(/^Finish/));
    const paper = h.printed[0]!.join('\n');
    expect(paper).toContain('Acme Trading');
    expect(paper).toContain('123-456');
    expect(paper).toContain('12 Mabini');
  });

  it('prints the counts and note on the ticket of the first order sent offline', async () => {
    await show({ online: false, ordersSnapshot: { stands: SNAPSHOT.stands, menu: KITCHEN_MENU } });
    await click(button('Add items'));
    await click(button(/Pork belly/));
    await click(button('Send to kitchen'));
    await act(async () => new Promise<void>((r) => setTimeout(r, 20)));
    const paper = h.printed.flat().join('\n');
    expect(paper).toContain('Rice: 4');
    expect(paper).toContain('No onions');
  });
});

describe('Details is for a cashier', () => {
  it('shows with record_sale', async () => {
    await show();
    expect(button('Details')).toBeTruthy();
  });
  it('is hidden without it', async () => {
    await show({ held: new Set(['request_pos_refill']), storeId: null });
    expect(button('Add items')).toBeTruthy();
    expect(button('Details')).toBeUndefined();
  });
});
