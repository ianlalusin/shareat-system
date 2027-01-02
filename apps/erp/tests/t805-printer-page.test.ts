// @vitest-environment happy-dom
/**
 * T-805 slice 1 - the POS Printer page's "Print by itself" part: the same two columns as Settings > Tablets, for this tablet's own cash register.
 * The register comes from the tablet's pairing, never from the page; `setTerminalPrinter` owns the authorization and the audit row.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  pairing: null as null | { orgId: string; storeId: string; pairingId: string },
  till: undefined as undefined | { id: string; autoPrintReceipt: boolean; autoPrintTableCode: boolean },
  held: new Set<string>(),
  saved: [] as Record<string, unknown>[],
  refuse: false,
}));

vi.mock('@/lib/session', () => ({ requireActor: async () => ({ orgId: 'org', personId: 'me' }) }));
vi.mock('@/lib/pos-api', () => ({ tabletPairing: async () => h.pairing }));
vi.mock('@/lib/constraint-messages', () => ({ actionErrorMessage: () => 'You cannot change this.' }));
vi.mock('@/app/expenses/lib', () => ({ withOrgPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('@shareat/auth', () => ({ heldCapabilities: async () => h.held }));
vi.mock('@shareat/db', () => ({ posV2Repo: { getTerminalForPairing: async (_tx: unknown, _org: string, storeId: string, pairingId: string) => (storeId === 'store-1' && pairingId === 'pair-1' ? h.till : undefined) } }));
vi.mock('@shareat/domain', () => ({
  setTerminalPrinter: async (_tx: unknown, _actor: unknown, input: Record<string, unknown>) => {
    if (h.refuse) throw new Error('not allowed');
    h.saved.push(input);
    h.till = { ...h.till!, ...(input as Partial<NonNullable<typeof h.till>>) };
    return { terminalId: input.terminalId, wrote: true };
  },
}));

import { setPrintByItselfAction } from '@/app/pos/printer/actions';
import { loadOwnPrinting } from '@/app/pos/printer/lib';
import { PrintByItself } from '@/app/pos/_printer/PrintByItself';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const actor = { orgId: 'org', personId: 'me' };
beforeEach(() => {
  h.pairing = { orgId: 'org', storeId: 'store-1', pairingId: 'pair-1' };
  h.till = { id: 'till-1', autoPrintReceipt: false, autoPrintTableCode: true };
  h.held = new Set(['record_sale', 'pair_pos_tablet']);
  h.saved = [];
  h.refuse = false;
});

describe('loadOwnPrinting', () => {
  it('reads this tablet\'s register and whether the person may change it', async () => {
    expect(await loadOwnPrinting(actor)).toEqual({ autoPrintReceipt: false, autoPrintTableCode: true, canChange: true });
    h.held = new Set(['record_sale']);
    expect((await loadOwnPrinting(actor))!.canChange).toBe(false);
  });
  it('is nothing for a browser that is no paired till, another organisation, or a tablet with no register', async () => {
    h.pairing = null;
    expect(await loadOwnPrinting(actor)).toBeNull();
    h.pairing = { orgId: 'other', storeId: 'store-1', pairingId: 'pair-1' };
    expect(await loadOwnPrinting(actor)).toBeNull();
    h.pairing = { orgId: 'org', storeId: 'store-1', pairingId: 'pair-1' };
    h.till = undefined;
    expect(await loadOwnPrinting(actor)).toBeNull();
  });
});

describe('setPrintByItselfAction', () => {
  it('saves only the switch named, on the register of the pairing, whatever else the caller sends [kills: trusting a till id or copies from the page]', async () => {
    const r = await setPrintByItselfAction({ autoPrintTableCode: false, terminalId: 'forged', receiptCopies: 3, storeId: 'x' } as never);
    expect(h.saved).toEqual([{ storeId: 'store-1', terminalId: 'till-1', autoPrintTableCode: false }]);
    expect(r).toEqual({ ok: true, own: { autoPrintReceipt: false, autoPrintTableCode: false, canChange: true } });
  });
  it('a refusal comes back as a result; no paired till is refused', async () => {
    h.refuse = true;
    expect(await setPrintByItselfAction({ autoPrintReceipt: true })).toEqual({ ok: false, error: 'You cannot change this.' });
    h.pairing = null;
    expect(await setPrintByItselfAction({ autoPrintReceipt: true })).toMatchObject({ ok: false });
    expect(h.saved).toEqual([]);
  });
});

describe('the part on the Printer page', () => {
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
  const render = (own: Parameters<typeof PrintByItself>[0]['own'], ctx: Record<string, unknown> = {}) =>
    act(async () => root.render(createElement(PosContext.Provider, { value: { paired: true, online: true, ordersSnapshot: null, ...ctx } as unknown as PosContextValue }, createElement(PrintByItself, { own }))));
  const switches = () => [...host.querySelectorAll('[role="switch"]')] as HTMLButtonElement[];
  const OWN = { autoPrintReceipt: false, autoPrintTableCode: true, canChange: true };

  it('a manager gets two switches showing the saved values; flipping one saves that one only', async () => {
    await render(OWN);
    expect(host.textContent).toContain('Print by itself');
    expect(host.textContent).toContain('Receipt at payment');
    expect(host.textContent).toContain('Table QR when a table starts');
    expect(switches().map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'true']);
    await act(async () => switches()[1]!.click());
    expect(h.saved).toEqual([{ storeId: 'store-1', terminalId: 'till-1', autoPrintTableCode: false }]);
    expect(switches().map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'false']);
  });

  it('a cashier reads On or Off in words, with no switch', async () => {
    await render({ ...OWN, canChange: false });
    expect(switches()).toHaveLength(0);
    expect([...host.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['Off', 'On']);
    expect(host.textContent).toContain('A manager can change this.');
  });

  it('offline shows the snapshot\'s values, not changeable', async () => {
    await render(OWN, { online: false, ordersSnapshot: { payment: { store: { autoPrintReceipt: true, autoPrintTableCode: false } } } });
    expect(switches()).toHaveLength(0);
    expect([...host.querySelectorAll('dd')].map((d) => d.textContent)).toEqual(['On', 'Off']);
    expect(host.textContent).toContain('Connect to change this.');
  });

  it('is not shown where the browser is no paired till', async () => {
    await render(null, { paired: false });
    expect(host.textContent).toBe('');
  });

  it('a save that fails says why and keeps the old value', async () => {
    h.refuse = true;
    await render(OWN);
    await act(async () => switches()[0]!.click());
    expect(host.textContent).toContain('You cannot change this.');
    expect(switches()[0]!.getAttribute('aria-checked')).toBe('false');
  });
});
