'use client';
/**
 * T-737 S2 - the "Variation of" picker. The old one was a <select> holding every top-level item, so the page loaded the whole catalogue to draw it.
 * This one asks the database: type part of a name or code, the first 20 matches come back (searchVariationParentsAction, debounced by
 * useLookupCheck), pick one. The chosen item rides in a field under `name`, empty = "none, a top-level item".
 *
 * That field is a text input with the `hidden` attribute, NOT type=hidden: EditableRecord's dirty test (Cancel, one-open-record, the `__changed`
 * list a refused save replays) skips type=hidden, and a hidden input's default always follows its value. A text input keeps its own default
 * (the stored parent), so choosing another parent makes the form dirty and form.reset() puts the stored one back.
 */
import { useEffect, useRef, useState } from 'react';
import { useLookupCheck } from '@/components/forms';
import { Input } from '@/components/ui';
import { searchVariationParentsAction } from './actions';

export function VariationParentPicker({
  name,
  id,
  selected,
  kind,
  excludeId,
}: {
  readonly name: string;
  /** The id of the search box, so a field error can point at it. */
  readonly id?: string;
  /** The parent already chosen (an item being edited, a request being approved), with the words to show for it. */
  readonly selected: { readonly id: string; readonly label: string } | null;
  readonly kind?: string;
  readonly excludeId?: string;
}) {
  const [picked, setPicked] = useState(selected);
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Writes the value the form carries and tells the form (a bubbling `input`), as a typed-in field would.
  const choose = (next: { id: string; label: string } | null) => {
    setPicked(next);
    if (field.current) {
      field.current.value = next?.id ?? '';
      field.current.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  // A form's Cancel is form.reset(), which restores plain fields but not React state (EditableRecord): put the stored parent back ourselves.
  useEffect(() => {
    const form = box.current?.closest('form');
    if (!form) return undefined;
    const back = () => {
      setPicked(selected);
      setText('');
    };
    form.addEventListener('reset', back);
    return () => form.removeEventListener('reset', back);
  }, [selected]);
  const typed = text.trim();
  const found = useLookupCheck(searchVariationParentsAction, picked || typed === '' ? null : { q: typed, ...(kind ? { kind } : {}), ...(excludeId ? { excludeId } : {}) });

  return (
    <div ref={box} className="space-y-2">
      <input ref={field} type="text" hidden readOnly tabIndex={-1} name={name} defaultValue={selected?.id ?? ''} />
      {picked ? (
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-field-border px-4 text-sm">
          <span className="min-w-0 break-words">{picked.label}</span>
          <button type="button" onClick={() => choose(null)} className="inline-flex min-h-11 items-center px-2 text-sm font-semibold underline">
            Change
          </button>
        </div>
      ) : (
        <>
          <Input
            id={id}
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault(); // Enter must not save the form it sits in
            }}
            autoComplete="off"
            placeholder="Type a name or code (blank: none, a top-level item)"
            aria-label="Search for the item this is a variation of"
            className="w-full"
          />
          {typed !== '' && found === null && <p className="text-xs text-muted">Searching…</p>}
          {found && found.options.length === 0 && <p className="text-xs text-muted">No top-level item matches “{typed}”.</p>}
          {found && found.options.length > 0 && (
            <ul className="max-h-60 divide-y divide-field-border overflow-y-auto rounded-lg border border-field-border text-sm">
              {found.options.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => {
                      choose({ id: o.id, label: `${o.name} (${o.code})` });
                      setText('');
                    }}
                    className="flex min-h-11 w-full items-center px-4 text-left hover:bg-canvas"
                  >
                    {o.name} ({o.code})
                  </button>
                </li>
              ))}
              {found.more && <li className="px-4 py-2 text-xs text-muted">More match. Keep typing to narrow it.</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
