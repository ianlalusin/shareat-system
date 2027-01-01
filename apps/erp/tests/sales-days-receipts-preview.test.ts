// @vitest-environment happy-dom
/**
 * /sales-days/receipts: clicking a receipt row/card (or activating its receipt number button) opens the thermal receipt preview dialog
 * with masked senior/PWD IDs, capability-gated Reprint (audited BEFORE printing, double-click guarded), and capability-gated Fix payment link.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/sales-days/receipts/actions', () => ({
  salesDayReceiptPaperAction: vi.fn(),
  reprintSalesDayReceiptAction: vi.fn(),
}));

import {
  PosReceiptsTable,
  REPRINT_FAILED,
  type LoadSalesDayPaper,
  type PosReceiptListRow,
  type PosReceiptStoreMeta,
  type RecordSalesDayReprint,
} from '../src/app/sales-days/receipts/PosReceiptsTable';
import { receiptLinesFromPaper } from '../src/app/pos/receipts/receipt-paper-view';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAPER = {
  receiptNo: 'LIP-01-000007',
  issuedAt: '2026-12-20T04:30:00.000Z',
  tableLabel: 'Table 4',
  heads: 2,
  cashierName: 'Cara Counter',
  lines: [{ name: 'Pork belly', qty: 2, unitPrice: '250.00', gross: '500.00', net: '500.00', discounts: [] }],
  subtotal: '500.00',
  discountTotal: '0.00',
  voucher: null,
  loyaltyDiscount: '0.00',
  loyalty: null,
  total: '500.00',
  charges: [],
  amountDue: null,
  deposit: null,
  tenders: [{ name: 'Cash', amount: '500.00', reference: null, toCheck: false }],
  change: '0.00',
  diners: [{ dinerNo: 1, kind: 'senior' as const, holderName: 'Lolita R.', idNumber: '****5678' }],
  offline: false,
  vat: null,
};

const CONTEXT = { storeName: 'Shareat Lipa', vatRegistered: false };
const LAYOUT = { width: 58 as const, font: 'normal' as const };

const ROW: PosReceiptListRow = {
  receiptId: '11111111-1111-4111-8111-111111111111',
  storeId: '22222222-2222-4222-8222-222222222222',
  receiptNo: 'LIP-01-000007',
  issuedLabel: 'Dec 20, 2026, 12:30 PM',
  totalLabel: '500.00',
  offline: false,
};

let host: HTMLDivElement;
let root: Root;
let loadPaper: ReturnType<typeof vi.fn<LoadSalesDayPaper>>;
let recordReprint: ReturnType<typeof vi.fn<RecordSalesDayReprint>>;
let print: ReturnType<typeof vi.fn<(lines: string[], opts: { copies: number }) => Promise<'printed' | 'fallback' | 'failed'>>>;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loadPaper = vi.fn<LoadSalesDayPaper>(async () => ({ ok: true, paper: PAPER }));
  recordReprint = vi.fn<RecordSalesDayReprint>(async () => ({ ok: true }));
  print = vi.fn(async () => 'fallback' as const);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(meta: Partial<PosReceiptStoreMeta> = {}) {
  const full: PosReceiptStoreMeta = {
    context: CONTEXT,
    canPreview: true,
    canReprint: true,
    canFix: true,
    ...meta,
  };
  await act(async () => {
    root.render(
      createElement(PosReceiptsTable, {
        rows: [ROW],
        storeMetaById: { [ROW.storeId]: full },
        loadPaper,
        recordReprint,
        print,
        layoutOverride: LAYOUT,
      }),
    );
  });
}

const buttons = () => Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const settle = async () => act(async () => void (await Promise.resolve()));
const printed = () => document.querySelector('pre[aria-label="Receipt"]')?.textContent ?? '';

describe('/sales-days/receipts preview and reprint', () => {
  it('clicking the row cell opens the receipt preview dialog with the formatted thermal text and Fix payment link', async () => {
    await render();
    const table = document.querySelector('table')!;
    expect(table.getAttribute('data-card-title')).toBe('Receipt');
    expect(table.getAttribute('data-card-subtitle')).toBe('Issued');
    expect(table.getAttribute('data-card-keys')).toBe('Total');

    const dateCell = document.querySelectorAll('tbody tr td')[1] as HTMLElement;
    await act(async () => dateCell.click());
    await settle();

    expect(loadPaper).toHaveBeenCalledWith({ storeId: ROW.storeId, receiptId: ROW.receiptId });
    const expected = receiptLinesFromPaper(PAPER, CONTEXT, LAYOUT);
    expect(printed()).toBe(expected.join('\n'));
    expect(printed()).toContain('Pork belly');
    expect(printed()).toContain('REPRINT');
    expect(printed()).toContain('5678');

    const fixLink = Array.from(document.querySelectorAll('a')).find((a) => a.textContent?.trim() === 'Fix payment');
    expect(fixLink?.getAttribute('href')).toBe(`/pos-fixes?store=${ROW.storeId}&find=${ROW.receiptNo}`);
  });

  it('Reprint audits before printing; if audit fails nothing prints; if print fails shows the retry notice', async () => {
    await render();
    await act(async () => button(`Open receipt ${ROW.receiptNo}`)!.click());
    await settle();

    const expected = receiptLinesFromPaper(PAPER, CONTEXT, LAYOUT);
    await act(async () => button('Reprint')!.click());
    expect(recordReprint).toHaveBeenCalledWith({ storeId: ROW.storeId, receiptId: ROW.receiptId, copies: 1 });
    expect(print).toHaveBeenCalledWith(expected, { copies: 1 });
    expect(recordReprint.mock.invocationCallOrder[0]!).toBeLessThan(print.mock.invocationCallOrder[0]!);

    recordReprint.mockResolvedValueOnce({ ok: false, error: 'Not allowed here.' });
    await act(async () => button('Reprint')!.click());
    expect(document.body.textContent).toContain('Not allowed here.');
    expect(print).toHaveBeenCalledTimes(1);

    print.mockResolvedValueOnce('failed');
    await act(async () => button('Reprint')!.click());
    expect(document.body.textContent).toContain(REPRINT_FAILED);
  });

  it('hides Reprint and Fix payment when the viewer lacks those capabilities at the store', async () => {
    await render({ canReprint: false, canFix: false });
    await act(async () => button(`Open receipt ${ROW.receiptNo}`)!.click());
    await settle();

    expect(printed()).toContain('Pork belly');
    expect(button('Reprint')).toBeUndefined();
    const fixLink = Array.from(document.querySelectorAll('a')).find((a) => a.textContent?.trim() === 'Fix payment');
    expect(fixLink).toBeUndefined();
  });

  it('a store where the viewer cannot read receipts (canPreview false) shows the plain receipt number: no button, no row click, no dialog', async () => {
    await render({ canPreview: false });
    expect(button(`Open receipt ${ROW.receiptNo}`)).toBeUndefined();
    const row = document.querySelector('tbody tr') as HTMLElement;
    expect(row.className).not.toContain('cursor-pointer');
    expect(row.textContent).toContain(ROW.receiptNo);
    await act(async () => (document.querySelectorAll('tbody tr td')[1] as HTMLElement).click());
    await settle();
    expect(loadPaper).not.toHaveBeenCalled();
    expect(document.querySelector('pre[aria-label="Receipt"]')).toBeNull();
  });

  it('shows server error message and keeps Reprint disabled when loading the receipt fails', async () => {
    loadPaper.mockResolvedValueOnce({ ok: false, error: 'Receipt not found.' });
    await render();
    await act(async () => button(`Open receipt ${ROW.receiptNo}`)!.click());
    await settle();

    expect(document.body.textContent).toContain('Receipt not found.');
    expect(button('Reprint')!.disabled).toBe(true);
  });
});
