'use client';

/**
 * T-681 S3+S4 - v1's Request Change dialog ("Request Change for Table N - Submit a request for a cashier to approve."): tabs Guest Count (- / number / +, starting at the current count) and Package
 * (the packages on sale now; a bundle shows its price and max pax), and one of v1's five fixed reasons ("Other" needs a note). Sending only WRITES a pending request: nothing on the table changes until a
 * cashier approves. A kind already waiting is said so and cannot be sent again (the database holds the same rule).
 */
import { useEffect, useState } from 'react';
import { Banner } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { peso } from '@/lib/format';
import { changePackagesAction, requestChangeAction } from '../refills/actions';

export const CHANGE_REASONS: readonly { key: string; label: string }[] = [
  { key: 'guest_request', label: 'Guest Request' },
  { key: 'guest_left', label: 'Guest Left' },
  { key: 'additional_guest', label: 'Additional Guest Arrived' },
  { key: 'item_unavailable', label: 'Item Unavailable' },
  { key: 'other', label: 'Other' },
];
// Plain literals: the touch-target census reads them.
const TAB = 'min-h-12 flex-1 inline-flex items-center justify-center rounded-full border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const STEP = 'min-h-14 min-w-14 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-2xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const CHOICE = 'min-h-12 w-full inline-flex items-center justify-between gap-2 rounded-2xl border px-4 py-2 text-left text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CLOSE = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

type Pkg = { variantId: string; name: string; amount: string | null; bundleHeads: number | null };

export function ChangeSheet({ storeId, sessionId, label, currentHeads, currentPackage, pendingKinds, onClose, onSent }: { storeId: string; sessionId: string; label: string; currentHeads: number; currentPackage: string | null; pendingKinds: ReadonlySet<string>; onClose: () => void; onSent: (text: string) => void }) {
  const [tab, setTab] = useState<'heads' | 'package'>('heads');
  const [heads, setHeads] = useState(currentHeads);
  const [packages, setPackages] = useState<Pkg[] | null>(null);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== 'package' || packages !== null) return;
    let live = true;
    void changePackagesAction({ storeId })
      .then((r) => {
        if (!live) return;
        if (isNavigating(r)) return;
        if (r.ok) setPackages(r.packages);
        else setProblem(r.error);
      })
      .catch((err) => live && setProblem(actionFailureSentence(err)));
    return () => {
      live = false;
    };
  }, [tab, packages, storeId]);

  const waiting = pendingKinds.has(tab);
  const other = reason === 'other';
  const ready = !waiting && reason !== null && (!other || note.trim() !== '') && (tab === 'heads' ? heads >= 1 && heads !== currentHeads : variantId !== null);
  const send = async () => {
    if (!ready || reason === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await requestChangeAction({ storeId, sessionId, kind: tab, ...(tab === 'heads' ? { heads } : { variantId: variantId ?? '' }), reasonKey: reason, ...(other ? { reasonNote: note } : {}) });
      if (isNavigating(r)) return;
      if (!r.ok) setProblem(r.error);
      else onSent(`Request sent for ${label}. The cashier will approve it.`);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Request change, ${label}`} className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{`Request Change for ${label}`}</h2>
          <p className="text-sm text-muted">Submit a request for a cashier to approve.</p>
        </div>
        <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>
          Close
        </button>
      </div>
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      <div role="tablist" aria-label="What to change" className="flex gap-2">
        {(['heads', 'package'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} data-erp-size="free" className={`${TAB} ${tab === k ? 'border-transparent bg-brand text-white' : 'border-surface-border bg-surface text-ink'}`} onClick={() => (setProblem(null), setTab(k))}>
            {k === 'heads' ? 'Guest Count' : 'Package'}
          </button>
        ))}
      </div>
      {waiting ? <Banner tone="info">{`A ${tab === 'heads' ? 'guest-count' : 'package'} change is already waiting for the cashier on this table.`}</Banner> : null}
      {tab === 'heads' ? (
        <div className="space-y-2">
          <p className="text-sm text-muted">{`Now ${currentHeads} guests. How many should it be?`}</p>
          <div className="flex items-center justify-center gap-4">
            <button type="button" data-erp-size="free" className={STEP} aria-label="One fewer guest" disabled={waiting || heads <= 1} onClick={() => setHeads((h) => Math.max(1, h - 1))}>
              −
            </button>
            <output aria-label="New guest count" className="min-w-16 text-center text-4xl font-bold tabular-nums">
              {heads}
            </output>
            <button type="button" data-erp-size="free" className={STEP} aria-label="One more guest" disabled={waiting || heads >= 200} onClick={() => setHeads((h) => Math.min(200, h + 1))}>
              +
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {currentPackage ? <p className="text-sm text-muted">{`Now on ${currentPackage}. Pick the package it should be.`}</p> : null}
          {packages === null && !problem ? <p className="text-sm text-muted">Loading the packages…</p> : null}
          {packages !== null && packages.length === 0 ? <p className="text-sm text-muted">No package is on sale right now.</p> : null}
          <ul className="space-y-2">
            {(packages ?? []).map((p) => (
              <li key={p.variantId}>
                <button type="button" role="radio" aria-checked={variantId === p.variantId} data-erp-size="free" disabled={waiting} className={`${CHOICE} ${variantId === p.variantId ? 'border-brand bg-canvas font-semibold' : 'border-surface-border bg-surface'}`} onClick={() => setVariantId(p.variantId)}>
                  <span>{p.name}</span>
                  <span className="text-sm text-muted">{p.amount !== null ? `${peso(p.amount)}${p.bundleHeads !== null ? ` · up to ${p.bundleHeads} pax` : ' each'}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div role="radiogroup" aria-label="Reason" className="space-y-2">
        <h3 className="text-base font-semibold">Reason</h3>
        {CHANGE_REASONS.map((r) => (
          <button key={r.key} type="button" role="radio" aria-checked={reason === r.key} data-erp-size="free" disabled={waiting} className={`${CHOICE} ${reason === r.key ? 'border-brand bg-canvas font-semibold' : 'border-surface-border bg-surface'}`} onClick={() => setReason(r.key)}>
            {r.label}
          </button>
        ))}
        {other ? (
          <label className="block space-y-2 text-sm">
            <span className="font-semibold">Note (needed for Other)</span>
            <textarea className="min-h-20 w-full rounded-2xl border border-surface-border bg-surface p-4 text-base" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
        ) : null}
      </div>
      <button type="button" data-erp-size="free" className={SEND} disabled={busy || !ready} onClick={() => void send()}>
        Send request
      </button>
    </section>
  );
}
