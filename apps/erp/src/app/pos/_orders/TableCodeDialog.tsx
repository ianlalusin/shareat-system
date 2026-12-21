'use client';

/**
 * T-721 (diner app C1) - the "Table code" panel of an open dine-in table: the 6-character code a diner types on their phone, the same code as a QR, when it stops working,
 * "Print slip" (thermal text through the existing print path) and "New code" (re-issue; a confirm step first, because it signs every phone at the table out).
 * Online only. Every rule (app off, POS off, take-out, closed table, who may) is the server's: this panel shows its sentence.
 */
import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { Dialog } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { printLines } from '@/lib/pos-print/adapter';
import { center, columnsFor, rule } from '@/lib/pos-print/layout';
import type { PrintLayout } from '@/lib/pos-print/types';
import { newTableCodeAction, tableCodeAction, type TableCodeView } from '../table-code/actions';

const PRIMARY = 'min-h-12 inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const SECONDARY = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export const TABLE_CODE_OFFLINE = 'The table code needs the internet. Connect this tablet, then try again.';
const CONFIRM_TEXT = 'Make a new code? The old code and QR stop working, and everyone at this table has to join again.';

export const expiryText = (iso: string): string =>
  formatBusinessDateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', hour12: false });

/** The slip as plain text lines for the thermal printer: store, table, the join link (when configured), the code, how to use it, when it ends. (The QR is on screen; the printer path is text only.) */
export function slipLines(v: TableCodeView, layout: PrintLayout): string[] {
  const cols = columnsFor(layout);
  return [
    center(v.storeName, cols),
    center(v.tableLabel, cols),
    rule(cols),
    center('ORDER FROM YOUR PHONE', cols),
    ...(v.joinUrl ? ['', v.joinUrl] : []),
    '',
    center(v.code, cols),
    '',
    center(`Valid until ${expiryText(v.expiresAt)}`, cols),
    rule(cols),
  ];
}

function Qr({ text }: { text: string }) {
  const { size, cells } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const dark: { r: number; c: number }[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push({ r, c });
    return { size: n, cells: dark };
  }, [text]);
  return (
    <svg role="img" aria-label="QR code for this table" viewBox={`-2 -2 ${size + 4} ${size + 4}`} className="mx-auto h-48 w-48 bg-white" shapeRendering="crispEdges">
      {cells.map((x) => (
        <rect key={`${x.r}-${x.c}`} x={x.c} y={x.r} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}

export function TableCodeDialog({ storeId, sessionId, label, online, layout, onClose }: { storeId: string; sessionId: string; label: string; online: boolean; layout: PrintLayout; onClose: () => void }) {
  const [view, setView] = useState<TableCodeView | null>(null);
  const [error, setError] = useState<string | null>(online ? null : TABLE_CODE_OFFLINE);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    let stopped = false;
    void tableCodeAction({ storeId, sessionId })
      .then((r) => {
        if (stopped) return;
        if (isNavigating(r)) return;
        if (r.ok) setView(r.view);
        else setError(r.error);
      })
      .catch((err) => {
        if (!stopped) setError(actionFailureSentence(err, online));
      });
    return () => {
      stopped = true;
    };
  }, [storeId, sessionId, online]);

  const reissue = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await newTableCodeAction({ storeId, sessionId });
      if (isNavigating(r)) return;
      if (r.ok) {
        setView(r.view);
        setNote(r.signedOut ? `New code made. ${r.signedOut} phone${r.signedOut === 1 ? ' was' : 's were'} signed out.` : 'New code made.');
      } else setError(r.error);
    } catch (err) {
      setError(actionFailureSentence(err, online));
    }
    setBusy(false);
    setConfirming(false);
  };

  const print = async () => {
    if (!view) return;
    const result = await printLines(slipLines(view, layout), { copies: 1 });
    setNote(result === 'failed' ? 'The slip could not be printed. Check the printer.' : null);
  };

  return (
    <Dialog open onClose={onClose} title={`Table code for ${label}`} description="The diner types this code, or scans the QR, on their phone." size="sm">
      <div className="space-y-4">
        {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
        {!view && !error ? <p className="text-sm text-muted">Making the code…</p> : null}
        {view ? (
          <div className="space-y-4 text-center">
            <p className="text-5xl font-bold tracking-widest tabular-nums" aria-label={`Table code ${view.code.split('').join(' ')}`}>{view.code}</p>
            {view.joinUrl ? <Qr text={view.joinUrl} /> : <p className="text-sm text-muted">The QR is not set up yet. The code above still works.</p>}
            <p className="text-sm text-muted">Works until {expiryText(view.expiresAt)}, or until the table is paid or a new code is made.</p>
          </div>
        ) : null}
        {note ? <p role="status" className="text-sm font-semibold text-muted">{note}</p> : null}
        {confirming ? (
          <div className="space-y-2">
            <p className="text-sm font-semibold">{CONFIRM_TEXT}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" data-erp-size="free" className={PRIMARY} disabled={busy} onClick={reissue}>
                {busy ? 'Making…' : 'Make new code'}
              </button>
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={busy} onClick={() => setConfirming(false)}>
                Keep this code
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" data-erp-size="free" className={PRIMARY} disabled={!view || busy} onClick={print}>
              Print slip
            </button>
            <button type="button" data-erp-size="free" className={SECONDARY} disabled={!view || busy || !online} onClick={() => setConfirming(true)}>
              New code
            </button>
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={onClose}>
              Close
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
