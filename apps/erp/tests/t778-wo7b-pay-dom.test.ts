// @vitest-environment happy-dom
/**
 * T-778 WO-7b - the Pay screen of a website order's table: the diner's wallet money is one filled, locked row.
 * MUTANT INDEX: let the filled row be edited; fill in the bill's total instead of the order's; drop the unconfirmed check.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentPanel, type PaymentPanelProps } from '@/app/pos/_payment/PaymentPanel';
import type { BillLineRow } from '@/app/pos/_payment/bill';
import type { OnlinePayment } from '@/app/pos/_payment/online-pay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CASH = id(901);
const GCASH = id(902);
const TENDERS = [
  { id: CASH, name: 'Cash', kind: 'cash' },
  { id: GCASH, name: 'GCash', kind: 'wallet' },
];
const line = (n: number, unitPrice: string): BillLineRow => ({ lineId: id(n), name: 'Bento', kind: 'item', qty: 1, bundleHeads: null, unitPrice, pending: false, discounts: [] });
const order = (over: Partial<OnlinePayment> = {}): OnlinePayment => ({
  orderId: id(31), status: 'accepted', payMethod: 'wallet', total: '360.00', tenderId: GCASH, tenderName: 'GCash', reference: '123456', ...over,
});
const UNCONFIRMED: OnlinePayment = { orderId: id(31), status: 'accepted', payMethod: 'wallet', total: '360.00' };
const CONFIRM_FIRST = 'Confirm the wallet payment on the Online tab first.';
const LOWER = 'The bill is lower than the diner paid. Put it back first, then refund the difference after the sale.';

let host: HTMLDivElement;
let root: Root;
let sent: { payload: { payments: unknown[] } }[];

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  sent = [];
  (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = async (price: string, over: Partial<PaymentPanelProps> = {}) => {
  const deps = {
    reserveTerminalSeq: async () => 4231,
    newId: () => id(99),
    enqueue: async (e: unknown) => (sent.push(e as (typeof sent)[number]), { seq: 1, ...(e as object) }),
    requestDrain: () => undefined,
    print: async () => 'printed' as const,
  };
  await act(async () => {
    root.render(
      createElement(PaymentPanel, {
        sessionId: id(31), label: 'Take-out', heads: 0, isTakeOut: true, bill: { lines: [line(11, price)], problem: null, notices: [], needsExtraFor: [] }, presets: [], tenders: TENDERS,
        rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 }, vatRegistered: true, terminalNo: 1, storeName: 'Test Store', cashierName: 'Test Cashier', personId: id(40),
        online: true, layout: { width: 58, font: 'normal' }, copies: 1, autoPrint: false, deps, sendEvent: async () => null, newId: () => id(98), onBack: () => undefined, onPaid: () => undefined, ...over,
      } as PaymentPanelProps),
    );
  });
};

const finish = () => [...host.querySelectorAll('button')].find((b) => /^Finish/.test(b.textContent ?? '')) as HTMLButtonElement;
const rows = () => [...host.querySelectorAll('ul[aria-label="Payments"] > li')];
const amountOf = (li: Element) => li.querySelector('[data-amount]')!.textContent;
const reason = () => host.querySelector('[data-region="pay-reason-slot"]')!.textContent;
const tap = async (el: Element | undefined | null) => {
  expect(el, 'the control exists').toBeTruthy();
  await act(async () => (el as HTMLElement).click());
};
const tender = (name: string) => [...host.querySelectorAll('[aria-label="Pay with"] button')].find((b) => b.textContent!.startsWith(name));
const pay = async () => {
  await tap(finish());
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

describe('a confirmed wallet order', () => {
  it('opens with one row of the order total, the line above it, and Finish ready', async () => {
    await render('360.00', { onlineOrder: order() });
    expect(host.textContent).toContain('Paid by GCash. Reference 123456.');
    expect(rows()).toHaveLength(1);
    expect(amountOf(rows()[0]!)).toBe('₱360.00');
    expect(finish().disabled).toBe(false);
    await pay();
    expect(sent[0]!.payload.payments).toEqual([{ tenderId: GCASH, amount: '360.00', referenceNo: '123456', toCheck: false }]);
  });

  it('the row cannot be edited or removed', async () => {
    await render('360.00', { onlineOrder: order() });
    expect(rows()[0]!.querySelectorAll('button, input')).toHaveLength(0);
    expect(host.querySelector('[data-region="amount-pad"]')!.hasAttribute('hidden')).toBe(true);
  });

  it('takes the rest of a higher bill on a second row', async () => {
    await render('500.00', { onlineOrder: order() });
    expect(amountOf(rows()[0]!)).toBe('₱360.00');
    expect(finish().disabled).toBe(true);
    expect(reason()).toContain('The payments add up to less than the total.');
    await tap(tender('Cash'));
    expect(rows()).toHaveLength(2);
    expect(amountOf(rows()[1]!)).toBe('₱140.00');
    await pay();
    expect(sent[0]!.payload.payments).toEqual([
      { tenderId: GCASH, amount: '360.00', referenceNo: '123456', toCheck: false },
      { tenderId: CASH, amount: '140.00', toCheck: false },
    ]);
  });

  it('Exact fills what is left beside the diner money', async () => {
    await render('500.00', { onlineOrder: order() });
    await tap(tender('Cash'));
    await tap(host.querySelector('[data-bill="100"]'));
    expect(amountOf(rows()[1]!)).toBe('₱100');
    await tap([...host.querySelectorAll('button')].find((b) => b.textContent === 'Exact'));
    expect(amountOf(rows()[1]!)).toBe('₱140.00');
    await pay();
    expect(sent[0]!.payload.payments).toEqual([
      { tenderId: GCASH, amount: '360.00', referenceNo: '123456', toCheck: false },
      { tenderId: CASH, amount: '140.00', toCheck: false },
    ]);
  });

  it('Split puts the new row second, and the pad edits that row', async () => {
    await render('500.00', { onlineOrder: order() });
    await tap([...host.querySelectorAll('button')].find((b) => /Split/.test(b.textContent ?? '')));
    expect(rows()).toHaveLength(2);
    expect(amountOf(rows()[1]!)).toBe('₱140.00');
    await tap([...host.querySelectorAll('[data-region="amount-pad"] button')].find((b) => b.textContent === '5'));
    expect(amountOf(rows()[0]!)).toBe('₱360.00');
    expect(amountOf(rows()[1]!)).toMatch(/^₱5(\.00)?$/);
  });

  it('taken back and confirmed again: the cash row stays once, under the diner row', async () => {
    await render('500.00', { onlineOrder: order() });
    await tap(tender('Cash'));
    await render('500.00', { onlineOrder: UNCONFIRMED });
    expect(rows()).toHaveLength(1);
    expect(finish().disabled).toBe(true);
    expect(reason()).toContain(CONFIRM_FIRST);
    await render('500.00', { onlineOrder: order() });
    expect(rows().map(amountOf)).toEqual(['₱360.00', '₱140.00']);
    expect(finish().disabled).toBe(false);
  });

  it('a second row can be removed; the filled one stays', async () => {
    await render('500.00', { onlineOrder: order() });
    await tap(tender('Cash'));
    await tap(host.querySelector('[aria-label="Remove Cash payment"]'));
    expect(rows()).toHaveLength(1);
  });

  it('a bill lower than the diner paid cannot be finished', async () => {
    await render('300.00', { onlineOrder: order() });
    expect(finish().disabled).toBe(true);
    expect(reason()).toContain(LOWER);
    await pay();
    expect(sent).toHaveLength(0);
  });

  it('a switched-off payment type cannot be finished', async () => {
    await render('360.00', { onlineOrder: order({ tenderId: id(905), tenderName: 'Maya' }) });
    expect(finish().disabled).toBe(true);
    expect(reason()).toContain('The confirmed payment type is switched off.');
  });

  it('offline: the same row, marked to check', async () => {
    await render('360.00', { onlineOrder: order(), online: false });
    await pay();
    expect(sent[0]!.payload.payments).toEqual([{ tenderId: GCASH, amount: '360.00', referenceNo: '123456', toCheck: true }]);
  });
});

describe('what blocks Finish', () => {
  for (const online of [true, false]) {
    it(`an unconfirmed wallet order, ${online ? 'online' : 'offline'}`, async () => {
      await render('360.00', { onlineOrder: UNCONFIRMED, online });
      expect(reason()).toContain(CONFIRM_FIRST);
      expect(finish().disabled).toBe(true);
      expect((tender('Cash') as HTMLButtonElement).disabled).toBe(true);
      await pay();
      expect(sent).toHaveLength(0);
    });
    it(`an online table whose order was never read, ${online ? 'online' : 'offline'}`, async () => {
      await render('360.00', { onlineOrder: null, online });
      expect(reason()).toContain('Needs internet.');
      expect(finish().disabled).toBe(true);
    });
  }

  it.each([['a cash order', { orderId: id(31), status: 'accepted', payMethod: 'cod', total: '360.00' }], ['an ordinary table', undefined]])('%s pays as before', async (_name, onlineOrder) => {
    await render('360.00', { onlineOrder });
    expect(rows()).toHaveLength(0);
    expect(host.textContent).not.toContain('Paid by');
    await tap(tender('Cash'));
    expect(finish().disabled).toBe(false);
  });
});
