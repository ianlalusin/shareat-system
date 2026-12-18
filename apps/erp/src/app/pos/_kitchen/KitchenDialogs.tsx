'use client';

/**
 * T-668 - the Kitchen tab's two dialogs. Presentational: each confirm leaves as a callback that answers a sentence to show (a refusal) or null (done).
 *   ServeQtyDialog   - "how many went out?": default = all that is left, a - / + stepper held between 1 and what is left, quick "1" and "All (n)", confirm "Serve".
 *   CancelLineDialog - reason (the till's list; "Other" is typed) and "This takes it off the bill". When the store asks a manager PIN for a line cancel and the kitchen
 *                      did not send one, the dialog shows the PIN box and asks again (`needsPin`).
 */
import { useState } from 'react';
import { Dialog } from '@/components/ui';
import { nativeAttrs, STAFF_PIN_RULES } from '@shareat/domain/field-rules';
import { CANCEL_REASON_MAX, CANCEL_REASON_MIN } from '../_orders/payloads';
import { PIN_LABEL } from '../_shell/line-approval';
import { clampServeQty } from './cards';

const FIELD = 'min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const PIN_ATTRS = nativeAttrs(STAFF_PIN_RULES.pin);
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const STEP = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-bold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:text-muted disabled:cursor-not-allowed';
const QUICK = 'min-h-12 inline-flex items-center justify-center rounded-full border px-5 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const REASON = 'min-h-12 w-full inline-flex items-center justify-start rounded-2xl border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const CHOSEN = 'border-transparent bg-brand text-white';
const IDLE = 'border-surface-border bg-surface text-ink hover:bg-canvas';

export function ServeQtyDialog({ name, left, onClose, onConfirm }: { name: string; left: number; onClose: () => void; onConfirm: (qty: number) => void }) {
  const [qty, setQty] = useState(() => clampServeQty(left, left));
  return (
    <Dialog
      open
      onClose={onClose}
      title="How many went out?"
      description={`${left} ${name} still to serve`}
      size="sm"
      footer={
        <button type="button" data-erp-size="free" className={SEND} onClick={() => onConfirm(qty)}>
          Serve
        </button>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-center gap-4">
          <button type="button" data-erp-size="free" className={STEP} aria-label="One less" disabled={qty <= 1} aria-disabled={qty <= 1} onClick={() => setQty((q) => clampServeQty(q - 1, left))}>
            −
          </button>
          <output aria-live="polite" aria-label="Number served" className="min-w-12 text-center text-3xl font-bold tabular-nums">{qty}</output>
          <button type="button" data-erp-size="free" className={STEP} aria-label="One more" disabled={qty >= left} aria-disabled={qty >= left} onClick={() => setQty((q) => clampServeQty(q + 1, left))}>
            +
          </button>
        </div>
        <div className="flex items-center justify-center gap-3">
          <button type="button" data-erp-size="free" aria-pressed={qty === 1} className={`${QUICK} ${qty === 1 ? CHOSEN : IDLE}`} onClick={() => setQty(1)}>
            1
          </button>
          <button type="button" data-erp-size="free" aria-pressed={qty === left} className={`${QUICK} ${qty === left ? CHOSEN : IDLE}`} onClick={() => setQty(left)}>
            {`All (${left})`}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function CancelLineDialog({ name, left, reasons, needsPin, onClose, onConfirm }: { name: string; left: number; /** The company's kitchen-cancel reasons, "Other" last (`reasonsOf`). */ reasons: readonly string[]; /** Set after the store refused a cancel without a manager PIN. */ needsPin: boolean; onClose: () => void; onConfirm: (reason: string, pin: string) => Promise<string | null> }) {
  const [pick, setPick] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = pick === 'Other' ? other.trim() : pick;
  const ready = reason !== null && reason.length >= CANCEL_REASON_MIN && !(needsPin && pin === '');
  const confirm = async () => {
    if (!reason) return;
    setBusy(true);
    const message = await onConfirm(reason, needsPin ? pin : '');
    setBusy(false);
    if (message) setError(message);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Cancel this line?"
      description={`${left} ${name} not served yet. This takes it off the bill.`}
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={confirm}>
            Cancel it
          </button>
        </div>
      }
    >
      <div className="space-y-2" role="group" aria-label="Reason">
        {reasons.map((r) => (
          <button key={r} type="button" data-erp-size="free" aria-pressed={pick === r} className={`${REASON} ${pick === r ? CHOSEN : IDLE}`} onClick={() => setPick(r)}>
            {r}
          </button>
        ))}
        {pick === 'Other' ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Reason</span>
            <input type="text" data-erp-size="free" className={FIELD} value={other} onChange={(e) => setOther(e.target.value.slice(0, CANCEL_REASON_MAX))} />
          </label>
        ) : null}
        {needsPin ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">{PIN_LABEL}</span>
            <input {...PIN_ATTRS} type="password" autoComplete="off" data-erp-size="free" className={FIELD} value={pin} onChange={(e) => setPin(e.target.value.slice(0, 12))} />
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}
