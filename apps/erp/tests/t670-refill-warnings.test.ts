// @vitest-environment happy-dom
/**
 * T-670 S3 - the Refills tab WARNS about pacing and still lets the person send. Ian, 1 Dec 2026: "Warn staff, let them send."
 * Fixed clock (only Date is faked). The warning is on the meat's button and once more before Send; the first tap on Send shows "Send anyway", the second sends.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { id, IT, MENU, STORE, VAR } from './helpers/t529-fixtures';

const ACT = vi.hoisted(() => ({ requestRefill: vi.fn(), confirmHeads: vi.fn() }));
vi.mock('../src/app/pos/kitchen/actions', () => ({ serveLineAction: vi.fn(), serveAllAction: vi.fn(), cancelLineAction: vi.fn() }));
vi.mock('../src/app/pos/refills/actions', () => ({ requestRefillAction: (...a: unknown[]) => ACT.requestRefill(...a), confirmHeadsAction: (...a: unknown[]) => ACT.confirmHeads(...a) }));

import { Refills } from '../src/app/pos/_refills/Refills';
import { PosContext, type PosContextValue } from '../src/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const TIMINGS = { cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20 };
const IT_PORK = IT.rePork;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const f of Object.values(ACT)) f.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const table = (pacing: unknown) => ({ sessionId: id(7201), standNumber: 7, mode: 'dine_in', packageVariantId: VAR.unli, headsCashier: 2, headsServer: 2, pacing, timings: TIMINGS });
const ctx = (pacing: unknown): PosContextValue => ({
  storeId: STORE, paired: false, personId: id(1), offlineActorPersonId: null, online: true, openStands: null, kitchenQueue: [], refillQueue: [], refillTables: [table(pacing)],
  held: new Set<string>(['request_pos_refill']), stateVersion: 1, pendingEvents: [], ordersSnapshot: { stands: [], menu: MENU }, bodiesRef: { current: {} }, requestDrain: () => undefined, setResultsHandler: () => undefined,
});
const show = (value: PosContextValue) => act(async () => root.render(createElement(PosContext.Provider, { value }, createElement(Refills))));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));
const click = (el: Element | null) => act(async () => (el as HTMLElement).click());
const byLabel = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement | null;
const meat = (name: string) => [...host.querySelectorAll('ul[aria-label^="Meats for"] li > button')].find((b) => (b.textContent ?? '').startsWith(name)) as HTMLButtonElement;
const send = () => [...host.querySelectorAll('button')].find((b) => /^Send (refill|anyway)/.test(b.textContent ?? '')) as HTMLButtonElement;
const pacing = (o: { pkgAdded?: string; pkgServed?: string | null; served?: string | null; kitchen?: string | null }) => ({
  packageAddedAt: o.pkgAdded ?? ago(30 * MIN),
  packageServedAt: o.pkgServed === undefined ? ago(25 * MIN) : o.pkgServed,
  meats: { [IT_PORK]: { lastServedAt: o.served ?? null, inKitchenSince: o.kitchen ?? null } },
});

describe('T-670 S3 - pacing warnings on the Refills tab (never a block)', () => {
  it('a meat served 40 s ago shows "Pork belly was served 40 s ago" on its button; a meat with no facts shows nothing', async () => {
    await show(ctx(pacing({ served: ago(40_000) })));
    await click(byLabel('Refill, Stand 7'));
    expect(meat('Pork belly').textContent).toContain('Pork belly was served 40 s ago');
    expect(meat('Beef brisket').textContent).not.toContain('served');
  });

  it('a meat still in the kitchen shows its minutes', async () => {
    await show(ctx(pacing({ kitchen: ago(6 * MIN + 5000) })));
    await click(byLabel('Refill, Stand 7'));
    expect(meat('Pork belly').textContent).toContain('Pork belly is still in the kitchen (6 min)');
  });

  it('once more before Send: the first tap shows the warning list and "Send anyway" and sends NOTHING; the second tap sends', async () => {
    ACT.requestRefill.mockResolvedValue({ ok: true, wrote: true });
    await show(ctx(pacing({ served: ago(40_000) })));
    await click(byLabel('Refill, Stand 7'));
    await click(meat('Pork belly'));
    expect(host.querySelector('ul[aria-label="Pacing warnings"]')!.textContent).toContain('Pork belly was served 40 s ago');
    expect(send().textContent).toContain('Send refill');
    await click(send());
    expect(ACT.requestRefill).not.toHaveBeenCalled();
    expect(send().textContent).toContain('Send anyway');
    await click(send());
    await flush();
    expect(ACT.requestRefill).toHaveBeenCalledTimes(1);
  });

  it('the first serving not out yet is a table warning, shown once a meat is picked', async () => {
    await show(ctx(pacing({ pkgAdded: ago(12 * MIN + 5000), pkgServed: null })));
    await click(byLabel('Refill, Stand 7'));
    expect(host.querySelector('ul[aria-label="Pacing warnings"]')).toBeNull(); // nothing picked yet
    await click(meat('Pork belly'));
    expect(host.querySelector('ul[aria-label="Pacing warnings"]')!.textContent).toContain('First serving not out yet (12 min)');
  });

  it('no warning, no extra tap: a quiet table sends on the first tap', async () => {
    ACT.requestRefill.mockResolvedValue({ ok: true, wrote: true });
    await show(ctx(pacing({})));
    await click(byLabel('Refill, Stand 7'));
    await click(meat('Pork belly'));
    expect(host.querySelector('ul[aria-label="Pacing warnings"]')).toBeNull();
    await click(send());
    await flush();
    expect(ACT.requestRefill).toHaveBeenCalledTimes(1);
  });

  it('changing the cart after a warning starts the warning again (the person sees it for what they are about to send)', async () => {
    await show(ctx(pacing({ served: ago(40_000) })));
    await click(byLabel('Refill, Stand 7'));
    await click(meat('Pork belly'));
    await click(send());
    expect(send().textContent).toContain('Send anyway');
    await click(meat('Beef brisket'));
    expect(send().textContent).toContain('Send refill');
  });
});

describe('T-670 S2 - the refills already served at the table are counted on the Refills tab', () => {
  it('shows "Served so far: Pork belly 3, Rice 2" for the picked table, and nothing for a table with none', async () => {
    const withServed = ctx(pacing({}));
    (withServed.refillTables as unknown as { served: unknown }[])[0]!.served = { total: 5, meats: [{ menuItemId: IT_PORK, name: 'Pork belly', servedQty: 3 }, { menuItemId: 'rice', name: 'Rice', servedQty: 2 }] };
    await show(withServed);
    await click(byLabel('Refill, Stand 7'));
    expect(host.textContent).toContain('Served so far: Pork belly 3, Rice 2');
  });
  it('a table with nothing served shows no such line', async () => {
    await show(ctx(pacing({})));
    await click(byLabel('Refill, Stand 7'));
    expect(host.textContent).not.toContain('Served so far');
  });
});
