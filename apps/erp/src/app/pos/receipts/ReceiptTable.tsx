'use client';

/**
 * Receipts list rows that OPEN: tap anywhere on a row (the receipt number is a button stretched over the whole row, so Enter/Space work too) to see the receipt exactly as the printer lays it out, with Reprint and, on a paired tablet,
 * "Wrong payment method" and "Refund" (the same components the Fix column held, not copies). A refunded receipt lists its refunds under the paper. Works for "Find a receipt" results too.
 * Pure presentation: the figures come from the server (`receiptPaperAction`) and the text from `formatReceipt`; a reprint goes through the print adapter, as the receipt screen after Finish does.
 */
import { useEffect, useState } from 'react';
import { money, add } from '@shareat/core/money';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { Dialog, Table, Td, NumTd, Th } from '@/components/ui';
// Imported from the file itself (not the barrel) so the touch-target census can read the class statically.
import { ROW_LINK_STRETCH } from '@/components/ui/Table';
import { peso } from '@/lib/format';
import { printFailedNotice, printLines, type PrintResult } from '@/lib/pos-print/adapter';
import type { PrintLayout } from '@/lib/pos-print/types';
import { usePos } from '../_shell/pos-context';
import { CorrectPayment } from './CorrectPayment';
import { RefundReceipt } from './RefundReceipt';
import { receiptPaperAction, reprintReceiptAction, type ListTodaysSalesReceipts, type ReceiptPaperResult, type ReprintResult } from './actions';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { receiptLinesFromPaper } from './receipt-paper-view';
import type { RefundSlipContext } from './refund-slip';
import { useDeviceLayout } from '@/lib/pos-print/device-layout';

export const RECEIPT_NEEDS_INTERNET = 'This needs the internet.';
export const REPRINT_FAILED = 'The receipt did not print. Tap Reprint again.';

// Plain literals: the touch-target census reads them.
const OPEN_BUTTON = `min-h-11 min-w-11 inline-flex items-center whitespace-nowrap rounded-lg px-1 font-mono ${ROW_LINK_STRETCH} text-sm font-semibold text-ink underline underline-offset-2 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink`;
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

type Row = ListTodaysSalesReceipts['receipts'][number];
export type LoadPaper = (input: { storeId: string; receiptId: string }) => Promise<ReceiptPaperResult>;
export type RecordReprint = (input: { storeId: string; receiptId: string; copies: number }) => Promise<ReprintResult>;
export type PrintReceipt = (lines: string[], opts: { copies: number }) => Promise<PrintResult>;

export interface ReceiptTableProps {
  label: string;
  /** An earlier day's receipt shows its date with its time. */
  showDate?: boolean;
  rows: readonly Row[];
  paired: boolean;
  storeId: string;
  tenders: ListTodaysSalesReceipts['tenders'];
  canApprove: boolean;
  context: RefundSlipContext;
  /** Test doors. */
  loadPaper?: LoadPaper;
  print?: PrintReceipt;
  recordReprint?: RecordReprint;
}

export function ReceiptTable({ label, rows, showDate, paired, storeId, tenders, canApprove, context, loadPaper, print, recordReprint }: ReceiptTableProps) {
  const layout = useDeviceLayout();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = rows.find((r) => r.receiptId === openId) ?? null;
  return (
    <>
      <Table dense label={label}>
        <thead>
          <tr>
            <Th>Receipt no</Th>
            <Th>Time</Th>
            <Th>Table</Th>
            <Th numeric>Total</Th>
            <Th>Paid by</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.receiptId}
              className="relative h-11 cursor-pointer text-sm hover:bg-canvas"
              onClick={(e) => {
                // Fallback for browsers/WebViews where tr.relative does not trap ::after; skip interactive controls to avoid double-firing.
                if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea')) return;
                setOpenId(r.receiptId);
              }}
            >
              <Td>
                <button type="button" data-erp-size="free" className={OPEN_BUTTON} aria-haspopup="dialog" aria-label={`Open receipt ${r.receiptNo}`} onClick={() => setOpenId(r.receiptId)}>
                  {r.receiptNo}
                </button>
              </Td>
              <Td className="whitespace-nowrap">{formatBusinessDateTime(r.issuedAtDevice, showDate ? { dateStyle: 'medium', timeStyle: 'short' } : { timeStyle: 'short' })}</Td>
              <Td className="whitespace-nowrap">{r.table}</Td>
              <NumTd>{peso(add(money(r.total), money(r.chargeTotal ?? '0.00')))}</NumTd>
              <Td>
                {r.tenders === '' ? '—' : r.tenders}
                {r.corrected ? <span className="ml-2 text-xs text-muted">corrected</span> : null}
              </Td>
              <Td>
                {r.offline ? 'Sent while offline' : 'Online'}
                {r.refunds.length > 0 ? <p className="text-xs text-muted">Refunded {peso(r.refundedTotal)}</p> : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {open ? <ReceiptDialog key={open.receiptId} row={open} paired={paired} storeId={storeId} tenders={tenders} canApprove={canApprove} context={context} layout={layout} loadPaper={loadPaper} print={print} recordReprint={recordReprint} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}

type Shown = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; lines: string[]; printText: string[] };

function ReceiptDialog({ row, paired, storeId, tenders, canApprove, context, layout, loadPaper, print, recordReprint, onClose }: Omit<ReceiptTableProps, 'label' | 'showDate' | 'rows'> & { row: Row; layout: PrintLayout; onClose: () => void }) {
  const online = usePos()?.online ?? true;
  const [shown, setShown] = useState<Shown>(() => (online ? { state: 'loading' } : { state: 'error', error: RECEIPT_NEEDS_INTERNET }));
  const [notice, setNotice] = useState<string | null>(null);
  // Load once, when the dialog mounts (it mounts only when a row is opened).
  useEffect(() => {
    if (!online) return;
    let live = true;
    void (loadPaper ?? receiptPaperAction)({ storeId, receiptId: row.receiptId }).then(
      (a) => live && !isNavigating(a) && setShown(a.ok ? { state: 'ready', lines: receiptLinesFromPaper(a.paper, context, layout), printText: receiptLinesFromPaper(a.printPaper ?? a.paper, context, layout) } : { state: 'error', error: a.error }),
      (err: unknown) => live && setShown({ state: 'error', error: actionFailureSentence(err, online) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.receiptId]);
  const reprint = async () => {
    if (shown.state !== 'ready') return;
    // Audited first: if the record fails, show the plain error and print nothing.
    let recorded: ReprintResult;
    try {
      recorded = await (recordReprint ?? reprintReceiptAction)({ storeId, receiptId: row.receiptId, copies: 1 });
    } catch (err) {
      setNotice(`${actionFailureSentence(err, online)} Nothing was printed.`);
      return;
    }
    if (!recorded.ok) {
      setNotice(recorded.error);
      return;
    }
    // The paper gets the full ID numbers (a paired tablet only); the screen never had them.
    const result = await (print ?? printLines)(shown.printText, { copies: 1 });
    setNotice(result === 'failed' ? printFailedNotice(REPRINT_FAILED) : null);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Receipt ${row.receiptNo}`}
      description="This is what a reprint says."
      size="receipt"
      footer={
        <div className="space-y-2">
          {notice ? <p role="alert" className="text-base font-semibold text-danger">{notice}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-erp-size="free" className={SECONDARY} disabled={shown.state !== 'ready'} onClick={() => void reprint()}>
              Reprint
            </button>
            {paired && row.canCorrect ? <CorrectPayment receiptId={row.receiptId} receiptNo={row.receiptNo} payments={row.payments} tenders={tenders} canApprove={canApprove} /> : null}
            {paired ? <RefundReceipt receiptId={row.receiptId} receiptNo={row.receiptNo} lines={row.lines} chargesLeft={row.chargesLeft} payments={row.refundPayments} canApprove={canApprove} slipContext={context} layout={layout} /> : null}
          </div>
        </div>
      }
    >
      {shown.state === 'loading' ? <p className="p-3 text-sm text-muted">Loading the receipt…</p> : null}
      {shown.state === 'error' ? <p role="alert" className="p-3 text-base text-danger">{shown.error}</p> : null}
      {shown.state === 'ready' ? (
        <pre aria-label="Receipt" className="relative overflow-x-auto whitespace-pre pb-2 pr-3 font-mono text-xs leading-tight text-ink">
          {shown.lines.join('\n')}
        </pre>
      ) : null}
      {row.refunds.length > 0 ? (
        <div className="border-t border-surface-border pt-2 text-sm text-ink" aria-label="Refunds">
          <p className="font-semibold">Refunded {peso(row.refundedTotal)}</p>
          <ul>
            {row.refunds.map((x) => (
              <li key={x.refundNo} className="flex justify-between gap-3 tabular-nums">
                <span className="font-mono">{x.refundNo}</span>
                <span>{peso(x.total)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Dialog>
  );
}
