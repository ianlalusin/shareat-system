'use client';

/**
 * T-811 S1 — client date input for `Input type="date"`.
 * Displays and accepts `mm/dd/yyyy` (single digits filled in on blur/Enter), while sending and
 * reporting `YYYY-MM-DD` to callers and forms. Wrong text is never sent as empty.
 */
import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
} from 'react';
import { parseTypedDate, showDate } from '@shareat/core/datetime';

export const DATE_ERROR_TEXT = 'Use mm/dd/yyyy, for example 01/02/2027';

// Plain string literals so the touch-target census reads them statically.
const DATE_TEXT_CLASSES = 'min-h-11 min-w-0 flex-1 rounded-l-[12px] bg-transparent px-4 py-2 text-sm text-ink focus-visible:outline-none disabled:cursor-not-allowed disabled:text-muted';
const CALENDAR_BUTTON_CLASSES = 'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-r-[12px] text-sm text-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-50';

export interface DateInputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly invalid?: boolean;
}

const toIsoString = (v: unknown): string => (typeof v === 'string' ? v : '');

function rangeError(iso: string, min: string, max: string): string | null {
  if (min && iso < min) {
    return max
      ? `Choose a date from ${showDate(min)} to ${showDate(max)}.`
      : `Choose a date on or after ${showDate(min)}.`;
  }
  if (max && iso > max) {
    return min
      ? `Choose a date from ${showDate(min)} to ${showDate(max)}.`
      : `Choose a date on or before ${showDate(max)}.`;
  }
  return null;
}

function makeChangeEvent(target: HTMLInputElement, value: string): ChangeEvent<HTMLInputElement> {
  const synth = {
    target: { ...target, value, name: target.name, id: target.id } as HTMLInputElement,
    currentTarget: { ...target, value, name: target.name, id: target.id } as HTMLInputElement,
  };
  return synth as ChangeEvent<HTMLInputElement>;
}

export const DateInput = forwardRef<HTMLInputElement, DateInputProps>(function DateInput(
  {
    invalid = false,
    className,
    name,
    value,
    defaultValue,
    min,
    max,
    required,
    disabled,
    placeholder,
    onChange,
    onBlur,
    onKeyDown,
    'aria-invalid': _callerAriaInvalid,
    'aria-describedby': callerDescribedBy,
    type: _type,
    ...rest
  },
  forwardedRef,
) {
  const controlled = value !== undefined;
  const initialIso = toIsoString(controlled ? value : defaultValue);
  const [text, setText] = useState<string>(() => showDate(initialIso));
  const [hiddenVal, setHiddenVal] = useState<string>(initialIso);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLInputElement | null>(null);
  const hiddenRef = useRef<HTMLInputElement | null>(null);
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const errorId = useId();
  const minStr = toIsoString(min);
  const maxStr = toIsoString(max);

  // Sync controlled value changes into display text and hidden input.
  useEffect(() => {
    if (!controlled) return;
    const nextIso = toIsoString(value);
    setHiddenVal(nextIso);
    setText(showDate(nextIso));
    setError(null);
  }, [controlled, value]);

  const setRefs = (el: HTMLInputElement | null) => {
    textRef.current = el;
    if (typeof forwardedRef === 'function') forwardedRef(el);
    else if (forwardedRef) forwardedRef.current = el;
  };

  const evaluate = (raw: string, normalizeText: boolean): { ok: boolean; iso: string; msg: string | null } => {
    const trimmed = raw.trim();
    if (trimmed === '') {
      if (required) return { ok: false, iso: '', msg: 'Required.' };
      return { ok: true, iso: '', msg: null };
    }
    const parsed = parseTypedDate(trimmed);
    if (parsed === null) {
      return { ok: false, iso: '', msg: DATE_ERROR_TEXT };
    }
    const rangeMsg = rangeError(parsed, minStr, maxStr);
    if (rangeMsg) {
      return { ok: false, iso: parsed, msg: rangeMsg };
    }
    if (normalizeText) {
      setText(showDate(parsed));
    }
    return { ok: true, iso: parsed, msg: null };
  };

  // Block form submit if text is invalid or out of range, and convert valid text before submit.
  useEffect(() => {
    const el = textRef.current;
    const form = el?.form;
    if (!form) return;
    const onSubmitCapture = (e: Event) => {
      if (disabled) return;
      const cur = textRef.current?.value ?? text;
      const r = evaluate(cur, true);
      if (!r.ok) {
        e.preventDefault();
        e.stopPropagation();
        setError(r.msg);
        textRef.current?.focus();
        return;
      }
      setError(null);
      setHiddenVal(r.iso);
      if (hiddenRef.current) hiddenRef.current.value = r.iso;
    };
    form.addEventListener('submit', onSubmitCapture, true);
    return () => form.removeEventListener('submit', onSubmitCapture, true);
  });

  const handleTextChange = (e: ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setText(next);
    const trimmed = next.trim();
    if (trimmed === '') {
      setError(null);
      setHiddenVal('');
      if (hiddenRef.current) hiddenRef.current.value = '';
      if (onChange) onChange(makeChangeEvent(e.target, ''));
      return;
    }
    const parsed = parseTypedDate(trimmed);
    if (parsed !== null) {
      const rangeMsg = rangeError(parsed, minStr, maxStr);
      setError(rangeMsg);
      setHiddenVal(parsed);
      if (hiddenRef.current) hiddenRef.current.value = parsed;
      if (!rangeMsg && onChange) onChange(makeChangeEvent(e.target, parsed));
    } else {
      // Do NOT clear or submit invalid text as empty.
      setHiddenVal('');
    }
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    const r = evaluate(e.target.value, true);
    setError(r.msg);
    if (r.ok) {
      setHiddenVal(r.iso);
      if (hiddenRef.current) hiddenRef.current.value = r.iso;
      if (onChange && r.iso !== hiddenVal) onChange(makeChangeEvent(e.target, r.iso));
    }
    onBlur?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const r = evaluate(e.currentTarget.value, true);
      if (!r.ok) {
        e.preventDefault();
        setError(r.msg);
        return;
      }
      setError(null);
      setHiddenVal(r.iso);
      if (hiddenRef.current) hiddenRef.current.value = r.iso;
      if (onChange && r.iso !== hiddenVal) onChange(makeChangeEvent(e.currentTarget, r.iso));
    }
    onKeyDown?.(e);
  };

  const handlePickerChange = (e: ChangeEvent<HTMLInputElement>) => {
    const iso = e.target.value;
    setText(showDate(iso));
    const r = evaluate(iso, false);
    setError(r.msg);
    setHiddenVal(iso);
    if (hiddenRef.current) hiddenRef.current.value = iso;
    if (onChange) onChange(makeChangeEvent(textRef.current ?? e.target, iso));
  };

  const openPicker = () => {
    const p = pickerRef.current;
    if (!p || disabled) return;
    if (typeof p.showPicker === 'function') {
      try {
        p.showPicker();
        return;
      } catch {
        // Fallback when showPicker is blocked in older browsers.
      }
    }
    p.focus();
    p.click();
  };

  const isInvalid = invalid || error !== null;
  const describedBy = [callerDescribedBy, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-2">
      <div className="flex w-full items-center rounded-[12px] border border-field-border bg-field focus-within:ring-2 focus-within:ring-ink focus-within:ring-offset-2 focus-within:ring-offset-surface has-[input:disabled]:bg-canvas has-[input[aria-invalid=true]]:border-2 has-[input[aria-invalid=true]]:border-danger">
        <input
          ref={setRefs}
          type="text"
          inputMode="numeric"
          data-erp-control="single"
          placeholder={placeholder ?? 'mm/dd/yyyy'}
          value={text}
          disabled={disabled}
          aria-invalid={isInvalid ? 'true' : undefined}
          aria-describedby={describedBy}
          className={DATE_TEXT_CLASSES}
          onChange={handleTextChange}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
          {...rest}
        />
        <input
          ref={pickerRef}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={/^\d{4}-\d{2}-\d{2}$/.test(hiddenVal) ? hiddenVal : ''}
          min={minStr || undefined}
          max={maxStr || undefined}
          disabled={disabled}
          onChange={handlePickerChange}
          className="sr-only min-h-11 text-sm"
        />
        <button
          type="button"
          data-erp-size="free"
          tabIndex={-1}
          disabled={disabled}
          aria-label="Open calendar"
          onClick={openPicker}
          className={CALENDAR_BUTTON_CLASSES}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </button>
        {name ? <input ref={hiddenRef} type="hidden" name={name} value={hiddenVal} disabled={disabled} /> : null}
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-semibold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
});
