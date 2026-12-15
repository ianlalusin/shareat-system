'use client';

/**
 * T-727 rule 4 - the griller confirm. Ian, 15 Dec 2026: "on add griller, add a confirm modal that confirms the griller is available and set before adding the line on the bill."
 *
 * ONE reusable modal. The POS charge sheet opens it when staff pick the org's griller charge (`charge_options.is_griller`); C4 opens the same one when staff answer a diner's
 * "Add griller" request. It is a staff CHECK, not a rule: the add goes through the existing charge action unchanged, so there is no new capability and no new server path.
 * Confirm adds exactly one griller (the caller's `onConfirm`); Cancel adds nothing.
 */
import { Dialog } from '@/components/ui';
import { peso } from '@/lib/format';

// Plain literals: the touch-target census reads them.
const PRIMARY = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const SECONDARY = 'min-h-12 w-full inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export function GrillerConfirm({
  tableLabel,
  amount,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  /** The table's label ("Stand 5", "Garden 1"); null for a take-out order. */
  tableLabel: string | null;
  /** The griller charge's amount, a decimal string ("150.00"). */
  amount: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open
      onClose={onCancel}
      title={tableLabel ? `Add a griller to ${tableLabel}?` : 'Add a griller?'}
      description="Check a griller is free and set up at the table first."
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" data-griller-confirm className={PRIMARY} disabled={busy} aria-disabled={busy} onClick={onConfirm}>
            {busy ? 'Saving…' : `Griller is set, add ${peso(amount)}`}
          </button>
          <button type="button" data-erp-size="free" data-griller-cancel className={SECONDARY} disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      }
    >
      <p className="text-base font-semibold tabular-nums">{peso(amount)}</p>
    </Dialog>
  );
}
