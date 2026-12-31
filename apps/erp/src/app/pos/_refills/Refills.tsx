// busiest-first: exempt (a grid of identical table cards; the red "tap to count" cards come first). (T-683)
'use client';

/**
 * T-681 S2 - the Server page, copied from v1's Server Station: the page IS the table list. A table nobody has counted is a red card ("Tap to count"); the server types the guest count blind (the
 * cashier's number is never shown), the first count goes straight in, and then it is LOCKED. A counted table shows Refill, Add-on and Request change. No kitchen tickets or Served buttons here: the Kitchen board keeps them
 * (v1's server never saw tickets). On the store TABLET a refill goes through the outbox, so it works offline; on a PHONE every write is a Server Action. Every write is judged again by the domain.
 */

import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { standShortLabel } from '@shareat/domain/pos/stand-label';
import { usePos } from '../_shell/pos-context';
import { OutageBanner } from '../_kitchen/outage-jobs';
import { useMenuMeta } from '../_kitchen/use-menu-meta';
import { confirmHeadsAction } from '../refills/actions';
import { refillAccess } from './access';
import { addonAccess } from './addons';
import { ChangeSheet } from './ChangeSheet';
import { CountSheet } from './CountSheet';
import { PhoneAddons } from './PhoneAddons';
import { PhoneRequests } from '../_orders/PhoneRequests';
import { RefillSheet } from './RefillSheet';
import { refillTables, seatedFor, type RefillTable, type RefillTableSource } from './tables';
import type { HeadsSource } from './heads';

const CLOCK_MS = 15_000;
// Plain literals: the touch-target census reads them.
const ACT = 'min-h-12 min-w-12 flex-auto inline-flex items-center justify-center whitespace-nowrap rounded-full border border-surface-border bg-surface px-3 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const COUNT_CARD = 'min-h-16 w-full rounded-2xl border border-danger bg-danger-surface p-3 text-left text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-70';

type Open = { sessionId: string; kind: 'count' | 'refill' | 'addon' | 'change' } | null;
type Row = RefillTable & { counted: number | null; billed: number };

export function Refills() {
  const pos = usePos();
  const meta = useMenuMeta(pos);
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const [countProblem, setCountProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const rawTables = (pos?.refillTables ?? null) as (RefillTableSource & HeadsSource)[] | null;
  const rows: Row[] = useMemo(() => {
    const heads = new Map((rawTables ?? []).map((r) => [r.sessionId, r]));
    return refillTables(rawTables ?? []).map((t) => ({ ...t, counted: heads.get(t.sessionId)?.headsServer ?? null, billed: Math.max(heads.get(t.sessionId)?.headsCashier ?? 0, heads.get(t.sessionId)?.headsServer ?? 0) }));
  }, [rawTables]);

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(t);
  }, []);
  // A table that was paid or voided leaves the page: close whatever was open on it.
  useEffect(() => {
    if (open !== null && !rows.some((t) => t.sessionId === open.sessionId)) setOpen(null);
  }, [rows, open]);

  if (!pos) return null;
  const storeId = pos.storeId;
  const access = refillAccess({ held: pos.held ?? new Set(), paired: pos.paired, online: pos.online });
  const addon = addonAccess({ held: pos.held ?? new Set(), paired: pos.paired, online: pos.online });
  const toCount = rows.filter((t) => t.counted === null);
  const active = rows.filter((t) => t.counted !== null);

  const verify = async (sessionId: string, count: number) => {
    if (!storeId) return;
    setBusy(true);
    setCountProblem(null);
    try {
      const r = await confirmHeadsAction({ storeId, sessionId, headsServer: count });
      if (isNavigating(r)) return;
      if (!r.ok) setCountProblem(r.error);
      else setOpen(null);
    } catch (err) {
      setCountProblem(actionFailureSentence(err, pos.online));
    } finally {
      setBusy(false);
    }
  };
  const meatsOf = (t: RefillTable) => [...new Map((t.packageVariantIds ?? [t.packageVariantId]).flatMap((v) => meta?.refillCatalog[v] ?? []).reverse().map((m) => [m.itemId, m])).values()].reverse(); // the FIRST package that lists a meat sets its flavours
  const show = (t: Row, kind: NonNullable<Open>['kind']) => (setSent(null), setCountProblem(null), setOpen({ sessionId: t.sessionId, kind }));
  const pendingOf = (sessionId: string): Set<string> => new Set(((pos.changeRequests ?? []) as { sessionId: string; kind: string }[]).filter((c) => c.sessionId === sessionId).map((c) => c.kind));
  const shortOf = (t: RefillTable) => standShortLabel({ number: t.standNumber, name: t.standName }) ?? String(t.standNumber);

  const panel = (t: Row) => {
    if (open?.sessionId !== t.sessionId) return null;
    if (open.kind === 'count') return <CountSheet label={t.label} busy={busy} problem={countProblem} onVerify={(n) => void verify(t.sessionId, n)} onClose={() => setOpen(null)} />;
    if (open.kind === 'refill') return <RefillSheet key={t.sessionId} table={t} meats={meatsOf(t)} now={now} onClose={() => setOpen(null)} onSent={setSent} />;
    if (open.kind === 'addon' && storeId) return <PhoneAddons key={t.sessionId} storeId={storeId} sessionId={t.sessionId} label={t.label} onClose={() => setOpen(null)} onSent={(text) => (setSent(text), setOpen(null))} />;
    if (open.kind === 'change' && storeId) return <ChangeSheet key={t.sessionId} storeId={storeId} sessionId={t.sessionId} label={t.label} currentHeads={Math.max(1, t.billed)} currentPackage={t.packageName ?? null} pendingKinds={pendingOf(t.sessionId)} onClose={() => setOpen(null)} onSent={(text) => (setSent(text), setOpen(null))} />;
    return null;
  };

  return (
    <div className="space-y-4">
      {access.note ? <Banner full tone="info">{access.note}</Banner> : null}
      <OutageBanner />
      <div>
        <h1 className="font-display text-3xl font-bold">Server</h1>
        <p className="text-sm text-muted">Count each new table, then ask for refills. The kitchen sees them at once. Refills carry no price.</p>
      </div>
      {sent ? <p role="status" className="text-sm font-semibold text-success">{sent}</p> : null}
      {storeId && (pos.held?.has('record_sale') || pos.held?.has('request_pos_refill')) ? <PhoneRequests storeId={storeId} online={pos.online} version={pos.stateVersion} /> : null}
      {rawTables === null ? (
        <p className="text-sm text-muted">Waiting for the open tables…</p>
      ) : rows.length === 0 ? (
        <p className="rounded-2xl border border-surface-border bg-surface px-4 py-6 text-base text-muted">No table with a package is open.</p>
      ) : (
        <>
          {toCount.length > 0 ? (
            <section aria-label="Tables to count" className="space-y-2">
              <h2 className="text-lg font-semibold">Waiting to be counted</h2>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {toCount.map((t) => (
                  <li key={t.sessionId} data-table={t.sessionId} className={open?.sessionId === t.sessionId ? 'space-y-3 sm:col-span-full' : ''}>
                    {open?.sessionId === t.sessionId ? (
                      panel(t)
                    ) : (
                      <button type="button" data-erp-size="free" className={COUNT_CARD} disabled={!access.canConfirmHeads} aria-label={`${t.label}, tap to count guests`} onClick={() => show(t, 'count')}>
                        <span className="block text-lg font-bold">{shortOf(t)}</span>
                        {t.packageName ? <span className="block text-sm">{t.packageName}</span> : null}
                        {seatedFor(t.openedAt, now) ? <span className="block text-sm">{`Waiting ${seatedFor(t.openedAt, now)}`}</span> : null}
                        <span className="block text-sm font-semibold">Tap to count</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {active.length > 0 ? (
            <section aria-label="Open tables" className="space-y-2">
              <h2 className="text-lg font-semibold">Open tables</h2>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {active.map((t) => (
                  <li key={t.sessionId} data-table={t.sessionId} className={`space-y-3 rounded-2xl border border-surface-border bg-surface p-3 ${open?.sessionId === t.sessionId ? 'sm:col-span-full' : ''}`}>
                    <div>
                      <p className="text-lg font-bold">{`${t.label} · ${t.counted} pax`}</p>
                      {t.packageName || seatedFor(t.openedAt, now) ? <p className="text-sm text-muted">{[t.packageName, seatedFor(t.openedAt, now)].filter(Boolean).join(' · ')}</p> : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" data-erp-size="free" className={ACT} disabled={!access.canAsk} aria-label={`Refill, ${t.label}`} onClick={() => show(t, 'refill')}>
                        Refill
                      </button>
                      <button type="button" data-erp-size="free" className={ACT} disabled={!addon.canAdd} aria-label={`Add-on, ${t.label}`} onClick={() => show(t, 'addon')}>
                        Add-on
                      </button>
                      <button type="button" data-erp-size="free" className={ACT} aria-label={`Request change, ${t.label}`} onClick={() => show(t, 'change')}>
                        Request change
                      </button>
                    </div>
                    {panel(t)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      {!access.canAsk && !access.note ? <p className="text-sm text-muted">Your sign-in cannot ask for refills.</p> : null}
    </div>
  );
}
