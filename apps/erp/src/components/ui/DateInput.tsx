'use client';

/**
 * T-811 S1 Round 2 — client date input for `Input type="date"`.
 * The browser's native `<input type="date">` is the REAL form control (visually hidden with `sr-only`,
 * never `type="hidden"`), carrying `name`, `value`/`defaultValue`, `min`, `max`, `required`,
 * `onChange`, forwarded `ref`, and all other props. The visible text box is its face (`mm/dd/yyyy`),
 * with no `name`, so forms, `EditableRecord`, `form.reset()`, `check-dom.ts`, and duplicate names
 * all work natively.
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

/**
 * While typing, "complete" means a 4-digit year (`1/2/2027`), 8 digits (`01022027`), or a pasted
 * ISO date (`2027-01-02` / `2027-1-2`). A 2-digit year (`1/2/20`) waits for blur or Enter.
 */
function parseCompleteWhileTyping(raw: string): string | null {
  const s = raw.trim();
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2}$/.test(s)) return null;
  return parseTypedDate(s);
}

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

function writeNativeInput(el: HTMLInputElement, nextValue: string): void {
  if (el.value === nextValue) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(el, nextValue);
  else el.value = nextValue;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export const DateInput = forwardRef<HTMLInputElement, DateInputProps>(function DateInput(
  {
    invalid = false,
    className,
    id,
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
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': callerDescribedBy,
    type: _type,
    ...rest
  },
  forwardedRef,
) {
  const controlled = value !== undefined;
  const initialIso = toIsoString(controlled ? value : defaultValue);
  const [text, setText] = useState<string>(() => showDate(initialIso));
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef<HTMLInputElement | null>(null);
  const nativeRef = useRef<HTMLInputElement | null>(null);
  // Tracks the last ISO string this text box wrote to the native input so its own echo never rewrites `text`.
  const lastWrittenRef = useRef<string | null>(null);
  const writingRef = useRef(false);
  const errorId = useId();
  const minStr = toIsoString(min);
  const maxStr = toIsoString(max);

  const setNativeRef = (el: HTMLInputElement | null) => {
    nativeRef.current = el;
    if (typeof forwardedRef === 'function') forwardedRef(el);
    else if (forwardedRef) forwardedRef.current = el;
  };

  const pushToNative = (iso: string) => {
    const native = nativeRef.current;
    if (!native) return;
    if (native.value === iso) return;
    lastWrittenRef.current = iso;
    writingRef.current = true;
    try {
      writeNativeInput(native, iso);
    } finally {
      writingRef.current = false;
    }
  };

  // Sync controlled `value` changes from the parent when they did not originate from our own write.
  useEffect(() => {
    if (!controlled) return;
    const nextIso = toIsoString(value);
    if (lastWrittenRef.current !== null && nextIso === lastWrittenRef.current) {
      return;
    }
    lastWrittenRef.current = null;
    setText(showDate(nextIso));
    setError(null);
  }, [controlled, value]);

  // An uncontrolled box follows a new `defaultValue` the way the native one does (a report range changed by a link), unless the person has typed in it.
  useEffect(() => {
    const native = nativeRef.current;
    if (controlled || !native || native.value === lastWrittenRef.current) return;
    setText(showDate(native.value));
    setError(null);
  }, [controlled, defaultValue]);

  // Listen for `form.reset()` and follow the native input's restored value.
  useEffect(() => {
    const form = nativeRef.current?.form;
    if (!form) return;
    const onReset = () => {
      queueMicrotask(() => {
        const native = nativeRef.current;
        if (!native) return;
        lastWrittenRef.current = null;
        setText(showDate(native.value));
        setError(null);
      });
    };
    form.addEventListener('reset', onReset);
    return () => form.removeEventListener('reset', onReset);
  });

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

  // Block form submit if text is invalid or out of range, and convert valid text (incl. 2-digit year) before submit.
  useEffect(() => {
    const form = nativeRef.current?.form;
    if (!form) return;
    const onSubmitCapture = (e: Event) => {
      // as the browser does: a switched-off box (its own or its fieldset's) and a button that skips the checks are not checked
      if (disabled || nativeRef.current?.closest('fieldset[disabled]') || ((e as SubmitEvent).submitter as HTMLButtonElement | null)?.formNoValidate) return;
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
      pushToNative(r.iso);
    };
    form.addEventListener('submit', onSubmitCapture, true);
    return () => form.removeEventListener('submit', onSubmitCapture, true);
  });

  const handleTextChange = (e: ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setText(next);
    const trimmed = next.trim();
    if (trimmed === '') {
      pushToNative('');
      return;
    }
    const parsed = parseCompleteWhileTyping(trimmed);
    if (parsed !== null) {
      pushToNative(parsed);
    } else {
      // Unfinished or wrong text writes '' to the native input, keeps the text on screen, and shows no red error yet.
      pushToNative('');
    }
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    const r = evaluate(e.target.value, true);
    setError(r.msg);
    if (r.ok) {
      pushToNative(r.iso);
    } else {
      pushToNative('');
    }
    onBlur?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const r = evaluate(e.currentTarget.value, true);
      if (!r.ok) {
        e.preventDefault();
        setError(r.msg);
        pushToNative('');
        return;
      }
      setError(null);
      pushToNative(r.iso);
    }
    onKeyDown?.(e);
  };

  const handleNativeChange = (e: ChangeEvent<HTMLInputElement>) => {
    // Only follow external changes (calendar picker, applyTyped, etc.), never our own write.
    if (!writingRef.current && e.target.value !== lastWrittenRef.current) {
      lastWrittenRef.current = null;
      setText(showDate(e.target.value));
      setError(null);
    }
    onChange?.(e);
  };

  const openPicker = () => {
    const p = nativeRef.current;
    if (!p || disabled) return;
    lastWrittenRef.current = null;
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
    <div className={`space-y-2${className ? ` ${className}` : ''}`}>
      <div className="flex w-full max-w-44 items-center rounded-[12px] outline outline-1 -outline-offset-1 outline-field-border bg-field focus-within:ring-2 focus-within:ring-ink focus-within:ring-offset-2 focus-within:ring-offset-surface has-[input:disabled]:bg-canvas has-[input[aria-invalid=true]]:outline-2 has-[input[aria-invalid=true]]:-outline-offset-2 has-[input[aria-invalid=true]]:outline-danger">
        {/* no inputMode: "numeric" makes NumericEntry drop the slashes, and a phone's number pad has none */}
        <input
          ref={textRef}
          id={id}
          type="text"
          data-erp-control="single"
          placeholder={placeholder ?? 'mm/dd/yyyy'}
          value={text}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          aria-invalid={isInvalid ? 'true' : undefined}
          aria-describedby={describedBy}
          className={DATE_TEXT_CLASSES}
          onChange={handleTextChange}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        />
        <input
          ref={setNativeRef}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={value}
          defaultValue={defaultValue}
          min={minStr || undefined}
          max={maxStr || undefined}
          required={required}
          disabled={disabled}
          onChange={handleNativeChange}
          onFocus={() => textRef.current?.focus()}
          className="sr-only min-h-11 text-sm"
          {...rest}
        />
        <button
          type="button"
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
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-semibold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
});
