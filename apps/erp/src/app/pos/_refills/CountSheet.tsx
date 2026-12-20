'use client';

/**
 * T-681 S2 - v1's GuestCountModal: "How many guests at Table 4? Count the guests yourself, do not rely on the cashier's number." The pad starts BLANK (the cashier's number is never shown) and
 * the first count goes straight in; after it the count is LOCKED (the domain refuses a second one: "Ask the cashier to change it").
 */
import { useState } from 'react';
import { Banner } from '@/components/ui';
import { typedHeads } from './heads';

// Plain literals: the touch-target census reads them.
const KEY = 'min-h-14 min-w-14 inline-flex items-center justify-center rounded-2xl border border-surface-border bg-surface text-2xl font-semibold tabular-nums text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const VERIFY = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CLOSE = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

export function CountSheet({ label, busy, problem, onVerify, onClose }: { label: string; busy: boolean; problem: string | null; onVerify: (count: number) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const count = typedHeads(text);
  const press = (d: string) => setText((t) => (t.length >= 3 ? t : t === '' && d === '0' ? t : t + d));
  return (
    <section aria-label={`Count guests, ${label}`} className="space-y-4">
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{`How many guests at ${label}?`}</h2>
          <p className="text-sm text-muted">Count the guests yourself. Do not rely on the cashier&apos;s number.</p>
        </div>
        <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>
          Close
        </button>
      </div>
      <output aria-label={`Heads counted, ${label}`} className="flex min-h-14 items-center justify-center rounded-2xl border border-surface-border bg-canvas text-4xl font-bold tabular-nums">
        {text === '' ? <span className="text-xl font-normal text-muted">Count</span> : text}
      </output>
      <div className="mx-auto grid max-w-xs grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" data-erp-size="free" className={KEY} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" data-erp-size="free" className={KEY} aria-label="Clear" onClick={() => setText('')}>
          C
        </button>
        <button type="button" data-erp-size="free" className={KEY} onClick={() => press('0')}>
          0
        </button>
        <button type="button" data-erp-size="free" className={KEY} aria-label="Delete last digit" onClick={() => setText((t) => t.slice(0, -1))}>
          ⌫
        </button>
      </div>
      <button type="button" data-erp-size="free" className={VERIFY} disabled={busy || count === null} onClick={() => count !== null && onVerify(count)}>
        Verify
      </button>
    </section>
  );
}
