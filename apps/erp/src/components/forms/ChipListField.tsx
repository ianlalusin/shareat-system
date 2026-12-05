'use client';
/**
 * T-689 S1 - ChipListField: a list that belongs to a record, edited inside the record's ONE form.
 *
 * Existing entries are chips with an "x"; typing in the box and pressing Enter (or "Add") makes a chip. Removing is only staged: the
 * form carries the result in hidden inputs and nothing changes until Save. Cancel (the form's `reset`) goes back to the stored list.
 *
 *   `<name>Keep`   one per stored entry still wanted (its id)
 *   `<name>Add`    one per new entry
 *   `<name>Sent`   present whenever the list is on the form (so a list left out is never read as "remove everything")
 *   `<name>Draft`  the visible box (a name typed but not yet turned into a chip is still read by the server)
 *
 * Put it inside `EditableRecord`: its Cancel is `form.reset()`, which this listens for. The draft box is an ordinary uncontrolled
 * input, so the record's typed-keep refills it; the chips are refilled from `restoredKeep` / `restoredAdd`.
 */
import { useEffect, useReducer, useRef } from 'react';
import { chipListReducer, initialChipList, type Chip } from './chip-list';

export interface ChipListFieldProps {
  /** Base name of the form fields (`alias` -> aliasKeep, aliasAdd, aliasSent, aliasDraft). */
  name: string;
  /** The id of the draft box: what a refusal's `field` points at. */
  inputId: string;
  label: string;
  placeholder?: string;
  stored: readonly Chip[];
  restoredKeep?: readonly string[] | undefined;
  restoredAdd?: readonly string[] | undefined;
}

// Single string literals (no template or `+`): the touch-target census resolves only literal initializers.
const CHIP = 'inline-flex min-h-11 items-center gap-1 rounded-full border border-field-border bg-field pl-3 pr-1 text-sm text-ink';
const CHIP_X = 'inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-full text-base text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const DRAFT = 'block w-full rounded-[12px] border border-field-border bg-field px-3 py-2 min-h-11 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink aria-[invalid=true]:border-2 aria-[invalid=true]:border-danger';
const ADD_BTN = 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-surface-border bg-transparent px-4 text-sm text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export function ChipListField({ name, inputId, label, placeholder, stored, restoredKeep, restoredAdd }: ChipListFieldProps) {
  const [state, dispatch] = useReducer(chipListReducer, undefined, () => initialChipList(stored, restoredKeep, restoredAdd));
  const draft = useRef<HTMLInputElement>(null);
  const storedRef = useRef(stored);
  storedRef.current = stored;

  // Cancel, and the registry closing this record, are a form reset: back to the stored list. (`reset` fires before the controls change.)
  useEffect(() => {
    const form = draft.current?.form;
    if (!form) return;
    const onReset = () => dispatch({ type: 'reset', stored: storedRef.current });
    form.addEventListener('reset', onReset);
    return () => form.removeEventListener('reset', onReset);
  }, []);

  const addDraft = () => {
    const input = draft.current;
    if (!input) return;
    dispatch({ type: 'add', text: input.value });
    input.value = '';
    input.focus();
  };

  return (
    <div className="space-y-2">
      <label htmlFor={inputId} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {state.keep.length + state.added.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label={`${label}, current`}>
          {state.keep.map((c) => (
            <li key={c.id} className={CHIP}>
              <span>{c.text}</span>
              <button type="button" className={CHIP_X} aria-label={`Remove ${c.text}`} onClick={() => dispatch({ type: 'remove', id: c.id })}>
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
          {state.added.map((t) => (
            <li key={`new-${t}`} className={CHIP}>
              <span>{t}</span>
              <span className="text-xs text-muted">(new)</span>
              <button type="button" className={CHIP_X} aria-label={`Remove ${t}`} onClick={() => dispatch({ type: 'removeAdded', text: t })}>
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">None yet.</p>
      )}
      <input type="hidden" name={`${name}Sent`} value="1" />
      {state.keep.map((c) => (
        <input key={`k-${c.id}`} type="hidden" name={`${name}Keep`} value={c.id} />
      ))}
      {state.added.map((t) => (
        <input key={`a-${t}`} type="hidden" name={`${name}Add`} value={t} />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={draft}
          id={inputId}
          name={`${name}Draft`}
          type="text"
          defaultValue=""
          placeholder={placeholder}
          autoComplete="off"
          className={`${DRAFT} sm:min-w-48 sm:flex-1`}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault(); // Enter adds a chip; it must not save the whole record
            addDraft();
          }}
        />
        <button type="button" className={ADD_BTN} onClick={addDraft}>
          Add
        </button>
      </div>
    </div>
  );
}
