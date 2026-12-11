'use client';
/**
 * UX batch §5a: the "why go past a limit" box stays hidden until the typed amount (or today's weekday) trips a store limit, or the last try was refused
 * (a "most a person may owe" limit depends on what they already owe, which only the server knows). The domain still judges every advance again.
 */
import { useEffect, useState } from 'react';
import { compare, money } from '@shareat/core/money';
import { Field, Input } from '@/components/ui';

export function OverrideReasonField({ maxPerAdvance, allowedWeekdays, hadError }: { readonly maxPerAdvance: string | null; readonly allowedWeekdays: readonly number[] | null; readonly hadError: boolean }) {
  const [shown, setShown] = useState(hadError);
  useEffect(() => {
    const form = document.querySelector<HTMLFormElement>('[data-record-advance]');
    const amount = form?.querySelector<HTMLInputElement>('input[name="amount"]');
    if (!amount) return;
    const check = () => {
      const wrongDay = allowedWeekdays !== null && allowedWeekdays.length > 0 && !allowedWeekdays.includes(new Date().getDay());
      let over = false;
      try {
        over = maxPerAdvance !== null && amount.value.trim() !== '' && compare(money(amount.value.replaceAll(',', '')), money(maxPerAdvance)) > 0;
      } catch {
        over = false; // half-typed number: nothing to judge yet
      }
      setShown((s) => s || over || wrongDay);
    };
    check();
    amount.addEventListener('input', check);
    return () => amount.removeEventListener('input', check);
  }, [maxPerAdvance, allowedWeekdays]);
  if (!shown) return null;
  return (
    <Field label="Why go past a limit" width="name" hint="This goes past a store limit. Only a manager can. Write why. It is saved and shown to the owner.">
      <Input name="overrideReason" placeholder="Why this goes past the limit" className="w-full" />
    </Field>
  );
}
