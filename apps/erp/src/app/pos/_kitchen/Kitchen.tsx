'use client';

/**
 * T-529 R1 + T-668 - the Kitchen tab: reads the queue the shell polled, groups it into cards by table, and sends ✓ Serve / ✗ Cancel per line and Mark all served per
 * card to the Server Actions. A line with one left is served at once; with more than one a quantity dialog asks how many went out, and the line then shows what is
 * left ("2 Pork Belly" becomes "1 Pork Belly"). A line served for good leaves its card at once (optimistic); the next poll confirms, and a refusal brings the line
 * back with the domain's own sentence. The station filter is applied here from the same poll (one queue, no extra request) and remembered per device. Read-only without
 * `serve_pos_ticket`, and while the store tablet is offline (there is no `line.served` outbox kind: the printed tickets carry the kitchen through an outage).
 * T-671 S4 (v1): a short beep for a NEW ticket (never for a refresh; sound starts only after the first tap, so "Tap to turn on sound" shows until then) and a Recently served
 * view (last 2 hours): a read-only list, no button that changes anything (Ian: the cashier voids a wrong item).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@/components/ui';
import { usePos } from '../_shell/pos-context';
import { cancelLineAction, serveAllAction, serveLineAction } from '../kitchen/actions';
import { kitchenAccess } from './access';
import { applyPartlyServed, buildKitchenCards, rowKeyOf, stationChips, stationCounts, type KitchenTicket, type PartlyServed } from './cards';
import { KitchenBoard } from './KitchenBoard';
import { RecentlyServed } from './RecentlyServed';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { createSound, newTicketLineIds } from './new-ticket-sound';
import { CancelLineDialog, ServeQtyDialog } from './KitchenDialogs';
import { reasonsOf } from '../_orders/payloads';
import { useMenuMeta } from './use-menu-meta';
import { readStationFilter, saveStationFilter } from './station-filter';
import { StationChips } from './StationChips';

const CLOCK_MS = 15_000;
const HEADER_BTN = 'min-h-11 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function Kitchen() {
  const pos = usePos();
  const meta = useMenuMeta(pos);
  const stations = meta?.stations ?? [];
  const [stationId, setStationId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [partly, setPartly] = useState<PartlyServed>({});
  const [serveDialog, setServeDialog] = useState<string | null>(null);
  const [cancelDialog, setCancelDialog] = useState<{ lineId: string; needsPin: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [showServed, setShowServed] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [sound] = useState(createSound);
  // The line ids this screen has already seen (null until the first poll lands, so opening the screen never beeps for the board).
  const seen = useRef<Set<string> | null>(null);
  // Lines whose request is in flight: a double tap, or Mark all served over a line already being served, never sends a second request.
  const inFlight = useRef(new Set<string>());
  const tickets = (pos?.kitchenQueue ?? null) as KitchenTicket[] | null;

  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(t);
  }, []);
  // T-671 S4: sound starts after the first tap anywhere on the page (the browser's rule); until then the header shows the hint.
  useEffect(() => {
    const unlock = () => void sound.turnOn().then((on) => on && setSoundOn(true));
    unlock(); // a page the person has already tapped starts at once; otherwise this stays suspended and the tap (or a key) below does it
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });
    return () => {
      document.removeEventListener('pointerdown', unlock);
      document.removeEventListener('keydown', unlock);
    };
  }, [sound]);
  // T-671 S4 (v1: the beep is for the ACTIVE station's tickets only): a beep when a line of the SELECTED station chip that this screen has not seen shows up. Every line on the poll is
  // remembered as seen, whatever its station, so changing the chip never beeps for what is already on the board. A refresh of a row already held (same line id, or the same table's package order) is silent.
  useEffect(() => {
    if (!tickets) return;
    const mine = tickets.filter((t) => !stationId || t.stationId === stationId).map(rowKeyOf);
    if (newTicketLineIds(seen.current, mine).length > 0) sound.beep();
    seen.current = new Set(tickets.map(rowKeyOf));
  }, [tickets, sound, stationId]);
  // The remembered chip is read once the stations are known, so a retired station reads as All (never a chip that does not exist).
  const stationKey = stations.map((s) => s.id).join(',');
  useEffect(() => {
    if (stationKey) setStationId(readStationFilter(storage(), stationKey.split(',')));
  }, [stationKey]);
  // A line the server no longer lists is served for good: forget it, so a hidden set never grows over a long shift. A part-serve the poll has caught up with is forgotten too.
  useEffect(() => {
    if (!tickets) return;
    const live = new Set(tickets.map((t) => t.lineId));
    setHidden((h) => (h.size === 0 || [...h].every((id) => live.has(id)) ? h : new Set([...h].filter((id) => live.has(id)))));
    const left = new Map(tickets.map((t) => [t.lineId, t.qty]));
    setPartly((p) => {
      const keep = Object.entries(p).filter(([id, e]) => left.get(id) === e.from);
      return keep.length === Object.keys(p).length ? p : Object.fromEntries(keep);
    });
  }, [tickets]);

  const shown = useMemo(() => applyPartlyServed(tickets ?? [], partly), [tickets, partly]);
  const counts = useMemo(() => stationCounts(shown, { stations, nowMs: now, hiddenLineIds: hidden }), [shown, stations, now, hidden]);
  const cards = useMemo(() => buildKitchenCards(shown, { stations, nowMs: now, stationId, hiddenLineIds: hidden }), [shown, stations, now, stationId, hidden]);
  if (!pos) return null;
  const storeId = pos.storeId;
  const access = kitchenAccess({ held: pos.held ?? new Set(), paired: pos.paired, online: pos.online });
  const ticketOf = (lineId: string) => shown.find((t) => t.lineId === lineId);
  const nameOf = (lineId: string) => ticketOf(lineId)?.name ?? 'A line';
  const unhide = (ids: string[]) => setHidden((h) => new Set([...h].filter((id) => !ids.includes(id))));
  const hide = (ids: string[]) => setHidden((h) => new Set([...h, ...ids]));

  /** Serve `qty` of a line (`null` = everything still to serve). Everything leaves the card at once; a part only lowers the number on it. */
  const serve = async (lineId: string, qty: number | null) => {
    const t = ticketOf(lineId);
    if (!storeId || !t || inFlight.current.has(lineId)) return;
    // T-800: one Serve takes a whole package order, so every line behind its row leaves with it.
    const ids = t.groupKey === undefined ? [lineId] : shown.filter((x) => x.groupKey === t.groupKey).map((x) => x.lineId);
    const all = qty === null || qty >= t.qty;
    const serverQty = tickets?.find((x) => x.lineId === lineId)?.qty ?? t.qty;
    const before = partly[lineId];
    for (const id of ids) inFlight.current.add(id);
    setProblem(null);
    if (all) hide(ids);
    else setPartly((p) => ({ ...p, [lineId]: { from: serverQty, by: (p[lineId]?.from === serverQty ? p[lineId]!.by : 0) + (qty ?? 0) } }));
    const undo = () => {
      if (all) unhide(ids);
      else setPartly((p) => (before ? { ...p, [lineId]: before } : Object.fromEntries(Object.entries(p).filter(([id]) => id !== lineId))));
    };
    try {
      const r = await serveLineAction({ storeId, lineId, ...(all ? {} : { qty: qty ?? undefined }) });
      if (isNavigating(r)) return;
      if (!r.ok) {
        undo();
        setProblem(`${nameOf(lineId)}: ${r.error}`);
      }
    } catch (err) {
      undo();
      setProblem(actionFailureSentence(err, pos.online));
    } finally {
      for (const id of ids) inFlight.current.delete(id);
    }
  };
  // ✓ on a line with one left serves it at once; with more, the quantity dialog asks first.
  const onServe = (lineId: string) => {
    const t = ticketOf(lineId);
    if (!t) return;
    if (t.groupKey === undefined && t.qty > 1) setServeDialog(lineId);
    else void serve(lineId, null);
  };
  const cancel = async (lineId: string, reason: string, pin: string): Promise<string | null> => {
    if (!storeId) return null;
    try {
      const r = await cancelLineAction({ storeId, lineId, reason, ...(pin === '' ? {} : { pin }) });
      if (isNavigating(r)) return null;
      if (r.ok) {
        hide([lineId]);
        setCancelDialog(null);
        return null;
      }
      if (r.needsPin) setCancelDialog({ lineId, needsPin: true });
      return r.error;
    } catch (err) {
      return actionFailureSentence(err, pos.online);
    }
  };
  const allOut = async (all: string[]) => {
    const lineIds = all.filter((id) => !inFlight.current.has(id));
    if (!storeId || lineIds.length === 0) return;
    for (const id of lineIds) inFlight.current.add(id);
    setProblem(null);
    hide(lineIds);
    try {
      const r = await serveAllAction({ storeId, lineIds });
      if (isNavigating(r)) return;
      if (r.failed.length > 0) {
        unhide(r.failed.map((f) => f.lineId));
        setProblem(`${r.failed.length === 1 ? 'One line' : `${r.failed.length} lines`} did not save. ${r.failed.map((f) => `${nameOf(f.lineId)}: ${f.error}`).join(' ')}`);
      }
    } catch (err) {
      unhide(lineIds);
      setProblem(actionFailureSentence(err, pos.online));
    } finally {
      for (const id of lineIds) inFlight.current.delete(id);
    }
  };
  const choose = (id: string | null) => {
    setStationId(id);
    saveStationFilter(storage(), id);
  };
  const serveTicket = serveDialog ? ticketOf(serveDialog) : undefined;
  const cancelTicket = cancelDialog ? ticketOf(cancelDialog.lineId) : undefined;

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Kitchen</h1>
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      {access.note ? <Banner full tone="info">{access.note}</Banner> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StationChips chips={stationChips(stations)} selected={stationId} onSelect={choose} counts={counts} />
        <div className="flex flex-wrap items-center gap-2">
          {!soundOn ? (
            <button type="button" data-erp-size="free" data-kitchen-sound="hint" className={HEADER_BTN} onClick={() => void sound.turnOn().then((on) => on && setSoundOn(true))}>
              Tap to turn on sound
            </button>
          ) : null}
          <button type="button" data-erp-size="free" className={HEADER_BTN} aria-pressed={showServed} onClick={() => setShowServed((v) => !v)}>
            {showServed ? 'Back to the board' : 'Recently served'}
          </button>
          {showServed ? null : <p className="text-sm text-muted">{access.canServe ? 'Oldest first · tap ✓ when a dish goes out' : 'Oldest first'}</p>}
        </div>
      </div>
      {showServed && storeId ? (
        <RecentlyServed storeId={storeId} stationId={stationId} />
      ) : tickets === null ? (
        <p className="text-sm text-muted">Waiting for the tickets…</p>
      ) : cards.length === 0 ? (
        <p className="rounded-2xl border border-surface-border bg-surface px-4 py-6 text-base text-muted">Nothing waiting{stationId ? ' at this station' : ''}. New orders show up here.</p>
      ) : (
        <KitchenBoard cards={cards} canServe={access.canServe} onServe={onServe} onCancel={(id) => setCancelDialog({ lineId: id, needsPin: false })} onAllOut={(ids) => void allOut(ids)} />
      )}
      {serveDialog && serveTicket ? (
        <ServeQtyDialog
          key={`${serveDialog}-${serveTicket.qty}`}
          name={serveTicket.name}
          left={serveTicket.qty}
          onClose={() => setServeDialog(null)}
          onConfirm={(qty) => {
            setServeDialog(null);
            void serve(serveDialog, qty);
          }}
        />
      ) : null}
      {cancelDialog && cancelTicket ? (
        <CancelLineDialog key={cancelDialog.lineId} name={cancelTicket.name} left={cancelTicket.qty} reasons={reasonsOf(pos?.ordersSnapshot, 'kitchen_cancel')} needsPin={cancelDialog.needsPin} onClose={() => setCancelDialog(null)} onConfirm={(reason, pin) => cancel(cancelDialog.lineId, reason, pin)} />
      ) : null}
    </div>
  );
}
