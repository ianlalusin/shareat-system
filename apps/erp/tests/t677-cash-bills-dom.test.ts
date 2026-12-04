// @vitest-environment happy-dom
/**
 * T-677 - cash bill buttons on the POS Pay screen. Ian, 4 Dec 2026: "add whole bill on billing screen 50,100,1000,500,200. when the input box is clicked then
 * show the number keys, whole bill shall add up clicking 100 and 50 makes 150. then a clear reset button, activate whole bill when cash is selected only".
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentPanel, type PaymentPanelProps } from '@/app/pos/_payment/PaymentPanel';
import type { BillLineRow, ProjectedBill } from '@/app/pos/_payment/bill';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TENDERS = [
  { id: id(901), name: 'Cash', kind: 'cash' },
  { id: id(902), name: 'GCash', kind: 'wallet' },
  { id: id(903), name: 'Bank', kind: 'wallet' },
  { id: id(904), name: 'QRPH', kind: 'wallet' },
];
const lines: BillLineRow[] = [{ lineId: id(11), name: 'Unli Samgyup', kind: 'package', qty: 4, bundleHeads: null, unitPrice: '449.00', pending: false, discounts: [] }];
const bill: ProjectedBill = { lines, problem: null, notices: [], needsExtraFor: [] };

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = vi.fn();
  await act(async () => {
    root.render(
      createElement(PaymentPanel, {
        sessionId: id(31), label: 'Stand 7', heads: 4, isTakeOut: false, bill, presets: [], tenders: TENDERS,
        rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, vatRegistered: true, terminalNo: 1, storeName: 'Shareat Lipa', cashierName: 'Joy', personId: id(40),
        online: true, layout: { width: 58, font: 'normal' }, copies: 1, autoPrint: true,
        deps: { reserveTerminalSeq: vi.fn(async () => 1), newId: () => id(99), enqueue: vi.fn(), requestDrain: vi.fn(), print: vi.fn() },
        sendEvent: vi.fn(async () => null), newId: () => id(98), onBack: () => undefined, onPaid: vi.fn(),
      } as unknown as PaymentPanelProps),
    );
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const click = async (el: Element | null | undefined) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const tender = (name: string) => [...host.querySelectorAll('[aria-label="Pay with"] button')].find((b) => (b.textContent ?? '').startsWith(name));
const bill$ = (n: number) => host.querySelector(`[data-bill="${n}"]`);
const clear$ = () => host.querySelector('[data-bill-clear]');
const rows = () => [...host.querySelectorAll('ul[aria-label="Payments"] > li')];
const amountOf = (li: Element) => li.querySelector('[data-amount]')!.textContent!;
const pad = () => host.querySelector('[data-region="amount-pad"]') as HTMLElement;
const amountBox = (i: number) => rows()[i]!.querySelector('[data-focus="amount"]') as HTMLElement;

describe('T-677 cash bill buttons', () => {
  it('Cash selected: the five bills show in ascending order', async () => {
    await click(tender('Cash'));
    const g = host.querySelector('[aria-label="Cash bills"]')!;
    expect([...g.querySelectorAll('[data-bill]')].map((b) => b.textContent)).toEqual(['₱50', '₱100', '₱200', '₱500', '₱1,000']);
  });

  it('100 then 50 makes 150; 1000 + 500 makes 1,500; the first tap replaces the filled-in balance', async () => {
    await click(tender('Cash'));
    expect(amountOf(rows()[0]!)).toContain('1,796'); // the balance was filled in
    await click(bill$(100));
    expect(amountOf(rows()[0]!)).toBe('₱100');
    await click(bill$(50));
    expect(amountOf(rows()[0]!)).toBe('₱150');
    await click(clear$());
    await click(bill$(1000));
    await click(bill$(500));
    expect(amountOf(rows()[0]!)).toBe('₱1,500');
  });

  it('Clear resets the cash amount to 0', async () => {
    await click(tender('Cash'));
    await click(bill$(200));
    await click(clear$());
    expect(amountOf(rows()[0]!)).toBe('₱0');
  });

  it('change to give updates live', async () => {
    await click(tender('Cash'));
    await click(bill$(1000));
    await click(bill$(1000));
    expect(host.querySelector('[data-region="pay-footer"] [role="status"]')!.textContent).toMatch(/Change to give.*204/);
  });

  it.each(['GCash', 'Bank', 'QRPH'])('%s selected: no bill buttons', async (name) => {
    await click(tender(name));
    expect(host.querySelector('[aria-label="Cash bills"]')).toBeNull();
    expect(host.querySelectorAll('[data-bill]').length).toBe(0);
    expect(clear$()).toBeNull();
  });

  it('keypad is hidden until the amount box is tapped, and hides when a bill is used', async () => {
    await click(tender('Cash'));
    expect(pad().hidden).toBe(true);
    await click(amountBox(0));
    expect(pad().hidden).toBe(false);
    await click(bill$(100));
    expect(pad().hidden).toBe(true);
  });

  it('keypad hides on a pointerdown outside the amount box and the pad; stays for presses inside; listener removed on unmount', async () => {
    await click(tender('Cash'));
    await click(amountBox(0));
    await act(async () => pad().querySelector('button')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(pad().hidden).toBe(false);
    await act(async () => amountBox(0).dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(pad().hidden).toBe(false);
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(pad().hidden).toBe(true);
    const rm = vi.spyOn(document, 'removeEventListener');
    await click(amountBox(0));
    await act(async () => root.unmount());
    expect(rm.mock.calls.some((c) => c[0] === 'pointerdown')).toBe(true);
    root = createRoot(host); // afterEach unmounts a live root
  });

  it('keypad still types when open', async () => {
    await click(tender('Cash'));
    await click(amountBox(0));
    await click([...pad().querySelectorAll('button')].find((b) => b.textContent === '7'));
    expect(amountOf(rows()[0]!)).toBe('₱7');
  });

  it('tapping the amount box does NOT make the auto-filled balance count as typed: Cash, tap box, 1,000 = 1,000 (not 2,796)', async () => {
    await click(tender('Cash'));
    expect(amountOf(rows()[0]!)).toContain('1,796');
    await click(amountBox(0));
    await click(bill$(1000));
    expect(amountOf(rows()[0]!)).toContain('1,000');
    expect(amountOf(rows()[0]!)).not.toContain('2,796');
  });

  it('auto-filled is per row: tapping row A box, then a bill on untouched auto-filled row B replaces B balance', async () => {
    await click(tender('Cash'));
    await click(bill$(500)); // row A = 500, typed
    await click([...host.querySelectorAll('button')].find((b) => /Split/.test(b.textContent ?? '')));
    await click(tender('Cash')); // row B auto-filled with the 1,296 balance
    expect(amountOf(rows()[1]!)).toContain('1,296');
    await click(amountBox(0)); // opens the pad on A; B untouched
    await click(amountBox(1));
    await click(bill$(100));
    expect(amountOf(rows()[1]!)).toContain('100');
    expect(amountOf(rows()[1]!)).not.toContain('1,396');
    expect(amountOf(rows()[0]!)).toContain('500');
  });

  it('a keypad digit after a bill appends instead of being ignored: bill 100, key 5 gives 1005 (shown 1,005)', async () => {
    await click(tender('Cash'));
    await click(amountBox(0));
    await click(bill$(100)); // pad closes, amount "100"
    const open = [...host.querySelectorAll('[data-region="amount-pad"] button')].find((b) => b.textContent === '5') as HTMLElement;
    await act(async () => open.click()); // hidden pad buttons are still clickable in the DOM
    expect(amountOf(rows()[0]!)).toBe('₱1,005');
  });

  it('one Clear only: with Cash active the keypad has no Clear of its own (Del stays); a wallet row keeps the pad Clear', async () => {
    await click(tender('Cash'));
    const names = () => [...pad().querySelectorAll('button')].map((b) => b.textContent);
    expect(names()).not.toContain('Clear');
    expect(names()).toContain('Del');
    expect(host.querySelectorAll('button[aria-label="Clear cash amount"]').length).toBe(1);
    await click(tender('GCash'));
    expect(names()).toContain('Clear');
  });

  it('split: the bill buttons add to the CURRENT cash line only', async () => {
    await click(tender('Cash'));
    await click(bill$(500));
    await click([...host.querySelectorAll('button')].find((b) => /Split/.test(b.textContent ?? '')));
    await click(tender('Cash'));
    await click(bill$(100));
    await click(bill$(50));
    expect(rows().map(amountOf)).toEqual(['₱500.00', '₱150']);
    await click(amountBox(0));
    await click(bill$(200));
    expect(rows().map(amountOf)).toEqual(['₱700', '₱150.00']);
  });

  it('Exact is still there and fills the balance', async () => {
    await click(tender('Cash'));
    await click(clear$());
    await click([...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Exact'));
    expect(amountOf(rows()[0]!)).toContain('1,796');
  });
});
