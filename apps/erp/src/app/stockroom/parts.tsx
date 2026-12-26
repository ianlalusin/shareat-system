'use client';

/** T-785 S4: the parts In and Out share: item search, a quantity row, the confirm window and the request id. */
import { useCallback, useRef } from 'react';
import { Button, Combobox, Dialog, DialogActions, Field, FormGrid, Input } from '@/components/ui';

/** One hand, a dim room: everything that is tapped is at least 48px. */
export const BIG = 'min-h-12 justify-center text-base';

export interface TypedLine {
  readonly itemId: string;
  readonly name: string;
  readonly unit: string;
  readonly quantity: string;
}

/** The same thing sent again keeps its id, so a lost reply records once. `sent` forgets it after an answer. */
export function useRequestId() {
  const last = useRef<{ key: string; id: string } | null>(null);
  const idFor = useCallback((key: string) => {
    if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
    return last.current.id;
  }, []);
  const sent = useCallback(() => {
    last.current = null;
  }, []);
  return { idFor, sent };
}

export function AddItem({ options, onAdd }: { options: readonly { id: string; label: string }[]; onAdd: (itemId: string) => void }) {
  return (
    <div className="[&_[role=option]]:min-h-12 [&_input]:min-h-12 [&_input]:text-base">
      <FormGrid>
        <Field label="Add item" size="L">
          <Combobox name="addItem" groups={[{ options: [...options] }]} value="" placeholder="Type a name" onChange={(id) => id && onAdd(id)} />
        </Field>
      </FormGrid>
    </div>
  );
}

/** A name, an empty number box and its unit. `value` null draws no box. `children` are what is said about this item. */
export function CountRow({ itemId, name, unit, value, onChange, children }: { itemId: string; name: string; unit: string; value: string | null; onChange: (value: string) => void; children?: React.ReactNode }) {
  return (
    <li data-line={name} className="space-y-2 rounded-lg border border-surface-border p-2">
      <label className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-base font-medium">{name}</span>
        {value === null ? null : (
          <span className="flex shrink-0 basis-2/5 items-center gap-2">
            <Input
              id={`count-${itemId}`}
              aria-label={`${name}, ${unit}`}
              inputMode="decimal"
              autoComplete="off"
              enterKeyHint="next"
              className="min-h-12 min-w-0 text-right text-lg tabular-nums"
              value={value}
              onChange={(e) => onChange(e.target.value)}
            />
          </span>
        )}
        <span className="shrink-0 text-sm text-muted">{unit}</span>
      </label>
      {children}
    </li>
  );
}

export function ConfirmWindow({ open, title, note, lines, busy, onCancel, onConfirm }: { open: boolean; title: string; note?: string; lines: readonly TypedLine[]; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog open={open} onClose={onCancel} title={title} size="sm">
      {note ? <p className="text-base font-semibold">{note}</p> : null}
      <ul className="space-y-2">
        {lines.map((l) => (
          <li key={l.itemId} className="flex justify-between gap-4 text-base">
            <span className="min-w-0">{l.name}</span>
            <span className="shrink-0 font-semibold tabular-nums">
              {l.quantity} {l.unit}
            </span>
          </li>
        ))}
      </ul>
      <DialogActions>
        <Button variant="secondary" icon={null} className={BIG} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" icon={null} className={BIG} disabled={busy} onClick={onConfirm}>
          Confirm
        </Button>
      </DialogActions>
    </Dialog>
  );
}
