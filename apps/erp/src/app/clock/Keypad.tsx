'use client';
/**
 * The clock tablet's keypad and the Employee ID + PIN pad (T-761), in a module of their own so the countdown behaviour can be tested on its own. Nothing here may import the server (the clock is client-only).
 * T-761 (C3): after a wrong try the pad is disabled for the server's short wait and says how long is left; the server refuses a try inside it anyway.
 */
import { useState } from 'react';
import { Banner, Button } from '@/components/ui';
import { useWaitSeconds, waitLabel } from '../../lib/pin-wait';

export function Keypad({
  title,
  hint,
  error,
  busy,
  onComplete,
  onCancel,
  length = 6,
  okLabel,
  cancelLabel = 'Cancel',
  waitUntil = null,
}: {
  title: string;
  hint: string;
  error: string | null;
  busy: boolean;
  onComplete: (code: string) => void;
  onCancel?: () => void;
  /** How many digits fill the pad (the PIN is six; the Employee ID is up to three). */
  length?: number;
  /** Set for a pad that is not complete at a fixed length (the Employee ID): the person taps this to finish. */
  okLabel?: string;
  cancelLabel?: string;
  /** T-761 (C3): a Date.now() value until which the pad is disabled (the short wait after a wrong try). */
  waitUntil?: number | null;
}) {
  const [digits, setDigits] = useState('');
  const waiting = useWaitSeconds(waitUntil);
  // A pad that is waiting is disabled exactly like a busy one.
  const locked = busy || waiting > 0;
  const press = (d: string) => {
    if (locked || digits.length >= length) return;
    const next = digits + d;
    setDigits(next);
    if (!okLabel && next.length === length) {
      onComplete(next);
      setDigits('');
    }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const key = 'min-h-16 rounded-xl border border-field-border bg-field text-2xl font-semibold text-ink active:bg-neutral-200 disabled:opacity-50 dark:active:bg-neutral-700';
  return (
    <div className="mx-auto w-full max-w-sm space-y-4">
      <div className="text-center">
        <p className="text-xl font-semibold">{title}</p>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{hint}</p>
      </div>
      <div className="flex justify-center gap-4" role="img" aria-label={`${digits.length} of ${length} digits typed`}>
        {Array.from({ length }, (_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full border-2 ${i < digits.length ? 'border-ink bg-ink' : 'border-neutral-400'}`} />
        ))}
      </div>
      {error && <Banner full tone="error">{error}</Banner>}
      {waiting > 0 && (
        <p role="status" className="text-center text-base font-semibold tabular-nums">
          {waitLabel(waiting)}
        </p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button key={k} type="button" disabled={locked} onClick={() => press(k)} className={key}>
            {k}
          </button>
        ))}
        <button type="button" disabled={locked || digits.length === 0} onClick={() => setDigits('')} className={`${key} text-base`}>
          Clear
        </button>
        <button type="button" disabled={locked} onClick={() => press('0')} className={key}>
          0
        </button>
        <button type="button" disabled={locked || digits.length === 0} onClick={() => setDigits((d) => d.slice(0, -1))} className={`${key} text-base`}>
          Delete
        </button>
      </div>
      {okLabel && (
        <Button
          type="button"
          variant="primary"
          icon={null}
          disabled={locked || digits.length === 0}
          onClick={() => {
            onComplete(digits);
            setDigits('');
          }}
          className="min-h-14 w-full justify-center text-base"
        >
          {okLabel}
        </Button>
      )}
      {onCancel && (
        <Button type="button" variant="secondary" onClick={onCancel} className="min-h-12 w-full justify-center">
          {cancelLabel}
        </Button>
      )}
    </div>
  );
}

/** T-761: the Employee ID, then the PIN. Calls `onComplete(employeeId, pin)` once, with both. Used for the person clocking in AND for a manager's override or enrolment. */
export function IdPinPad({
  title,
  idHint,
  pinHint,
  error,
  busy,
  onComplete,
  onCancel,
  waitUntil = null,
}: {
  title: string;
  idHint: string;
  pinHint: string;
  error: string | null;
  busy: boolean;
  onComplete: (employeeId: string, pin: string) => void;
  onCancel?: () => void;
  waitUntil?: number | null;
}) {
  const [id, setId] = useState<string | null>(null);
  if (id === null) {
    return <Keypad title={title} hint={idHint} error={error} busy={busy} length={3} okLabel="OK" onComplete={setId} waitUntil={waitUntil} {...(onCancel ? { onCancel } : {})} />;
  }
  return <Keypad title={title} hint={pinHint} error={null} busy={busy} waitUntil={waitUntil} onComplete={(pin) => { setId(null); onComplete(id, pin); }} onCancel={() => setId(null)} cancelLabel="Back" />;
}

