'use client';
/**
 * ConfirmDestructive - the one danger button for destructive actions (T-412).
 * docs/tasks/412-confirm-destructive-tiers.md "UI".
 *
 * Rendered INSIDE the existing `<form action={...}>`, replacing its danger `<Button>`. The first button only opens a MODAL (T-740 R3: the
 * house Dialog, so focus moves in, Tab is trapped, Escape closes and focus returns to the button; no panel grows the table cell). The
 * modal says what will happen and asks for the confirmation, then the real submit button sends the form. Tiers:
 *   'retype'    - the person types the record's name (field `confirmName`); the submit is disabled until it matches, which is a
 *                 convenience only: the SERVER compares with the name it loads from the database.
 *   'admin-pin' - an administrator types THEIR OWN 6-digit PIN (field `adminPin`); the SERVER re-verifies it.
 *   'confirm'   - T-589 B3d: a plain extra click for an action that is reversible or only posts (retire, withdraw an unposted
 *                 day, run depreciation). No field is typed and the server asks for nothing more than it did before.
 * `reason` (T-740 R2): the Reason box lives in the modal, posted under the name the server already reads; the submit stays off until
 * it passes its rule. The page shows only the button. The browser never decides anything: no flag leaves this component except the typed text.
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { checkField, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { CheckContext } from '@/components/forms/context';
import { Dialog } from './Dialog';
import { DialogActions } from './DialogActions';
import { Field } from './FormGrid';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Button } from './Button';
import { Input } from './Input';
import { retypeMatches } from '@/lib/retype';

export interface ConfirmDestructiveProps {
  readonly tier: 'retype' | 'admin-pin' | 'confirm';
  /** The real submit button's words, e.g. "Void expense". */
  readonly label: string;
  /** What will happen, in plain words. */
  readonly consequence: string;
  /** Required for 'retype': the record's name, shown in the prompt (the server loads its own copy to compare). */
  readonly expectedName?: string;
  /** The first button is a plain secondary button, not a red one. Only that trigger: the confirm step keeps its danger look. */
  readonly quiet?: boolean;
  /** Ian 16 Dec: the first button's words when `label` is too long for a table cell (one or two words, e.g. "Void"); `label` becomes its hover title and accessible name, and still names the confirm step. */
  readonly shortLabel?: string;
  /** @deprecated No-op: the red trigger always shows its words (a lone red icon says nothing). */
  readonly showLabel?: boolean;
  /** The first button's accessible name when several share one label (WCAG 2.5.3: it must contain the visible label). Not used by `toggle`, which has its own name. */
  readonly name?: string;
  /** T-647: the first button is an ON switch (role=switch, name `name`, drawn `face`): one tap opens this confirm panel, nothing in between. */
  readonly toggle?: { readonly name: string; readonly face: ReactNode; readonly className: string };
  /** T-740 R2: ask for a reason inside the confirm modal. `rule` is the field's rule (its name is the posted field); `label` defaults to "Reason". */
  readonly reason?: { readonly rule: FieldRule; readonly label?: string };
}

export function ConfirmDestructive({ tier, label, consequence, expectedName, quiet, shortLabel, name, toggle, reason }: ConfirmDestructiveProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [pin, setPin] = useState('');
  const [why, setWhy] = useState('');
  // T-740 R4: with a reason in the modal, the form's own "To void, ..." line must not print beside the button in the row; the modal's band prints it.
  const body = useRef<HTMLDivElement>(null);
  // Focus moves in: the first box (the Dialog is already showing by now), else the browser's pick.
  useEffect(() => {
    if (open) body.current?.querySelector('input')?.focus();
  }, [open]);
  const registerBand = useContext(CheckContext)?.registerBand;
  const hasReason = reason !== undefined;
  const reasonAttrs = reason ? nativeAttrs(reason.rule) : undefined;
  useEffect(() => (hasReason ? registerBand?.() : undefined), [hasReason, registerBand]);

  const opener = toggle ? (
    <Button type="button" variant="ghost" icon={null} role="switch" aria-checked={true} aria-label={toggle.name} className={toggle.className} onClick={() => setOpen(true)}>
      {toggle.face}
    </Button>
  ) : quiet ? (
    <Button type="button" variant="secondary" icon={null} aria-label={name ?? (shortLabel ? label : undefined)} title={shortLabel ? label : undefined} onClick={() => setOpen(true)}>
      {shortLabel ?? label}
    </Button>
  ) : (
    <Button type="button" variant="danger" icon={null} aria-label={name ?? (shortLabel ? label : undefined)} title={shortLabel ? label : undefined} onClick={() => setOpen(true)}>
      {shortLabel ?? label}
    </Button>
  );
  if (!open) return opener;

  const ready =
    (tier === 'confirm' ? true : tier === 'retype' ? retypeMatches(typed, expectedName ?? '') : /^\d{6}$/.test(pin)) && (!reason || checkField(reason.rule, why).ok);
  return (
    <>
      {opener}
      <Dialog open onClose={() => setOpen(false)} title={label} size="sm">
        <div ref={body} className="flex flex-col gap-2 whitespace-normal text-left">
          <p className="text-sm text-ink">{consequence}</p>
          {reason ? (
            <Field label={reason.label ?? 'Reason'} rule={reason.rule} span="full">
              <Input {...reasonAttrs} value={why} onChange={(e) => setWhy(e.target.value)} autoComplete="off" />
            </Field>
          ) : null}
          {tier === 'confirm' ? null : tier === 'retype' ? (
            <label className="flex flex-col gap-1 text-sm text-ink">
              <span>
                Type <strong>{expectedName}</strong> to confirm
              </span>
              <Input name="confirmName" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </label>
          ) : (
            <label className="flex flex-col gap-1 text-sm text-ink">
              <span>Administrator PIN</span>
              <Input
                name="adminPin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
            </label>
          )}
        </div>
        {/* T-691 S3, ACTION ROW: the way out sits on the left, the confirming button rightmost. DialogActions pins it and prints the form's "To void, ..." line above it. */}
        <DialogActions>
          {/* Closes through the dialog itself, so the browser puts focus back on the button that opened it. */}
          <Button type="button" variant="ghost" icon={null} onClick={(e) => e.currentTarget.closest('dialog')?.close()}>
            Cancel
          </Button>
          {/* T-663 R9: the confirming press disables itself and says it is working until the action answers. */}
          <SubmitButton variant={tier === 'confirm' && quiet ? 'primary' : 'danger'} icon={null} disabled={!ready} pendingLabel="Working…">
            {label}
          </SubmitButton>
        </DialogActions>
      </Dialog>
    </>
  );
}
