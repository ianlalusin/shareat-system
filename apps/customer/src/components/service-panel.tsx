'use client';

import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BellRing, Flame } from 'lucide-react';
import { Button, Card, ErrorLine } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';
import type { CallReason, ServiceRequest, ServiceState } from '@/data/types';
import { newId } from '@/lib/ids';
import { peso } from '@/lib/format';
import { useLive } from '@/lib/use-live';
import { useSheetA11y } from '@/lib/use-sheet-a11y';
import { backdropHandlers } from '@shareat/core/backdrop';

/**
 * T-733 rules 3 and 4 - "Call staff" and "Add griller" on the diner's phone. One tap on Call staff opens a short sheet of preset reasons (all optional) and sends ONE call for the table;
 * a second tap while it is open only says "Staff has been called." Add griller asks first (the price is the store's, shown here, never typed by the phone); staff confirm it at the table.
 * Each press carries its own request id, kept until the server answers, so a retry never makes a second request. Compact: 44px taps, no arrows; short motion from the app's kit.
 */
export const CALL_REASONS: { code: CallReason; label: string }[] = [
  { code: 'water', label: 'Water' },
  { code: 'utensils', label: 'Utensils' },
  { code: 'other', label: 'Something else' },
];

export const STAFF_CALLED = 'Staff has been called.';

/** What the phone says about one request of the table. Pure; exported for the tests. */
export function serviceLine(r: ServiceRequest): string {
  if (r.kind === 'bill_request') return r.status === 'paid' ? 'Paid' : r.status === 'open' ? 'Bill requested' : 'Bill request closed';
  if (r.kind === 'call_staff') return r.status === 'open' ? STAFF_CALLED : 'Staff saw your call.';
  if (r.status === 'confirmed') return 'A griller was added to your bill.';
  if (r.status === 'declined') return r.declineReason ? `Griller not added: ${r.declineReason}` : 'Griller not added.';
  return 'Griller requested. Your server will confirm it.';
}

type Sheet = 'call' | 'griller' | null;

export function ServicePanel() {
  const data = useCustomerData();
  const { session } = useSession();
  const live = useLive<ServiceState>((d, id) => d.getServiceState(id));
  const [sheet, setSheet] = useState<Sheet>(null);
  const [reason, setReason] = useState<CallReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const requestIds = useRef<{ call: string | null; griller: string | null }>({ call: null, griller: null });
  const sheetRef = useRef<HTMLDivElement>(null);
  const sessionId = session?.sessionId ?? null;
  const state = live.value;

  async function sendCall() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    requestIds.current.call ??= newId('call');
    const r = await data.callStaff(sessionId, requestIds.current.call, reason);
    setBusy(false);
    if (!r.ok) return setError(r.reason);
    requestIds.current.call = null;
    setSheet(null);
    setNote(r.value.alreadyCalled ? STAFF_CALLED : 'Staff has been called. They will come to your table.');
  }

  async function sendGriller() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    requestIds.current.griller ??= newId('griller');
    const r = await data.requestGriller(sessionId, requestIds.current.griller);
    setBusy(false);
    if (!r.ok) return setError(r.reason);
    requestIds.current.griller = null;
    setSheet(null);
    setNote('Griller requested. Your server will confirm it.');
  }

  const sheetShown = sheet === 'call' || (sheet === 'griller' && Boolean(state?.griller));
  useSheetA11y(sheetRef, () => { if (!busy) setSheet(null); }, sheetShown);

  const callOpen = state?.callOpen === true;
  const recent = (state?.requests ?? []).slice(0, 3);

  return (
    <div className="mb-4">
      <div className="flex gap-2">
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() => {
            setError(null);
            if (callOpen) return setNote(STAFF_CALLED);
            setNote(null);
            setSheet('call');
          }}
        >
          <BellRing className="h-4 w-4" aria-hidden="true" />
          Call staff
        </Button>
        {state?.griller ? (
          <Button
            variant="secondary"
            className="flex-1"
            onClick={() => {
              setError(null);
              setNote(null);
              setSheet('griller');
            }}
          >
            <Flame className="h-4 w-4" aria-hidden="true" />
            Add griller
          </Button>
        ) : null}
      </div>
      {note ? (
        <p key={note} role="status" className="motion-item mt-2 text-sm font-semibold">
          {note}
        </p>
      ) : null}
      {recent.length > 0 ? (
        <ul className="mt-2 space-y-2 text-sm text-muted-foreground" aria-label="Your table's requests">
          {recent.map((r) => (
            <li key={`${r.id}|${r.status}`} className="motion-item">
              {serviceLine(r)}
            </li>
          ))}
        </ul>
      ) : null}

      {/* The sheets go to <body>: inside <main> (an animated, stacked layer) they would sit under the bottom tabs and hide their own buttons. */}
      {sheet === 'call' ? createPortal(
        <div
          ref={sheetRef}
          className="motion-backdrop fixed inset-0 z-30 flex items-end bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label="Call staff"
          {...backdropHandlers(() => {
            if (!busy) setSheet(null);
          })}
        >
          <div className="motion-sheet w-full rounded-t-lg border border-border bg-card p-2 text-card-foreground">
            <fieldset className="space-y-2">
              <legend className="px-2 py-2 text-base font-semibold">What do you need?</legend>
              {CALL_REASONS.map((o) => (
                <label key={o.code} className="flex min-h-[44px] items-center gap-2 rounded-md border border-border px-2">
                  <input type="radio" name="reason" checked={reason === o.code} onChange={() => setReason(o.code)} />
                  <span className="text-sm">{o.label}</span>
                </label>
              ))}
            </fieldset>
            {error ? (
              <div className="mt-2">
                <ErrorLine>{error}</ErrorLine>
              </div>
            ) : null}
            <div className="mt-2 flex gap-2">
              <Button variant="ghost" className="flex-1" onClick={() => setSheet(null)} disabled={busy}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={() => void sendCall()} disabled={busy}>
                {busy ? 'Calling...' : 'Call staff'}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}

      {sheet === 'griller' && state?.griller ? createPortal(
        <div
          ref={sheetRef}
          className="motion-backdrop fixed inset-0 z-30 flex items-end bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label="Add griller"
          {...backdropHandlers(() => {
            if (!busy) setSheet(null);
          })}
        >
          <div className="motion-sheet w-full rounded-t-lg border border-border bg-card p-2 text-card-foreground">
            <Card className="border-0 shadow-none">
              <p className="text-base font-semibold">Add a griller to your table?</p>
              <p className="mt-2 text-sm text-muted-foreground">{`${state.griller.name} is ${peso(state.griller.amount)}. Your server checks one is free and set up, then adds it to your bill.`}</p>
              {error ? (
                <div className="mt-2">
                  <ErrorLine>{error}</ErrorLine>
                </div>
              ) : null}
              <div className="mt-4 flex gap-2">
                <Button variant="ghost" className="flex-1" onClick={() => setSheet(null)} disabled={busy}>
                  Cancel
                </Button>
                <Button className="flex-1" onClick={() => void sendGriller()} disabled={busy}>
                  {busy ? 'Asking...' : 'Ask for a griller'}
                </Button>
              </div>
            </Card>
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
