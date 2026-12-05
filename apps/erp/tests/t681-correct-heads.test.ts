// @vitest-environment happy-dom
/**
 * T-681 H1 - the cashier's "Correct guest count" on a COUNTED table (v1: the cashier approves a guest-count change; here it is direct until the request flow, S3).
 * Button: only on a counted dine-in table that is not paid; off with a sentence when offline; absent without the prop (read-only). Dialog: needs a different number and a reason of 8+ characters.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CorrectHeadsDialog } from '@/app/pos/_orders/OrderDialogs';
import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { HEADS_CORRECT_OFFLINE, HEADS_CORRECT_REASON_MIN } from '@/app/pos/_orders/payloads';
import { projectOrders } from '@/app/pos/_orders/project';
import { IDS, SNAPSHOT, id } from './helpers/t527-menu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S = id(100);
const NOW = new Date('2026-11-21T09:00:00.000Z');
const stand = (headsServer: number | null) => ({ openStands: [{ sessionId: S, standId: IDS.stand5, standNumber: 5, mode: 'dine_in', headsCashier: 2, headsServer, openedAtDevice: '2026-11-21T08:00:00.000Z' }], sessions: {} });
const body = (headsServer: number | null) => ({ [S]: { session: { id: S, mode: 'dine_in', standId: IDS.stand5, status: 'open', headsCashier: 2, headsServer }, lines: [{ id: id(200), kind: 'package', name: 'Unli Grill', qty: 2, unitPrice: '499.00', kitchenStatus: 'queued', servedQty: 0, cancelledQty: 0, note: null, optionNames: [], addedAtDevice: '2026-11-21T08:00:00.000Z', menuItemId: null, bundleHeads: null, discounts: [] }] } });
function view(o: { headsServer: number | null; correct?: { note: string | null }; readOnly?: boolean }) {
  const p = projectOrders({ ...stand(o.headsServer), sessions: body(o.headsServer) } as never, [], SNAPSHOT as never);
  return renderToStaticMarkup(
    createElement(OrdersView, {
      readOnly: o.readOnly ?? false, tiles: p.tiles, sessions: p.sessions, selectedSessionId: S, nowMs: NOW.getTime(),
      onSeat: () => undefined, onTakeOut: () => undefined, onSelect: () => undefined, onHeads: () => undefined, onAddItems: () => undefined, onCancelLine: () => undefined, onPay: () => undefined,
      ...(o.correct ? { correctHeads: { onCorrect: () => undefined, note: o.correct.note } } : {}),
    }),
  );
}
const off = (html: string) => /<button[^>]*disabled=""[^>]*>\s*Correct guest count/.test(html);

describe('T-681 H1 the button', () => {
  it('shows on a counted table; not on one nobody has counted (that is the manager unlock); not read-only; not without the prop', () => {
    expect(view({ headsServer: 4, correct: { note: null } })).toContain('Correct guest count');
    expect(view({ headsServer: null, correct: { note: null } })).not.toContain('Correct guest count');
    expect(view({ headsServer: 4, correct: { note: null }, readOnly: true })).not.toContain('Correct guest count');
    expect(view({ headsServer: 4 })).not.toContain('Correct guest count');
  });
  it('online it is on; offline it is drawn off and says why', () => {
    expect(off(view({ headsServer: 4, correct: { note: null } }))).toBe(false);
    const html = view({ headsServer: 4, correct: { note: HEADS_CORRECT_OFFLINE } });
    expect(off(html)).toBe(true);
    expect(html).toContain(HEADS_CORRECT_OFFLINE);
  });
});

describe('T-681 H1 the dialog', () => {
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
  const q = (s: string) => document.querySelector(s) as HTMLElement;
  const confirmBtn = () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Correct guest count') as HTMLButtonElement;
  const typeReason = async (v: string) => {
    const input = document.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('Correct stays off until the number differs AND the reason has 8 characters; it sends the number and reason; a refusal stays on screen', async () => {
    const onConfirm = vi.fn().mockResolvedValueOnce('The package was already served. Void the stand or keep the heads.').mockResolvedValueOnce(null);
    const onClose = vi.fn();
    await act(async () => root.render(createElement(CorrectHeadsDialog, { label: 'Stand 5', current: 6, onClose, onConfirm })));
    expect(confirmBtn().disabled).toBe(true);
    await typeReason('x'.repeat(HEADS_CORRECT_REASON_MIN));
    expect(confirmBtn().disabled).toBe(true); // same number as now
    await act(async () => q('[aria-label="Fewer guests"]').click());
    await act(async () => q('[aria-label="Fewer guests"]').click());
    expect(confirmBtn().disabled).toBe(false);
    await typeReason('x'.repeat(HEADS_CORRECT_REASON_MIN - 1));
    expect(confirmBtn().disabled).toBe(true); // [mutant: reason minimum dropped]
    await typeReason('Server miscounted');
    await act(async () => confirmBtn().click());
    expect(onConfirm).toHaveBeenCalledWith(4, 'Server miscounted');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('already served');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => confirmBtn().click());
    expect(onClose).toHaveBeenCalled();
  });
});
