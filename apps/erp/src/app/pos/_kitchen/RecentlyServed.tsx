'use client';

/**
 * T-671 S4 (v1: the recently served view, with Recall) - the lines served or cancelled in the last 2 hours at this store (the selected station chip's only; cancelled ones are labelled), newest first, one compact row each: what, which table,
 * who served it and when, and a Recall button that puts the line back on the board. Opened from the Kitchen header; reads on demand and again every few seconds while open.
 * Without `canRecall` (no `serve_pos_ticket`, or the tablet is offline) the rows show and no button is drawn. Recall is online only, like Serve.
 */
import { useCallback, useEffect, useState } from 'react';
import { Banner } from '@/components/ui';
import { standLabel } from '@shareat/domain/pos/stand-label';
import { recentlyServedAction, type ServedTicket } from '../kitchen/actions';
import { RecallButton } from './recall';

const REFRESH_MS = 10_000;
const NO_CONNECTION = 'That did not save. Check the internet and try again.';

/** "12:05" in the browser's own time, or "" for a date that does not parse. */
export const servedClock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

/** The rows of the selected station chip (null = All). A line with no station shows only under All, exactly like the board. */
export const rowsOfStation = (rows: readonly ServedTicket[], stationId: string | null): ServedTicket[] => (stationId ? rows.filter((r) => r.stationId === stationId) : [...rows]);

export function RecentlyServed({ storeId, stationId = null, canRecall, onRecalled }: { storeId: string; stationId?: string | null; canRecall: boolean; onRecalled: (lineId: string) => void }) {
  const [rows, setRows] = useState<ServedTicket[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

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

  const shownRows = rowsOfStation(rows ?? [], stationId);
  return (
    <section aria-label="Recently served" className="space-y-1">
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      {rows === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : shownRows.length === 0 ? (
        <p className="rounded-xl border border-surface-border bg-surface px-3 py-2 text-sm text-muted">Nothing was served or cancelled in the last 2 hours{stationId ? ' at this station' : ''}.</p>
      ) : (
        <ul className="divide-y divide-surface-border overflow-hidden rounded-xl border border-surface-border bg-surface">
          {shownRows.map((t) => {
            const table = t.sessionMode === 'take_out' ? `Take-out ${t.sessionId.slice(-4).toUpperCase()}` : standLabel({ number: t.standNumber, name: t.standName ?? null });
            return (
              <li key={t.lineId} data-line={t.lineId} className="flex items-center gap-2 px-3 py-1">
                <div className="min-w-0 flex-1">
                  <p className={`truncate text-base${t.status === 'cancelled' ? ' text-muted line-through' : ''}`}>{t.kind === 'refill' && !t.isSide ? t.name : `${t.qty} × ${t.name}`}</p>
                  <p className="truncate text-xs text-muted">
                    {table} · {t.status === 'cancelled' ? 'cancelled' : 'served'} {servedClock(t.servedAtDevice)}
                    {t.servedBy ? ` by ${t.servedBy}` : ''}
                  </p>
                </div>
                {t.status === 'cancelled' ? (
                  <span className="shrink-0 rounded-full border border-surface-border px-3 py-1 text-xs font-semibold text-muted">Cancelled</span>
                ) : canRecall ? (
                  <RecallButton
                    storeId={storeId}
                    lineId={t.lineId}
                    label={`${t.name}, ${table}`}
                    onProblem={setProblem}
                    onDone={(id) => {
                      onRecalled(id);
                      setRows((cur) => (cur ?? []).filter((x) => x.lineId !== id));
                    }}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
