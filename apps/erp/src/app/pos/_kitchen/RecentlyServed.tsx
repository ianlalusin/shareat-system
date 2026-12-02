'use client';

/**
 * T-671 S4 (v1: the recently served view, with Recall) - the lines served in the last 2 hours at this store, newest serve first, one compact row each: what, which table,
 * who served it and when, and a Recall button that puts the line back on the board. Opened from the Kitchen header; reads on demand and again every few seconds while open.
 * Without `canRecall` (no `serve_pos_ticket`, or the tablet is offline) the rows show and no button is drawn. Recall is online only, like Serve.
 */
import { useCallback, useEffect, useState } from 'react';
import { Banner } from '@/components/ui';
import { standLabel } from '@shareat/domain/pos/stand-label';
import { recallLineAction, recentlyServedAction, type ServedTicket } from '../kitchen/actions';

const REFRESH_MS = 10_000;
const NO_CONNECTION = 'That did not save. Check the internet and try again.';
const RECALL = 'min-h-11 min-w-11 shrink-0 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

/** "12:05" in the browser's own time, or "" for a date that does not parse. */
export const servedClock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export function RecentlyServed({ storeId, canRecall, onRecalled }: { storeId: string; canRecall: boolean; onRecalled: (lineId: string) => void }) {
  const [rows, setRows] = useState<ServedTicket[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const r = await recentlyServedAction({ storeId });
      if (r.ok) {
        setRows(r.tickets);
        setProblem(null);
      } else setProblem(r.error);
    } catch {
      setProblem(NO_CONNECTION);
    }
  }, [storeId]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const recall = async (lineId: string) => {
    if (busy.has(lineId)) return;
    setBusy((b) => new Set([...b, lineId]));
    setProblem(null);
    try {
      const r = await recallLineAction({ storeId, lineId });
      if (r.ok) {
        onRecalled(lineId);
        setRows((cur) => (cur ?? []).filter((x) => x.lineId !== lineId));
      } else setProblem(r.error);
    } catch {
      setProblem(NO_CONNECTION);
    } finally {
      setBusy((b) => new Set([...b].filter((id) => id !== lineId)));
    }
  };

  return (
    <section aria-label="Recently served" className="space-y-1">
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      {rows === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-surface-border bg-surface px-3 py-2 text-sm text-muted">Nothing was served in the last 2 hours.</p>
      ) : (
        <ul className="divide-y divide-surface-border overflow-hidden rounded-xl border border-surface-border bg-surface">
          {rows.map((t) => {
            const table = t.sessionMode === 'take_out' ? `Take-out ${t.sessionId.slice(-4).toUpperCase()}` : standLabel({ number: t.standNumber, name: t.standName ?? null });
            return (
              <li key={t.lineId} data-line={t.lineId} className="flex items-center gap-2 px-3 py-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base">{t.kind === 'refill' && !t.isSide ? t.name : `${t.qty} × ${t.name}`}</p>
                  <p className="truncate text-xs text-muted">
                    {table} · served {servedClock(t.servedAtDevice)}
                    {t.servedBy ? ` by ${t.servedBy}` : ''}
                  </p>
                </div>
                {canRecall ? (
                  <button type="button" data-erp-size="free" className={RECALL} disabled={busy.has(t.lineId)} aria-label={`Recall: ${t.name}, ${table}`} onClick={() => void recall(t.lineId)}>
                    Recall
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
