'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Check } from 'lucide-react';
import { Button, ErrorLine } from '@/components/ui';
import { CALL_REASONS, STAFF_CALLED } from '@/components/service-panel';
import { useCustomerData, useSession } from '@/data/provider';
import type { CallReason } from '@/data/types';
import { MOTION } from '@/lib/motion';
import { newId } from '@/lib/ids';
import { useSheetA11y } from '@/lib/use-sheet-a11y';

/**
 * T-738 rule: the top bar's "Call staff" (mockup: one ghost button with a bell on every screen). One tap opens the same short sheet of optional reasons as T-733's panel and sends ONE call
 * for the table (a table has at most one open call: the server answers `alreadyCalled`). The request id is kept until the server answers, so a retry never makes a second call.
 */
export function CallStaffButton() {
  const data = useCustomerData();
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CallReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const sessionId = session?.sessionId ?? null;
  const close = () => {
    if (!busy) setOpen(false);
  };
  useSheetA11y(dialogRef, close, open);

  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(t);
  }, [note]);

  async function send() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    requestId.current ??= newId('call');
    const r = await data.callStaff(sessionId, requestId.current, reason);
    setBusy(false);
    if (!r.ok) return setError(r.reason);
    requestId.current = null;
    setOpen(false);
    setReason(null);
    setNote(r.value.alreadyCalled ? STAFF_CALLED : 'Staff has been called. They will come to your table.');
  }

  return (
    <>
      <Button variant="ghost" className="px-2" title="Call a staff member to your table" aria-label="Call staff to your table" onClick={() => { setError(null); setOpen(true); }}>
        <Bell className="h-5 w-5" aria-hidden="true" />
        Call staff
      </Button>
      {note ? (
        <div role="status" className={`${MOTION.sheetUp} fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-md items-center gap-2 rounded-2xl bg-foreground p-4 text-sm text-background`}>
          <Check className="h-5 w-5 shrink-0" aria-hidden="true" />
          {note}
        </div>
      ) : null}
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="motion-backdrop fixed inset-0 z-30 flex items-end justify-center bg-foreground/50"
              onClick={(e) => {
                if (e.target === e.currentTarget) close();
              }}
            >
              <div ref={dialogRef} className="motion-sheet w-full max-w-md rounded-t-3xl bg-card p-4 text-card-foreground" role="dialog" aria-modal="true" aria-label="Call staff">
                <p className="font-display text-xl font-bold">What do you need?</p>
                <div className="mt-4 grid gap-2" role="radiogroup" aria-label="Reason">
                  {CALL_REASONS.map((o) => (
                    <label key={o.code} className={`flex min-h-12 items-center justify-between gap-2 rounded-2xl border-2 px-4 font-medium ${reason === o.code ? 'border-foreground bg-card' : 'border-border bg-background'}`}>
                      {o.label}
                      <input type="radio" name="reason" className="h-5 w-5 accent-primary" checked={reason === o.code} onChange={() => setReason(o.code)} />
                    </label>
                  ))}
                </div>
                {error ? <div className="mt-4"><ErrorLine>{error}</ErrorLine></div> : null}
                <div className="mt-4 flex gap-2">
                  <Button variant="ghost" className="flex-1" onClick={close} disabled={busy}>Cancel</Button>
                  <Button className="flex-1" onClick={() => void send()} disabled={busy}>{busy ? 'Calling...' : 'Call staff'}</Button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
