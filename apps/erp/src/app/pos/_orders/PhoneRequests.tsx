'use client';

/**
 * T-723 - "From phones": what the tables asked for on their own phones, waiting for a server. Confirm adds the lines to the table's bill now (priced by the store); Decline needs a short reason the
 * table reads on their phone and bills nothing. Online only (Server Actions); the domain judges the right to see, confirm and decline, and owns every sentence. The list is read when the screen opens,
 * when the till's state version moves (a phone order bumps it) and every 10 seconds; it renders nothing while no table is waiting.
 *
 * T-733: the same queue also carries a table's "Call staff" (Acknowledge closes it) and "Add griller" (Review opens the POS GrillerConfirm with the store's griller amount; "Griller is set" adds it to the bill,
 * Decline needs a reason the table reads). Each table shows how many requests it has waiting. Calls come first: a table is waiting on a person.
 *
 * T-738 S3: a table's bill request shows here as "Check table" (the server goes to look for leftovers and self-served display items, then tells the cashier, who adds any extra charge with the charge sheet).
 * "Close" ends the request by hand and needs a reason (the sale or a void closes it by itself). Nothing here adds a charge.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { Banner } from '@/components/ui';
import { GrillerConfirm } from '../_payment/GrillerConfirm';
import { usePos } from '../_shell/pos-context';
import { billAskedClock, CHECK_TABLE_LABEL } from './bill-asked';
import { acknowledgePhoneCallAction, closePhoneBillRequestAction, confirmPhoneGrillerAction, confirmPhoneRequestAction, declinePhoneGrillerAction, declinePhoneRequestAction, listPhoneRequestsAction, listPhoneServiceAction, type PhoneRequestRow, type PhoneServiceRow } from '../refills/actions';

const POLL_MS = 10_000;
const SAFETY_POLL_MS = 60_000;
const REASON_MIN = 3;
// Plain literals: the touch-target census reads them.
const GO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const NO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center rounded-full border border-danger bg-surface px-4 text-base font-semibold text-danger hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const FIELD = 'min-h-12 w-full rounded-xl border border-surface-border bg-surface px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

const lineText = (l: PhoneRequestRow['lines'][number]): string => `${l.qty} x ${[l.name, [l.variantLabel, ...l.optionNames].filter((x): x is string => !!x).join(', ')].filter(Boolean).join(' - ')}`;

export function PhoneRequests({ storeId, online, version }: { storeId: string; online: boolean; version: number | null }) {
  const phoneSignal = usePos()?.pollSignals?.p ?? null;
  const [rows, setRows] = useState<PhoneRequestRow[]>([]);
  const [service, setService] = useState<PhoneServiceRow[]>([]);
  const [grillerAmount, setGrillerAmount] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const [stale, setStale] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!storeId || !online) return;
    if (inFlightRef.current) {
      pendingRef.current = true;
      return;
    }
    inFlightRef.current = true;
    try {
      const [r, sv] = await Promise.all([listPhoneRequestsAction({ storeId }), listPhoneServiceAction({ storeId })]);
      if (!mountedRef.current || isNavigating(r) || isNavigating(sv)) return;
      if (r.ok) setRows(r.rows);
      if (sv.ok) {
        setService(sv.rows);
        setGrillerAmount(sv.grillerAmount);
      }
      setStale(!r.ok || !sv.ok);
    } catch (err) {
      if (!mountedRef.current) return;
      // keep what is shown and mark stale so staff know the list could not refresh
      setStale(true);
      void actionFailureSentence(err, online); // logs the cause
    } finally {
      inFlightRef.current = false;
      if (pendingRef.current && mountedRef.current) {
        pendingRef.current = false;
        void load();
      }
    }
  }, [storeId, online]);

  useEffect(() => {
    void load();
  }, [load, version, phoneSignal]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const t = setInterval(onVisible, phoneSignal !== null ? SAFETY_POLL_MS : POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, phoneSignal]);

  const run = async (id: string, act: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await act();
      if (isNavigating(r)) return;
      if (!r.ok) setProblem({ id, text: r.error });
      else (setDeclining(null), setReviewing(null));
      await load();
    } catch (err) {
      setProblem({ id, text: actionFailureSentence(err, online) });
    } finally {
      setBusy(false);
    }
  };

  if (rows.length === 0 && service.length === 0 && !stale) return null;
  const perTable = new Map<string, number>();
  for (const r of [...service, ...rows]) perTable.set(r.tableLabel, (perTable.get(r.tableLabel) ?? 0) + 1);
  const reviewRow = service.find((r) => r.id === reviewing && r.kind === 'griller');
  return (
    <section aria-label="From phones" className="space-y-2 rounded-2xl border border-brand bg-surface p-4">
      <h2 className="text-lg font-semibold" aria-live="polite">{`From phones (${rows.length + service.length})`}</h2>
      {stale ? <Banner full tone="warning">Could not refresh phone orders. Showing the last list.</Banner> : null}
      <ul className="flex flex-wrap gap-2" aria-label="Tables waiting">
        {[...perTable].map(([label, n]) => (
          <li key={label} data-table-badge={label} className="rounded-full border border-surface-border bg-canvas px-4 py-2 text-sm font-semibold">
            {`${label} (${n})`}
          </li>
        ))}
      </ul>
      <ul className="space-y-2">
        {service.map((r) => (
          <li key={r.id} data-service={r.id} className="space-y-2 rounded-2xl border border-surface-border bg-canvas p-4">
            <p className="text-base font-bold">{`${r.tableLabel} · ${r.kind === 'call_staff' ? 'Call staff' : r.kind === 'bill_request' ? CHECK_TABLE_LABEL : 'Add griller'}`}</p>
            {r.kind === 'call_staff' && r.reasonLabel ? <p className="text-sm">{r.reasonLabel}</p> : null}
            {r.kind === 'bill_request' ? <p className="text-sm">{`Asked for the bill ${billAskedClock(r.createdAt)}. Check the table, then tell the cashier.`}</p> : null}
            {problem?.id === r.id ? <Banner full tone="error">{problem.text}</Banner> : null}
            {declining === r.id ? (
              <div className="space-y-2">
                <label className="block text-sm font-semibold" htmlFor={`why-${r.id}`}>
                  {r.kind === 'bill_request' ? 'Why close it?' : 'Why? The table reads this on their phone.'}
                </label>
                <input
                  id={`why-${r.id}`}
                  className={FIELD}
                  value={reason}
                  autoFocus
                  onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setDeclining(null);
                    }
                  }}
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    data-erp-size="free"
                    className={NO}
                    disabled={busy || !online || reason.trim().length < REASON_MIN}
                    onClick={() => void run(r.id, () => (r.kind === 'bill_request' ? closePhoneBillRequestAction({ storeId, requestId: r.id, reason: reason.trim() }) : declinePhoneGrillerAction({ storeId, requestId: r.id, reason: reason.trim() })))}
                  >
                    {r.kind === 'bill_request' ? 'Close' : 'Decline'}
                  </button>
                  <button type="button" data-erp-size="free" className={GO} disabled={busy} onClick={() => setDeclining(null)}>
                    Keep it
                  </button>
                </div>
              </div>
            ) : r.kind === 'call_staff' ? (
              <div className="flex gap-2">
                <button type="button" data-erp-size="free" className={GO} disabled={busy || !online} aria-label={`Acknowledge, ${r.tableLabel}`} onClick={() => void run(r.id, () => acknowledgePhoneCallAction({ storeId, requestId: r.id }))}>
                  Acknowledge
                </button>
              </div>
            ) : r.kind === 'bill_request' ? (
              <div className="flex gap-2">
                <button type="button" data-erp-size="free" className={NO} disabled={busy || !online} aria-label={`Close bill request, ${r.tableLabel}`} onClick={() => (setProblem(null), setReason(''), setDeclining(r.id))}>
                  Close
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <button type="button" data-erp-size="free" className={GO} disabled={busy || !online || grillerAmount === null} aria-label={`Review griller, ${r.tableLabel}`} onClick={() => (setProblem(null), setReviewing(r.id))}>
                  Review
                </button>
                <button type="button" data-erp-size="free" className={NO} disabled={busy || !online} aria-label={`Decline griller, ${r.tableLabel}`} onClick={() => (setProblem(null), setReason(''), setDeclining(r.id))}>
                  Decline
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {reviewRow && grillerAmount !== null ? (
        <GrillerConfirm
          tableLabel={reviewRow.tableLabel}
          amount={grillerAmount}
          busy={busy}
          error={problem?.id === reviewRow.id ? problem.text : null}
          onConfirm={() => void run(reviewRow.id, () => confirmPhoneGrillerAction({ storeId, requestId: reviewRow.id }))}
          onCancel={() => (setReviewing(null), setProblem(null))}
        />
      ) : null}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} data-request={r.id} className="space-y-2 rounded-2xl border border-surface-border bg-canvas p-4">
            <p className="text-base font-bold">{`${r.tableLabel} · ${r.kind === 'refill' ? 'Refill' : 'Add-on'}`}</p>
            <ul className="text-sm">
              {r.lines.map((l, i) => (
                <li key={i}>{lineText(l)}</li>
              ))}
            </ul>
            {problem?.id === r.id ? <Banner full tone="error">{problem.text}</Banner> : null}
            {declining === r.id ? (
              <div className="space-y-2">
                <label className="block text-sm font-semibold" htmlFor={`why-${r.id}`}>
                  Why? The table reads this on their phone.
                </label>
                <input
                  id={`why-${r.id}`}
                  className={FIELD}
                  value={reason}
                  autoFocus
                  onChange={(e) => setReason(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setDeclining(null);
                    }
                  }}
                />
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
