'use client';
/**
 * Combobox - T-784. A text box that filters a grouped list and posts the chosen id in a hidden input. Typed words that are not
 * a choice post nothing and fail the box's own validity, so the browser refuses the form. The list is a `popover`: it sits in the
 * top layer, so a dialog's scroll area can never clip it.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Input } from './Input';

export interface ComboboxOption {
  readonly id: string;
  readonly label: string;
  /** What typing matches, any part, any case (default: the label). */
  readonly terms?: readonly string[];
}

export interface ComboboxGroup {
  readonly label?: string;
  readonly options: readonly ComboboxOption[];
}

export interface ComboboxProps {
  /** Name of the hidden input that posts the chosen id. */
  readonly name: string;
  readonly groups: readonly ComboboxGroup[];
  /** The chosen id, '' for none. */
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly id?: string;
  readonly required?: boolean;
  readonly placeholder?: string;
  readonly refusal?: string;
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const MARGIN = 8;
const GAP = 4;
const TALLEST = 320;

const termsOf = (o: ComboboxOption) => o.terms ?? [o.label];

export function Combobox({ name, groups, value, onChange, id, required = false, placeholder, refusal = 'Choose an item from the list.' }: ComboboxProps) {
  const auto = useId();
  const inputId = id ?? `${auto}input`;
  const listId = `${auto}list`;
  const errorId = `${auto}error`;
  const rootRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [flagged, setFlagged] = useState(false);

  const all = groups.flatMap((g) => g.options);
  const selected = all.find((o) => o.id === value);
  const typed = (query ?? '').trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, options: typed ? g.options.filter((o) => termsOf(o).some((t) => t.toLowerCase().includes(typed))) : g.options }))
    .filter((g) => g.options.length > 0);
  const flat = shown.flatMap((g) => g.options);
  const expanded = open && flat.length > 0;
  const current = flat[Math.min(active, flat.length - 1)];
  const unmatched = !value && typed !== '' && (!open || flat.length === 0);
  const wrong = unmatched || (flagged && !value);
  const problem = !value && (required || typed !== '') ? refusal : '';

  const input = () => rootRef.current?.querySelector<HTMLInputElement>('input[role="combobox"]');

  useIsomorphicLayoutEffect(() => {
    input()?.setCustomValidity(problem);
  }, [problem]);

  useIsomorphicLayoutEffect(() => {
    const pop = popRef.current;
    const box = input();
    if (!expanded || !pop || !box) return;
    if (typeof pop.showPopover === 'function') pop.showPopover();
    const place = () => {
      const at = box.getBoundingClientRect();
      // The visual viewport shrinks when a phone keyboard is up.
      const top = window.visualViewport?.offsetTop ?? 0;
      const bottom = top + (window.visualViewport?.height ?? window.innerHeight);
      const below = bottom - at.bottom - GAP - MARGIN;
      const above = at.top - top - GAP - MARGIN;
      const up = below < Math.min(pop.scrollHeight, TALLEST) && above > below;
      pop.style.width = `${at.width}px`;
      pop.style.left = `${at.left}px`;
      pop.style.maxHeight = `${Math.max(0, Math.min(up ? above : below, TALLEST))}px`;
      pop.style.top = `${up ? at.top - GAP - pop.offsetHeight : at.bottom + GAP}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
      if (typeof pop.hidePopover === 'function') pop.hidePopover();
    };
  }, [expanded, typed]);

  useEffect(() => {
    if (expanded && current) document.getElementById(`${listId}-${current.id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, current, listId]);

  function show() {
    if (open) return;
    setActive(Math.max(0, flat.findIndex((o) => o.id === value)));
    setOpen(true);
  }

  function pick(option: ComboboxOption) {
    setQuery(null);
    setOpen(false);
    setFlagged(false);
    input()?.setCustomValidity('');
    if (option.id !== value) onChange(option.id);
  }

  function leave() {
    setOpen(false);
    if (!typed) return setQuery(null);
    if (value) return;
    const exact = all.find((o) => [o.label, ...termsOf(o)].some((t) => t.toLowerCase() === typed));
    if (exact) pick(exact);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (flat.length > 0) setActive((a) => (Math.min(a, flat.length - 1) + step + flat.length) % flat.length);
    } else if (e.key === 'Enter' && open) {
      e.preventDefault();
      if (current) pick(current);
    } else if (e.key === 'Escape' && expanded) {
      // Or the dialog around the form would close with the list.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="min-w-0">
      <input type="hidden" name={name} value={value} />
      <Input
        id={inputId}
        type="text"
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && current ? `${listId}-${current.id}` : undefined}
        aria-describedby={wrong ? errorId : undefined}
        autoComplete="off"
        placeholder={placeholder}
        invalid={wrong}
        className="w-full"
        value={query ?? selected?.label ?? ''}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
          if (value) onChange('');
        }}
        onFocus={(e) => {
          e.target.select();
          show();
        }}
        onClick={show}
        onBlur={leave}
        onKeyDown={onKeyDown}
        onInvalid={() => setFlagged(true)}
      />
      {wrong ? (
        <p id={errorId} role="alert" className="mt-2 text-xs text-danger">
          {refusal}
        </p>
      ) : null}
      <div
        ref={popRef}
        popover="manual"
        hidden={!expanded}
        data-combobox-pop
        className="erp-keep-border fixed bottom-auto right-auto z-50 m-0 overflow-y-auto overscroll-contain rounded-[12px] border border-surface-border bg-surface p-0 text-sm text-ink shadow-md"
        // Keeps focus in the text box while the list is tapped or its scrollbar dragged.
        onMouseDown={(e) => e.preventDefault()}
      >
        <div id={listId} role="listbox" aria-label="Choices">
          {shown.map((group, g) => (
            <div key={group.label ?? g} role="group" aria-labelledby={group.label ? `${listId}-g${g}` : undefined}>
              {group.label ? (
                <div id={`${listId}-g${g}`} role="presentation" className="px-4 py-2 text-xs font-semibold text-muted">
                  {group.label}
                </div>
              ) : null}
              {group.options.map((o) => (
                <div
                  key={o.id}
                  id={`${listId}-${o.id}`}
                  role="option"
                  aria-selected={o.id === current?.id}
                  data-value={o.id}
                  className="flex min-h-11 cursor-pointer items-center px-4 py-2 aria-selected:bg-canvas md:min-h-8"
                  onClick={(e) => {
                    // A wrapping <label> would otherwise send the click back to the box and reopen the list.
                    e.preventDefault();
                    pick(o);
                  }}
                >
                  {o.label}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
