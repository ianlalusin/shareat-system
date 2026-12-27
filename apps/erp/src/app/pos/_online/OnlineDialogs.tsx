'use client';

/** T-778 WO-7a - the two dialogs of the Online tab: the wallet confirmation and the reason for Reject, Cancel or Take back. */
import { useState } from 'react';
import { nativeAttrs, POS_PAYMENT_REFERENCE_RULES, POS_REASON_RULES, checkAll } from '@shareat/domain/field-rules';
import { Dialog } from '@/components/ui';

const FIELD = 'min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const CHOICE = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const SUBMIT = 'min-h-12 inline-flex w-full items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';

/** `onSubmit` answers the server's refusal, or null when it went through (the dialog then closes). */
function useSubmit(onSubmit: () => Promise<string | null>, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    const message = await onSubmit();
    setBusy(false);
    if (message) setError(message);
    else onClose();
  };
  return { busy, error, submit, close: () => (busy ? undefined : onClose()) };
}

export function ConfirmPaymentDialog({ total, tenders, onClose, onConfirm }: {
  total: string;
  tenders: readonly { id: string; name: string }[];
  onClose: () => void;
  onConfirm: (v: { reference: string; tenderId: string }) => Promise<string | null>;
}) {
  const [checked, setChecked] = useState(false);
  const [reference, setReference] = useState('');
  const [tenderId, setTenderId] = useState(tenders.length === 1 ? tenders[0]!.id : '');
  const { busy, error, submit, close } = useSubmit(() => onConfirm({ reference: reference.trim(), tenderId }), onClose);
  const ready = checked && tenderId !== '' && checkAll(POS_PAYMENT_REFERENCE_RULES, { referenceNo: reference.trim() }).ok;
  return (
    <Dialog
      open
      onClose={close}
      title="Confirm payment"
      description={`The order is ${total}.`}
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SUBMIT} disabled={!ready || busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Confirm'}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Payment type">
          {tenders.map((t) => (
            <button key={t.id} type="button" data-erp-size="free" aria-pressed={tenderId === t.id} className={`${CHOICE} ${tenderId === t.id ? 'border-ink bg-ink text-canvas' : 'border-surface-border bg-surface text-ink'}`} onClick={() => setTenderId(t.id)}>
              {t.name}
            </button>
          ))}
          {tenders.length === 0 ? <p className="text-sm text-muted">This store has no wallet payment type on this tablet.</p> : null}
        </div>
        <label className="block space-y-2 text-sm font-semibold text-muted">
          <span className="block">Reference number</span>
          <input className={FIELD} {...nativeAttrs(POS_PAYMENT_REFERENCE_RULES.referenceNo)} autoComplete="off" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <label className="flex min-h-12 items-center gap-2 text-base text-ink">
          <input type="checkbox" className="h-6 w-6" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          I checked the wallet app
        </label>
      </div>
    </Dialog>
  );
}

export function ReasonDialog({ title, confirmLabel, onClose, onConfirm }: { title: string; confirmLabel: string; onClose: () => void; onConfirm: (reason: string) => Promise<string | null> }) {
  const [reason, setReason] = useState('');
  const { busy, error, submit, close } = useSubmit(() => onConfirm(reason.trim()), onClose);
  const ready = checkAll(POS_REASON_RULES, { reason: reason.trim() }).ok;
  return (
    <Dialog
      open
      onClose={close}
      title={title}
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SUBMIT} disabled={!ready || busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : confirmLabel}
          </button>
        </div>
      }
    >
      <label className="block space-y-2 text-sm font-semibold text-muted">
        <span className="block">Reason</span>
        <input className={FIELD} {...nativeAttrs(POS_REASON_RULES.reason)} autoComplete="off" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Dialog>
  );
}
