'use client';

/**
 * EditDialog - the T-674 kit's edit window: a header, an attention box (what still needs fixing, in words), the body, and a footer that stays in view with
 * Cancel and Save. The body is a form, so Enter in a field saves. The caller owns the save; a refusal comes back as `error` and shows beside the buttons.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { actionFailureSentence } from '@/lib/action-failure';
import { Button } from './Button';
import { Dialog, type DialogSize } from './Dialog';

export interface EditDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly description?: string;
  /** Things that still need fixing, one short sentence each. Empty or missing = no box. */
  readonly attention?: readonly string[];
  readonly onSave: () => void | Promise<void>;
  readonly saving?: boolean;
  /** Why the last save was refused, in words. */
  readonly error?: string | null;
  readonly saveLabel?: string;
  readonly size?: DialogSize;
  readonly children?: ReactNode;
}

export function EditDialog({ open, onClose, title, description, attention = [], onSave, saving = false, error = null, saveLabel = 'Save', size = 'md', children }: EditDialogProps) {
  const formId = useId();
  const inFlight = useRef(false);
  const [thrown, setThrown] = useState<string | null>(null);
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setThrown(null);
    try {
      await onSave();
    } catch (err) {
      setThrown(actionFailureSentence(err));
    } finally {
      inFlight.current = false;
    }
  };
  const shownError = error ?? thrown;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      size={size}
      footer={
        <div data-edit-footer className="erp-keep-border sticky bottom-0 flex w-full flex-wrap items-center justify-end gap-2 border-t border-surface-border bg-surface px-4 py-2">
          {shownError && (
            <p role="alert" className="mr-auto text-sm text-danger">
              {shownError}
            </p>
          )}
          <Button type="button" variant="secondary" icon={null} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" icon={null} disabled={saving}>
            {saving ? 'Saving...' : saveLabel}
          </Button>
        </div>
      }
    >
      {attention.length > 0 && (
        <div data-edit-attention role="note" className="mb-4 rounded-[12px] bg-warning-soft px-4 py-2 text-sm text-warning-ink">
          <p className="font-semibold">{attention.length === 1 ? 'This needs fixing:' : 'These need fixing:'}</p>
          <ul className="list-disc pl-4">
            {attention.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        {children}
      </form>
    </Dialog>
  );
}
