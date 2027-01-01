// @vitest-environment happy-dom
/**
 * /pos/receipts: a row OPENS the receipt exactly as the printer lays it out, with Reprint; on a paired tablet also "Wrong payment method" and "Refund"; a refunded receipt lists its refunds.
 * Rendered for real in happy-dom (the t534-s4 pattern). Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../src/app/pos/receipts/actions', () => ({ receiptPaperAction: vi.fn(), reprintReceiptAction: vi.fn(), checkWalletPaymentAction: vi.fn() }));

import { ReceiptTable, type LoadPaper } from '../src/app/pos/receipts/ReceiptTable';
import { receiptLinesFromPaper, splitPaper } from '../src/app/pos/receipts/receipt-paper-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAPER = {
  receiptNo: 'SL-01-000007', issuedAt: '2026-11-20T04:30:00.000Z', tableLabel: 'Table 4', heads: 2, cashierName: 'Cara Counter',
  lines: [{ name: 'Pork belly', qty: 2, unitPrice: '250.00', gross: '500.00', net: '500.00', discounts: [] }],
  subtotal: '500.00', discountTotal: '0.00', voucher: null, loyaltyDiscount: '0.00', loyalty: null, total: '500.00', charges: [], amountDue: null, deposit: null,
  tenders: [{ name: 'Cash', amount: '500.00', reference: null, toCheck: false }], change: '0.00', diners: [], offline: false, vat: null,
};
const CONTEXT = { storeName: 'Shareat Lipa', vatRegistered: false };
const LAYOUT = { width: 58 as const, font: 'normal' as const };
const row = (over: Record<string, unknown> = {}) => ({
  receiptId: 'rcpt-1', receiptNo: 'SL-01-000007', issuedAtDevice: new Date('2026-11-20T04:30:00.000Z'), total: '500.00', chargeTotal: '0.00', table: 'Table 4', tenders: 'Cash', corrected: false, offline: false,
  refunds: [], refundedTotal: '0.00', canCorrect: true,
  payments: [{ paymentId: 'pay-c', tenderId: 'cash-id', tenderName: 'Cash', left: '500.00' }],
  lines: [{ lineId: 'line-1', name: 'Pork belly', qty: 2, left: 2, amounts: ['250.00', '500.00'] }],
  chargesLeft: '0.00',
  refundPayments: [{ slotId: 'pay-c:cash-id', paymentId: 'pay-c', tenderId: 'cash-id', tenderName: 'Cash', kind: 'cash' as const, left: '500.00' }],
  ...over,
});

let host: HTMLDivElement;
let root: Root;
let loadPaper: ReturnType<typeof vi.fn<LoadPaper>>;
let recordReprint: ReturnType<typeof vi.fn<(i: { storeId: string; receiptId: string; copies: number }) => Promise<{ ok: true } | { ok: false; error: string }>>>;
let print: ReturnType<typeof vi.fn<(l: string[], o: { copies: number }) => Promise<'printed' | 'failed'>>>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loadPaper = vi.fn<LoadPaper>(async () => ({ ok: true, paper: PAPER }));
  print = vi.fn(async () => 'printed' as const);
  recordReprint = vi.fn(async () => ({ ok: true as const }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render(rows: unknown[], paired: boolean) {
  await act(async () => {
    root.render(createElement(ReceiptTable as never, { label: 'Receipts', rows, paired, storeId: 'store-1', tenders: [{ id: 'cash-id', name: 'Cash', kind: 'cash' }, { id: 'g', name: 'GCash', kind: 'wallet' }], canApprove: true, context: CONTEXT, layout: LAYOUT, loadPaper, print, recordReprint } as never));
  });
}
const buttons = () => Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const settle = async () => act(async () => void (await Promise.resolve()));
const printed = () => (document.querySelector('pre[aria-label="Receipt"]')?.textContent ?? '');

describe('open a receipt from the Receipts list', () => {
  it('tapping the row (its number button is stretched over it) opens the receipt with the printed text, and Reprint prints those same lines [kills: no dialog, a Reprint that prints something else, a Reprint button missing]', async () => {
    await render([row()], false);
    // The whole row is the tap target: the number's button is stretched over it (after:inset-0 on a relatively positioned row).
    const tr = document.querySelector('tbody tr') as HTMLElement;
    const open = button('Open receipt SL-01-000007')!;
    expect(tr.className).toContain('relative');
    expect(open.className).toContain('after:absolute');
    expect(open.className).toContain('after:inset-0');
    await act(async () => open.click());
    await settle();
    expect(loadPaper).toHaveBeenCalledWith({ storeId: 'store-1', receiptId: 'rcpt-1' });
    const expected = receiptLinesFromPaper(PAPER as never, CONTEXT, LAYOUT);
    expect(printed()).toBe(expected.join('\n'));
    expect(printed()).toContain('Pork belly');
    expect(printed()).toContain('REPRINT');
    await act(async () => button('Reprint')!.click());
    expect(print).toHaveBeenCalledWith(expected, { copies: 1 });
  });

  it('the receipt number is a keyboard-reachable button that opens it too (Enter/Space on a button click) [kills: row-only tap target]', async () => {
    await render([row()], false);
    const open = button('Open receipt SL-01-000007')!;
    expect(open.tagName).toBe('BUTTON');
    await act(async () => open.click());
    await settle();
    expect(button('Reprint')).toBeDefined();
  });

  it('UNPAIRED: Reprint but no Refund and no Wrong payment method [kills: refund shown unpaired]', async () => {
    await render([row()], false);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(button('Reprint')).toBeDefined();
    expect(button('Refund')).toBeUndefined();
    expect(button('Wrong payment method')).toBeUndefined();
  });

  it('PAIRED: Refund and Wrong payment method are inside the dialog; a receipt already in a Z has no Wrong payment method', async () => {
    await render([row()], true);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(button('Reprint')).toBeDefined();
    expect(button('Refund')).toBeDefined();
    expect(button('Wrong payment method')).toBeDefined();
    await act(async () => button('Close')?.click());
    await render([row({ canCorrect: false })], true);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(button('Wrong payment method')).toBeUndefined();
  });

  it('a refunded receipt lists its refunds in the dialog [kills: refunds not shown]', async () => {
    await render([row({ refunds: [{ refundNo: 'SL-R-000001', total: '250.00' }], refundedTotal: '250.00' })], false);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    const refunds = document.querySelector('[aria-label="Refunds"]')?.textContent ?? '';
    expect(refunds).toContain('SL-R-000001');
    expect(refunds).toContain('250.00');
  });

  it('the server refusing shows its sentence and Reprint stays off; a failed print says so [kills: Reprint enabled with no receipt]', async () => {
    loadPaper.mockResolvedValueOnce({ ok: false, error: 'That receipt is not at this store.' });
    await render([row()], false);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(document.body.textContent).toContain('That receipt is not at this store.');
    expect(button('Reprint')!.disabled).toBe(true);
    await act(async () => button('Close')?.click());
    print.mockResolvedValueOnce('failed');
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    await act(async () => button('Reprint')!.click());
    expect(document.body.textContent).toContain('The receipt did not print.');
  });

  it('Reprint records the reprint FIRST, then prints; if the record fails the plain error shows and nothing prints [kills: print before audit, print after a failed audit]', async () => {
    await render([row()], true);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    await act(async () => button('Reprint')!.click());
    expect(recordReprint).toHaveBeenCalledWith({ storeId: 'store-1', receiptId: 'rcpt-1', copies: 1 });
    expect(print).toHaveBeenCalledTimes(1);
    expect(recordReprint.mock.invocationCallOrder[0]!).toBeLessThan(print.mock.invocationCallOrder[0]!);
    recordReprint.mockResolvedValueOnce({ ok: false, error: 'You cannot reprint here.' });
    await act(async () => button('Reprint')!.click());
    expect(document.body.textContent).toContain('You cannot reprint here.');
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('a stale-action error while loading says the page is out of date, not "check the internet" [kills: stale shown as offline]', async () => {
    loadPaper.mockRejectedValueOnce(Object.assign(new Error('Failed to find Server Action "abc"'), { name: 'Error' }));
    await render([row()], false);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(document.body.textContent).toContain('out of date');
    expect(document.body.textContent).not.toContain('Check the internet');
  });

  it('the screen shows the ID MASKED while the paired print payload has the full ID; unpaired never gets it [kills: full ID on screen, full ID to an unpaired browser]', async () => {
    const withId = { ...PAPER, diners: [{ dinerNo: 1, kind: 'senior' as const, holderName: 'Lolita R.', idNumber: 'OSCA-12345678' }] };
    const unpaired = splitPaper(withId as never, false);
    expect(unpaired.printPaper).toBeUndefined();
    expect(JSON.stringify(unpaired)).not.toContain('OSCA-12345678');
    const paired = splitPaper(withId as never, true);
    expect(JSON.stringify(paired.paper)).not.toContain('OSCA-12345678');
    expect(paired.printPaper!.diners[0]!.idNumber).toBe('OSCA-12345678');
    loadPaper.mockResolvedValueOnce({ ok: true, ...paired } as never);
    await render([row()], true);
    await act(async () => button('Open receipt SL-01-000007')!.click());
    await settle();
    expect(printed()).toContain('5678');
    expect(printed()).not.toContain('OSCA-12345678');
    await act(async () => button('Reprint')!.click());
    expect((print.mock.calls[0]![0] as string[]).join(' ')).toContain('OSCA-12345678');
  });
});
