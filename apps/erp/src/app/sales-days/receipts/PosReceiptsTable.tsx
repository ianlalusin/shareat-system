'use client';

/**
 * Clickable POS receipts table (desktop) and phone cards (via PhoneTableCards) on /sales-days/receipts.
 * Clicking any row/card (or activating the receipt number button via keyboard) opens the exact thermal receipt preview (`formatReceipt`, masked senior/PWD IDs).
 * Actions are capability-gated per store on the server and re-authorized in domain server actions:
 * - Reprint: audited BEFORE printing (`pos.receipt_reprinted`), only shown when `canReprint` is true.
 * - Fix payment: links straight to `/pos-fixes` for that receipt, only shown when `canFix` is true.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { Dialog, NumTd, Table, Td, Th } from '@/components/ui';
// Imported from the file itself (not the barrel) so the touch-target census can read the class statically.
import { ROW_LINK_STRETCH } from '@/components/ui/Table';
import { printFailedNotice, printLines, type PrintResult } from '@/lib/pos-print/adapter';
import { useDeviceLayout } from '@/lib/pos-print/device-layout';
import type { PrintLayout } from '@/lib/pos-print/types';
import { receiptLinesFromPaper } from '../../pos/receipts/receipt-paper-view';
import type { RefundSlipContext } from '../../pos/receipts/refund-slip';
import {
  reprintSalesDayReceiptAction,
  salesDayReceiptPaperAction,
  type SalesDayReceiptPaperResult,
  type SalesDayReprintResult,
} from './actions';

export const REPRINT_FAILED = 'The receipt did not print. Click Reprint again.';

// Plain literals: the touch-target census reads them.
const SECONDARY = 'min-h-11 min-w-11 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const LINK_ACTION = 'min-h-11 min-w-11 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export interface PosReceiptListRow {
  receiptId: string;
  storeId: string;
  receiptNo: string;
  issuedLabel: string;
  totalLabel: string;
  offline: boolean;
}

export interface PosReceiptStoreMeta {
  context: RefundSlipContext;
  /** May read the paper: record_sale OR submit_sales_day OR verify_sales_day at the store. False: the row is plain text, not clickable. */
  canPreview: boolean;
  canReprint: boolean;
  canFix: boolean;
}

export type LoadSalesDayPaper = (input: { storeId: string; receiptId: string }) => Promise<SalesDayReceiptPaperResult>;
export type RecordSalesDayReprint = (input: { storeId: string; receiptId: string; copies: number }) => Promise<SalesDayReprintResult>;
export type PrintSalesDayReceipt = (lines: string[], opts: { copies: number }) => Promise<PrintResult>;

export interface PosReceiptsTableProps {
  rows: readonly PosReceiptListRow[];
  storeMetaById: Record<string, PosReceiptStoreMeta>;
  /** Test doors. */
  loadPaper?: LoadSalesDayPaper;
  recordReprint?: RecordSalesDayReprint;
  print?: PrintSalesDayReceipt;
  layoutOverride?: PrintLayout;
}

type Shown = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; lines: string[] };

export function PosReceiptsTable({ rows, storeMetaById, loadPaper, recordReprint, print, layoutOverride }: PosReceiptsTableProps) {
  const deviceLayout = useDeviceLayout();
  const layout = layoutOverride ?? deviceLayout;
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows.find((r) => r.receiptId === openId) ?? null;
  const openMeta = open ? storeMetaById[open.storeId] : undefined; // only previewable rows can set openId

  return (
    <>
      <Table
        label="POS receipts"
        className="min-w-[640px]"
        card={{ title: 'Receipt', subtitle: 'Issued', keys: ['Total'] }}
      >
        <thead>
          <tr className="bg-canvas">
            <Th>Receipt</Th>
            <Th>Issued</Th>
            <Th numeric>Total</Th>
            <Th>Note</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const previewable = storeMetaById[r.storeId]?.canPreview === true;
            return (
              <tr
                key={r.receiptId}
                className={previewable ? 'relative h-11 cursor-pointer text-sm hover:bg-canvas' : 'relative h-11 text-sm'}
                onClick={
                  previewable
                    ? (e) => {
                        // Keep keyboard buttons, links, and PhoneTableCards expand toggles from double-firing.
                        const target = e.target as HTMLElement | null;
                        if (target?.closest('button, a, input, select, textarea, [data-card-toggle-cell]')) return;
                        setOpenId(r.receiptId);
                      }
                    : undefined
                }
              >
                <Td className="font-mono">
                  {previewable ? (
                    <button
                      type="button"
                      data-erp-size="free"
                      className={`min-h-11 min-w-11 inline-flex items-center rounded-lg px-2 font-mono ${ROW_LINK_STRETCH} text-sm font-semibold text-ink underline underline-offset-2 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink`}
                      aria-haspopup="dialog"
                      aria-label={`Open receipt ${r.receiptNo}`}
                      onClick={() => setOpenId(r.receiptId)}
                    >
                      {r.receiptNo}
                    </button>
                  ) : (
                    r.receiptNo
                  )}
                </Td>
                <Td>{r.issuedLabel}</Td>
                <NumTd>{r.totalLabel}</NumTd>
                <Td className="text-xs text-muted">{r.offline ? 'Rang offline' : ''}</Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      {open && openMeta ? (
        <SalesDayReceiptDialog
          key={open.receiptId}
          row={open}
          meta={openMeta}
          layout={layout}
          loadPaper={loadPaper}
          recordReprint={recordReprint}
          print={print}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </>
  );
}

function SalesDayReceiptDialog({
  row,
  meta,
  layout,
  loadPaper,
  recordReprint,
  print,
  onClose,
}: {
  row: PosReceiptListRow;
  meta: PosReceiptStoreMeta;
  layout: PrintLayout;
  loadPaper?: LoadSalesDayPaper;
  recordReprint?: RecordSalesDayReprint;
  print?: PrintSalesDayReceipt;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<Shown>({ state: 'loading' });
  const [notice, setNotice] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    let live = true;
    void (loadPaper ?? salesDayReceiptPaperAction)({ storeId: row.storeId, receiptId: row.receiptId }).then(
      (res) => {
        if (!live || isNavigating(res)) return;
        setShown(res.ok ? { state: 'ready', lines: receiptLinesFromPaper(res.paper, meta.context, layout) } : { state: 'error', error: res.error });
      },
      (err: unknown) => live && setShown({ state: 'error', error: actionFailureSentence(err, true) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.receiptId, row.storeId]);

  const reprint = async () => {
    if (shown.state !== 'ready' || printing) return;
    setPrinting(true);
    setNotice(null);
    try {
      // Audited first: if the audit record fails, show the plain error and print nothing.
      const recorded = await (recordReprint ?? reprintSalesDayReceiptAction)({ storeId: row.storeId, receiptId: row.receiptId, copies: 1 });
      if (isNavigating(recorded)) return;
      if (!recorded.ok) {
        setNotice(recorded.error);
        return;
      }
      const result = await (print ?? printLines)(shown.lines, { copies: 1 });
      setNotice(result === 'failed' ? printFailedNotice(REPRINT_FAILED) : null);
    } catch (err) {
      setNotice(`${actionFailureSentence(err, true)} Nothing was printed.`);
    } finally {
      setPrinting(false);
    }
  };

  const fixHref = `/pos-fixes?store=${encodeURIComponent(row.storeId)}&find=${encodeURIComponent(row.receiptNo)}`;

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Receipt ${row.receiptNo}`}
      description="This is what a reprint says."
      size="receipt"
      footer={
        meta.canReprint || meta.canFix || notice ? (
          <div className="w-full space-y-2">
            {notice ? <p role="alert" className="text-sm font-semibold text-danger">{notice}</p> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {meta.canFix ? (
                <Link href={fixHref} className={LINK_ACTION}>
                  Fix payment
                </Link>
              ) : null}
              {meta.canReprint ? (
                <button
                  type="button"
                  data-erp-size="free"
                  className={SECONDARY}
                  disabled={shown.state !== 'ready' || printing}
                  onClick={() => void reprint()}
                >
                  {printing ? 'Printing…' : 'Reprint'}
                </button>
              ) : null}
            </div>
          </div>
        ) : undefined
      }
    >
      {shown.state === 'loading' ? <p className="p-4 text-sm text-muted">Loading the receipt…</p> : null}
      {shown.state === 'error' ? <p role="alert" className="p-4 text-sm text-danger">{shown.error}</p> : null}
      {shown.state === 'ready' ? (
        <pre aria-label="Receipt" className="relative overflow-x-auto whitespace-pre pb-2 pr-4 font-mono text-xs leading-tight text-ink">
          {shown.lines.join('\n')}
        </pre>
      ) : null}
    </Dialog>
  );
}
