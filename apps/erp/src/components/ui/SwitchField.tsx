/**
 * SwitchField - T-709 (Ian 2026-12-13: "every on and off switch in the entire app ... red when on and gray when off").
 * The form version of Switch, for a yes/no field inside a form that saves with a button. It IS a native checkbox (visually hidden, role=switch)
 * drawn as the same switch: red track when on, gray when off. Because the checkbox stays in the form, nothing downstream changes: an ON switch
 * submits `<name>=<value>` (default "on") and an OFF one submits nothing, exactly like a ticked / unticked checkbox, so a server action that reads
 * `fd.get(name) === 'on'` or `fd.has(name)` works unchanged, and form.reset(), the dirty check and "keep what I typed" (EditableRecord) all still see it.
 * The look is pure CSS (`peer-checked`), so a reset or a restored value repaints with no state to keep in step. No hooks, so a server page can use it too.
 * `label` is the spoken name; the same words show beside the switch unless `text` replaces them (or is `false`). Clicking the words flips it.
 */
import type { ChangeEvent, ReactNode } from 'react';

export interface SwitchFieldProps {
  readonly name: string;
  readonly label: string;
  /** Visible words beside the switch. Default: the label. `false` shows none. */
  readonly text?: ReactNode | false;
  readonly defaultOn?: boolean;
  /** The value sent while on. Default "on". */
  readonly value?: string;
  readonly disabled?: boolean;
  readonly onChange?: (on: boolean) => void;
  readonly id?: string;
  /** The id of a form elsewhere on the page that this switch belongs to. */
  readonly form?: string;
}

const TRACK =
  'relative inline-block h-6 w-11 shrink-0 rounded-full border border-ink/40 bg-ink/40 transition-colors peer-checked:border-brand peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-ink peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface peer-checked:[&>span]:left-5';

export function SwitchField({ name, label, text, defaultOn = false, value = 'on', disabled = false, onChange, id, form }: SwitchFieldProps) {
  const shown = text === undefined ? label : text;
  return (
    <label className={`relative inline-flex min-h-11 items-center gap-2 text-sm text-ink ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        name={name}
        value={value}
        aria-label={label}
        defaultChecked={defaultOn}
        disabled={disabled}
        {...(id ? { id } : {})}
        {...(form ? { form } : {})}
        {...(onChange ? { onChange: (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.checked) } : {})}
      />
      <span aria-hidden="true" className={TRACK}>
        <span className="absolute left-0.5 top-0.5 rounded-full bg-white shadow transition-all" style={{ height: '1.125rem', width: '1.125rem' }} />
      </span>
      <span aria-hidden="true" className="hidden text-xs font-semibold peer-checked:inline max-sm:!hidden">
        On
      </span>
      <span aria-hidden="true" className="text-xs font-semibold peer-checked:hidden max-sm:!hidden">
        Off
      </span>
      {shown !== false && shown !== null && <span>{shown}</span>}
    </label>
  );
}
