'use client';

import type { KeyboardEvent } from 'react';
import type { DraftRow } from './draft-row';

/** Enter moves to the next shown box of the same column. */
function toNext(e: KeyboardEvent<HTMLInputElement>): void {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const here = e.currentTarget;
  const column = here.dataset.countBox;
  const boxes = [...document.querySelectorAll<HTMLInputElement>(`input[data-count-box="${column}"]`)].filter((b) => !b.closest('[hidden]'));
  const next = boxes[boxes.indexOf(here) + 1];
  if (next) next.focus();
  else here.blur();
}

/**
 * The one number box of both count screens. `type="text"` on purpose: a number input reports '' for anything it cannot read, and a
 * blank here deletes the draft line.
 */
export function CountBox({
  row,
  index,
  value,
  column,
  label,
  readOnly,
  invalid,
}: {
  readonly row: DraftRow;
  readonly index: number;
  readonly value: string;
  readonly column: 'quantity' | 'cost';
  readonly label: string;
  readonly readOnly: boolean;
  readonly invalid: boolean;
}) {
  return (
    <span className="w-20 shrink-0">
      <input
        type="text"
        inputMode="decimal"
        enterKeyHint="next"
        autoComplete="off"
        data-count-box={column}
        aria-label={label}
        aria-invalid={invalid || undefined}
        placeholder={column === 'cost' ? 'Cost' : 'Qty'}
        value={value}
        readOnly={readOnly}
        onChange={(e) => row.type(index, e.target.value)}
        onBlur={() => row.leave()}
        onKeyDown={toNext}
        className="min-h-11 w-full rounded-[10px] border border-field-border bg-field px-2 text-right text-sm tabular-nums read-only:opacity-70 aria-[invalid]:border-danger"
      />
    </span>
  );
}
