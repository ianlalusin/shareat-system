'use client';

/**
 * T-723 - "From phones": what the tables asked for on their own phones, waiting for a server. Confirm adds the lines to the table's bill now (priced by the store); Decline needs a short reason the
 * table reads on their phone and bills nothing. Online only (Server Actions); the domain judges the right to see, confirm and decline, and owns every sentence. The list is read when the screen opens,
 * when the till's state version moves (a phone order bumps it) and every 10 seconds; it renders nothing while no table is waiting.
 */
import { useCallback, useEffect, useState } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { Banner } from '@/components/ui';
import { confirmPhoneRequestAction, declinePhoneRequestAction, listPhoneRequestsAction, type PhoneRequestRow } from '../refills/actions';

const POLL_MS = 10_000;
const REASON_MIN = 3;
// Plain literals: the touch-target census reads them.
const GO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const NO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center rounded-full border border-danger bg-surface px-4 text-base font-semibold text-danger hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const FIELD = 'min-h-12 w-full rounded-xl border border-surface-border bg-surface px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

const lineText = (l: PhoneRequestRow['lines'][number]): string => `${l.qty} x ${[l.name, [l.variantLabel, ...l.optionNames].filter((x): x is string => !!x).join(', ')].filter(Boolean).join(' - ')}`;

export function PhoneRequests({ storeId, online, version }: { storeId: string; online: boolean; version: number | null }) {
  const [rows, setRows] = useState<PhoneRequestRow[]>([]);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!storeId || !online) return;
    try {
      const r = await listPhoneRequestsAction({ storeId });
      if (isNavigating(r)) return;
      if (r.ok) setRows(r.rows);
    } catch (err) {
      // keep what is shown; the next read tries again (the poll must not shout), but the cause is logged
      void actionFailureSentence(err, online); // logs the cause; the sentence is not shown
    }
  }, [storeId, online]);

  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const run = async (id: string, act: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await act();
      if (isNavigating(r)) return;
      if (!r.ok) setProblem({ id, text: r.error });
      else setDeclining(null);
      await load();
    } catch (err) {
      setProblem({ id, text: actionFailureSentence(err, online) });
    } finally {
      setBusy(false);
    }
  };

  if (rows.length === 0) return null;
  return (
    <section aria-label="From phones" className="space-y-2 rounded-2xl border border-brand bg-surface p-4">
      <h2 className="text-lg font-semibold">{`From phones (${rows.length})`}</h2>
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} data-request={r.id} className="space-y-2 rounded-2xl border border-surface-border bg-canvas p-4">
            <p className="text-base font-bold">{`${r.tableLabel} · ${r.kind === 'refill' ? 'Refill' : 'Add-on'}`}</p>
            <ul className="text-sm">
              {r.lines.map((l, i) => (
                <li key={i}>{lineText(l)}</li>
              ))}
            </ul>
            {problem?.id === r.id ? <Banner tone="error">{problem.text}</Banner> : null}
            {declining === r.id ? (
              <div className="space-y-2">
                <label className="block text-sm font-semibold" htmlFor={`why-${r.id}`}>
                  Why? The table reads this on their phone.
                </label>
                <input id={`why-${r.id}`} className={FIELD} value={reason} onChange={(e) => setReason(e.target.value)} />
                <div className="flex gap-2">
                  <button type="button" data-erp-size="free" className={NO} disabled={busy || !online || reason.trim().length < REASON_MIN} onClick={() => void run(r.id, () => declinePhoneRequestAction({ storeId, requestId: r.id, reason: reason.trim() }))}>
                    Decline
                  </button>
                  <button type="button" data-erp-size="free" className={GO} disabled={busy} onClick={() => setDeclining(null)}>
                    Keep it
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <button type="button" data-erp-size="free" className={GO} disabled={busy || !online} aria-label={`Confirm, ${r.tableLabel}`} onClick={() => void run(r.id, () => confirmPhoneRequestAction({ storeId, requestId: r.id }))}>
                  Confirm
                </button>
                <button type="button" data-erp-size="free" className={NO} disabled={busy || !online} aria-label={`Decline, ${r.tableLabel}`} onClick={() => (setProblem(null), setReason(''), setDeclining(r.id))}>
                  Decline
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
