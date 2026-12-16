'use client';

/**
 * InlineCell - the T-674 kit's click-to-edit cell: it shows the value as a 44px button; a click turns it into a box, Enter saves, Escape puts the old value
 * back, and leaving the box with a changed value never saves it (the box stays open and says so); leaving it unchanged just closes. `onSave` returns null when it worked, or the reason in words, which is shown under the box while it
 * stays open so the person can fix it. The caller owns what saving does (a server action); this only owns the typing.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { actionFailureSentence } from '@/lib/action-failure';

export interface InlineCellProps {
  readonly value: string;
  /** Names the cell for a screen reader and the edit box, e.g. "Price of Pork". */
  readonly label: string;
  readonly onSave: (next: string) => Promise<string | null> | string | null;
  readonly numeric?: boolean;
  /** What to show for an empty value (default a dash). */
  readonly emptyWords?: string;
  readonly disabled?: boolean;
}

export function InlineCell({ value, label, onSave, numeric = false, emptyWords = '-', disabled = false }: InlineCellProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errId = useId();
  const [unsaved, setUnsaved] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cell = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  // A disabled input cannot take focus, so after a failed save focus returns only once `busy` has gone back to false.
  useEffect(() => {
    if (editing && !busy && error !== null) input.current?.focus();
  }, [editing, busy, error]);
  // After a save or Escape the box is gone: put focus back on the cell's button.
  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      cell.current?.focus();
    }
  }, [editing]);

  const cancel = (refocus = false) => {
    returnFocus.current = refocus;
    setEditing(false);
    setError(null);
    setUnsaved(false);
    setDraft(value);
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    let result: string | null;
    try {
      result = await onSave(draft);
    } catch (err) {
      result = actionFailureSentence(err);
    }
    setBusy(false);
    if (result === null) {
      returnFocus.current = true;
      setEditing(false);
      setError(null);
      setUnsaved(false);
    } else {
      setError(result);
    }
  };

  if (!editing) {
    return (
      <button
        ref={cell}
        type="button"
        disabled={disabled}
        aria-label={`${label}: ${value === '' ? emptyWords : value}. Edit.`}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
        className={`inline-flex min-h-11 min-w-11 items-center rounded-[8px] px-2 hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50 ${numeric ? 'justify-end tabular-nums' : ''}`}
      >
        {value === '' ? <span className="text-muted">{emptyWords}</span> : value}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-col gap-0.5">
      <input
        ref={input}
        autoFocus
        value={draft}
        disabled={busy}
        inputMode={numeric ? 'decimal' : undefined}
        aria-label={label}
        aria-invalid={error !== null}
        aria-describedby={error !== null ? errId : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          setUnsaved(false);
        }}
        onBlur={() => {
          if (busy || error !== null) return;
          // Never auto-save, never silently throw typing away: a changed draft keeps the box open and says so.
          if (draft !== value) setUnsaved(true);
          else cancel();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel(true);
          }
        }}
        className={`min-h-11 w-full max-w-36 rounded-[12px] border bg-field px-4 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink ${error !== null ? 'border-danger' : 'border-field-border'} ${numeric ? 'text-right tabular-nums' : ''}`}
      />
      {unsaved && error === null && (
        <span role="status" data-inline-unsaved className="text-xs text-warning-ink">
          Not saved — press Enter to save, Esc to cancel
        </span>
      )}
      {error !== null && (
        <span id={errId} role="alert" className="text-xs text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
