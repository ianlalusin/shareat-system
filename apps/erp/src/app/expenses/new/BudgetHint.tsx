'use client';

/**
 * T-215 §5 — **what is left in this category's envelope, at the moment of spending.**
 *
 * ⭐ This is the point of the whole budgets task. A budget-vs-actual report at month end is a
 * post-mortem; the number only changes a decision if it is on the screen where the decision is
 * made. v1 built the envelope for exactly this reason.
 *
 * A warn-only cap warns and the expense still saves (T-175). A cap set to block (T-808) says the
 * save will be refused; the refusal itself is the server's.
 *
 * ⚠️ A client component only because it must react to a `<select>`; it fetches nothing and decides
 * nothing. Every figure is computed on the server and passed in.
 */
import { useEffect, useRef, useState } from 'react';
import { ungroupThousands } from '@shareat/domain/money-input';

export interface BudgetCap {
  categoryId: string;
  label: string;
  amount: string;
  consumed: string;
  remaining: string;
  waiting: string;
  blocks: boolean;
}

const peso = (v: number) =>
  `${v < 0 ? '-' : ''}₱${Math.abs(v).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function BudgetHint({
  defaultPeriod,
  periods,
  invoicePeriods,
}: {
  /** `YYYYMM` judged while no invoice is picked. */
  defaultPeriod: string;
  periods: Record<string, { label: string; caps: BudgetCap[] }>;
  /** Each pickable invoice's own month. */
  invoicePeriods: Record<string, string>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [categoryId, setCategoryId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [entered, setEntered] = useState(0);

  useEffect(() => {
    const form = rootRef.current?.closest('form');
    if (!form) return;

    const read = () => {
      setCategoryId(form.querySelector<HTMLInputElement>('[name="categoryId"]')?.value ?? '');
      setInvoiceId(form.querySelector<HTMLSelectElement>('[name="supplierInvoiceId"]')?.value ?? '');
      // ⚠️ The total is the SUM of the split-payment rows, not one field — an expense here is
      // paid from one or more accounts (bible row 148), so reading a single "amount" box would
      // under-state every split expense and quietly make the hint optimistic.
      let total = 0;
      for (const input of form.querySelectorAll<HTMLInputElement>('input[name^="lineAmount_"]')) {
        const n = Number(ungroupThousands(input.value.trim()) ?? input.value); // the box holds the grouped text (T-570)
        if (Number.isFinite(n)) total += n;
      }
      setEntered(total);
    };

    read();
    form.addEventListener('input', read);
    form.addEventListener('change', read);
    return () => {
      form.removeEventListener('input', read);
      form.removeEventListener('change', read);
    };
  }, []);

  const periodKey = invoicePeriods[invoiceId] ?? defaultPeriod;
  const period = periods[periodKey];
  // ⚠️ NO cap is not the same as a cap of zero, and saying nothing is the right answer for the
  // first: most categories have no envelope, and a "no budget set" banner on every one of them
  // is noise people learn to look past — which is how they stop seeing the real one.
  const cap = categoryId ? period?.caps.find((c) => c.categoryId === categoryId) : undefined;

  return (
    <div ref={rootRef} className="empty:hidden">
      {cap && period ? <CapLine cap={cap} periodKey={periodKey} monthLabel={period.label} entered={entered} /> : null}
    </div>
  );
}

function CapLine({ cap, periodKey, monthLabel, entered }: { cap: BudgetCap; periodKey: string; monthLabel: string; entered: number }) {
  const remaining = Number(cap.remaining);
  // Rounded to the centavo, so an expense exactly at the cap is never "over" by a float's dust.
  const after = Math.round((remaining - entered) * 100) / 100;
  const tone =
    after < 0
      ? 'border-danger bg-danger-surface text-danger'
      : after < Number(cap.amount) * 0.1
        ? 'border-warning bg-warning-soft text-warning-ink'
        : 'border-neutral-200 bg-neutral-50 text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-300';

  return (
    <div className={`rounded-lg border p-4 text-sm ${tone}`}>
      <strong className="font-medium">{cap.label}</strong> — {peso(Number(cap.amount))} capped for{' '}
      {cap.blocks ? monthLabel : periodKey}, {peso(Number(cap.consumed))} {cap.blocks ? 'recorded' : 'spent'}
      {cap.blocks && Number(cap.waiting) > 0 ? ` (${peso(Number(cap.waiting))} waiting for approval)` : ''},{' '}
      <strong>{peso(remaining)} left</strong>.
      {entered > 0 && (
        <>
          {' '}
          This expense leaves <strong>{peso(after)}</strong>.
        </>
      )}
      {after < 0 && (
        <div className="mt-1">
          {cap.blocks ? (
            'This goes over the limit and will be refused. A manager can raise the limit in Budgets.'
          ) : (
            <>
              That is over the cap. <strong>It will still save</strong>. This is a warning, not a
              block. Tell whoever set the cap.
            </>
          )}
        </div>
      )}
    </div>
  );
}
