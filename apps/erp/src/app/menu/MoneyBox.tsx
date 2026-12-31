'use client';

/**
 * One typed price that saves in place (the Packages price cell and the two boxes of an item row). Enter saves; Escape puts the stored value back and never saves;
 * `saveOnLeave` also saves when the box is left. While nothing is typed the box follows the server's value, and a refresh never overwrites typing.
 * One save at a time; a refusal stays under the box with the typed text kept.
 */
import { useId, useRef, useState, useTransition, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { Input } from '@/components/ui';
import { actionFailureSentence } from '@/lib/action-failure';
import type { RowResult } from './package-actions';

export const plainMoney = (v: string): string => v.replace(/,/g, '').trim();
const NUMBER = /^\d+(\.\d+)?$/;
const same = (a: string, b: string): boolean => a === b || (NUMBER.test(a) && NUMBER.test(b) && Number(a) === Number(b));

export interface MoneyBoxProps extends Pick<InputHTMLAttributes<HTMLInputElement>, 'title' | 'placeholder' | 'disabled' | 'className'> {
  label: string;
  value: string;
  onSave: (next: string) => Promise<RowResult>;
  onSaved?: (result: RowResult & { ok: true }) => void;
  /** What is typed and not saved yet; null = the box shows the stored value. */
  onDraft?: (draft: string | null) => void;
  saveOnLeave?: boolean;
}

export function MoneyBox({ label, value, onSave, onSaved, onDraft, saveOnLeave = false, title, placeholder, disabled, className }: MoneyBoxProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const typed = useRef<string | null>(null);
  const busy = useRef(false);
  const refused = useRef<string | null>(null);
  const errorId = useId();

  const put = (next: string | null): void => {
    typed.current = next;
    setDraft(next);
    onDraft?.(next);
  };
  const save = (leaving: boolean): void => {
    if (typed.current === null || busy.current) return;
    const next = plainMoney(typed.current);
    if (same(next, plainMoney(value))) {
      put(null);
      setError(null);
      return;
    }
    // Leaving a box that still holds the refused text does not ask again; Enter does.
    if (leaving && next === refused.current) return;
    busy.current = true;
    setError(null);
    start(async () => {
      let r: RowResult;
      try {
        r = await onSave(next);
      } catch (err) {
        r = { ok: false, error: actionFailureSentence(err) };
      }
      busy.current = false;
      start(() => {
        if (r.ok) {
          refused.current = null;
          put(null);
          onSaved?.(r);
        } else {
          refused.current = next;
          setError(r.error);
        }
      });
    });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save(false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      // The blur that follows must already see the stored value.
      put(null);
      setError(null);
      refused.current = null;
      e.currentTarget.blur();
    }
  };
  return (
    <>
      <Input
        type="text"
        inputMode="decimal"
        value={draft ?? value}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={pending}
        aria-busy={pending ? true : undefined}
        title={title}
        aria-label={label}
        invalid={error !== null}
        aria-describedby={error !== null ? errorId : undefined}
        onChange={(e) => put(e.target.value)}
        onKeyDown={onKey}
        onBlur={saveOnLeave ? () => save(true) : undefined}
        className={`text-right tabular-nums${className ? ` ${className}` : ''}`}
      />
      {error !== null && (
        <span id={errorId} role="alert" className="order-last block w-full basis-full text-xs text-danger">
          {error}
        </span>
      )}
    </>
  );
}
