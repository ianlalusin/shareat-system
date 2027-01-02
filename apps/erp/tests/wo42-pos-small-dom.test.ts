// @vitest-environment happy-dom
/**
 * WO-42 (T-814) — small POS fixes from walk-1:
 *   1. Reservations list updates immediately after booking, seating, or cancelling without reload or timer.
 *   2. Take-out card says "Ordered ..." (never "Seated") and shows customerName when present.
 *   3. Dine-in card keeps package name readable and lets "Heads: not checked" wrap onto its own line.
 *   4. ReceiptTable keeps receipt no, time, and table on one line (whitespace-nowrap).
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('@/app/pos/_shell/RemoteApproval', () => ({ RemoteApprovalField: () => null, useRemoteApproval: () => ({ reset: () => undefined, ask: async () => undefined, state: 'idle' }) }));

import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { Reservations } from '@/app/pos/_reservations/Reservations';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';
import { IDS, MENU, PERSON, SNAPSHOT, id } from './helpers/t527-menu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (text: string) => [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === text);

describe('WO-42 Item 1 - Reservations list updates at once without reload', () => {
  it('shows a newly booked reservation and cancelled state even when pendingEvents already drained', async () => {
    const enqueue = vi.fn(async (e: object) => ({ ...e, seq: 1 }));
    const ctx: PosContextValue = {
      storeId: 's1',
      paired: true,
      personId: PERSON,
      offlineActorPersonId: null,
      personName: 'Cashier',
      online: true,
      openStands: [],
      stateVersion: 1,
      pendingEvents: [], // simulates outbox already drained before next snapshot refresh
      ordersSnapshot: { stands: SNAPSHOT.stands, menu: MENU, reservations: [], payment: { tenders: [] } },
      bodiesRef: { current: {} },
      requestDrain: () => undefined,
      setResultsHandler: () => undefined,
      enqueue,
    } as unknown as PosContextValue;

    await act(async () =>
      root.render(createElement(PosContext.Provider, { value: ctx }, createElement(Reservations))),
    );
    expect(host.textContent).toContain('No reservations today or coming up.');

    await act(async () => button('New reservation')!.click());
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Customer name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(nameInput, 'Alex Immediate');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button('Book table')!.click());
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Alex Immediate');
    expect(host.textContent).toContain('Booked');

    await act(async () => button('Cancel')!.click());
    expect(host.textContent).toContain('Cancelled');
  });
});

describe('WO-42 review - one event counts once', () => {
  it('a deposit still waiting to sync shows its amount once [kills: the event read from the outbox AND from the overlay]', async () => {
    const R = id(830);
    const reservation = { id: R, customerName: 'Alex Deposit', phone: null, partySize: 2, reservedFor: new Date(Date.now() + 3_600_000).toISOString(), standId: null, note: null, status: 'booked', sessionId: null, held: '0.00' };
    const tender = { id: id(831), name: 'Cash', kind: 'cash' };
    const ordersSnapshot = { stands: SNAPSHOT.stands, menu: MENU, reservations: [reservation], payment: { tenders: [tender] } }; // one object: the snapshot does not change
    let pendingEvents: object[] = [];
    const enqueue = vi.fn(async (e: object) => { const stored = { ...e, seq: 7 }; pendingEvents = [stored]; return stored; });
    const ctx = () => ({ storeId: 's1', paired: true, personId: PERSON, offlineActorPersonId: null, personName: 'Cashier', online: true, openStands: [], stateVersion: 1, pendingEvents, ordersSnapshot, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined, enqueue }) as unknown as PosContextValue;
    const draw = () => act(async () => root.render(createElement(PosContext.Provider, { value: ctx() }, createElement(Reservations))));
    await draw();
    await act(async () => button('Take deposit')!.click());
    const amount = document.querySelector<HTMLInputElement>('input[aria-label="Deposit amount"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '500');
      amount.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll('button')].filter((b) => (b.textContent ?? '').trim() === 'Take deposit').at(-1)!.click());
    expect(enqueue).toHaveBeenCalledTimes(1);
    await draw();
    expect(host.textContent).toMatch(/Deposit held\D*500\.00/);
      });
});

describe('WO-42 Items 2 & 3 - OrdersView card wording and wrapping', () => {
  const noop = () => undefined;
  const T0 = '2026-11-07T09:00:00.000Z';

  it('Item 2: take-out card says "Ordered" (never "Seated") and shows customerName', async () => {
    const A = id(820);
    await act(async () =>
      root.render(
        createElement(OrdersView, {
          readOnly: false,
          tiles: [{ sessionId: A, standId: null, standNumber: null, mode: 'take_out', headsCashier: 0, headsServer: null, openedAtDevice: T0, packageName: null, needsHeads: false, headsMismatch: false, pending: false, customerName: 'Test Diner' }],
          sessions: { [A]: { headsCashier: 0, headsServer: null, loaded: true, lines: [] } },
          selectedSessionId: null,
          nowMs: Date.parse(T0) + 5 * 60_000,
          onSeat: noop,
          onTakeOut: noop,
          onSelect: noop,
          onAddItems: noop,
          onCancelLine: noop,
        }),
      ),
    );
    expect(host.textContent).toContain('Ordered 5m');
    expect(host.textContent).not.toContain('Seated 5m');
    expect(host.textContent).toContain('Test Diner');
  });

  it('Item 3: dine-in card lets "Heads: not checked" wrap cleanly onto its own line without truncating package name', async () => {
    const B = id(821);
    await act(async () =>
      root.render(
        createElement(OrdersView, {
          readOnly: false,
          tiles: [{ sessionId: B, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer: null, openedAtDevice: T0, packageName: 'Unli Grill', needsHeads: true, headsMismatch: false, pending: false }],
          sessions: { [B]: { headsCashier: 2, headsServer: null, loaded: true, lines: [] } },
          selectedSessionId: null,
          nowMs: Date.parse(T0) + 5 * 60_000,
          onSeat: noop,
          onTakeOut: noop,
          onSelect: noop,
          onAddItems: noop,
          onCancelLine: noop,
        }),
      ),
    );
    const note = host.querySelector('[role="note"]')!;
    expect(note.textContent).toContain('Heads: not checked');
    expect(note.parentElement!.className).toContain('flex-wrap');
    expect(note.parentElement!.className).not.toContain('whitespace-nowrap');
    expect(host.textContent).toContain('Unli Grill');
    expect(host.textContent).toContain('Seated 5m');
  });
});

describe('WO-42 Item 4 - ReceiptTable keeps receipt no, time, and table on one line', () => {
  it('uses whitespace-nowrap on receipt no, time, and table cells', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'app', 'pos', 'receipts', 'ReceiptTable.tsx'), 'utf8');
    expect(src).toMatch(/className="whitespace-nowrap"[^>]*>\s*\{formatBusinessDateTime/);
    expect(src).toMatch(/className="whitespace-nowrap"[^>]*>\{r\.table\}/);
    expect(src).toContain('whitespace-nowrap');
  });
});
