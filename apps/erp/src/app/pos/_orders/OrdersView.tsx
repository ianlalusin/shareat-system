'use client';

/**
 * T-527 R2 + R5 - the Orders tab as it is drawn: the tile grid and the table panel (orders.png). Presentational: everything arrives as props from the
 * container (`Orders.tsx`) and every action leaves as a callback, so this renders the same on the server (the tests) and in the browser.
 * `readOnly` (a phone or a kitchen browser, row 447) draws the tiles and the panel with NO Seat, Take-out, Add, heads or cancel control.
 * Money is shown only as qty x unit price for the eye: the bill and its total are the Payment screen's (T-528). Tokens only; every control is 3rem or taller and opts out of the compact rule.
 */
import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { standLabel as standLabelOf } from '@shareat/domain/pos/stand-label';
import { Badge } from '@/components/ui';
import { billAskedClock, SETTLING_TAG } from './bill-asked';
import { peso } from '@/lib/format';
import { offlineFor } from '../_shell/status-pill';
import { pendingOrdersSentence } from '@shareat/domain/pos/rules-leaf';
import { HEADS_LOCK_NOTE, POS_READ_ONLY_NOTE } from './payloads';
import { PENDING_UNCHECKED_NOTE, pendingOnTill } from './pending';
import { tileClock, type ProjectedLine, type ProjectedSession, type Tile } from './project';

export interface OrdersViewProps {
  readOnly: boolean;
  tiles: Tile[];
  sessions: Record<string, ProjectedSession>;
  selectedSessionId: string | null;
  nowMs: number;
  /** T-539 S3: the snapshot's table-warning minutes. Absent or null: no tile turns red. */
  warnMinutes?: number | null;
  onSeat: () => void;
  onTakeOut: () => void;
  onSelect: (sessionId: string) => void;
  onHeads: (sessionId: string, delta: 1 | -1) => void;
  onAddItems: (sessionId: string) => void;
  /** T-778: false = the price list here has no online prices, so nothing is added to a website order's table. */
  onlinePrices?: boolean;
  /** T-775: the table's note and customer. Absent: no button. */
  onDetails?: (sessionId: string) => void;
  onCancelLine: (lineId: string, name?: string) => void;
  /** T-787: marks all that is left of a line served. Absent (no right, or the kitchen cannot be asked): no button. */
  onServe?: (lineId: string) => void;
  /** T-787: the line whose Served is being sent. */
  servingLineId?: string | null;
  /** T-787: the kitchen cannot be asked (offline, not sending, an offline sign-in): Pay and Void stay usable with a note. */
  offline?: boolean;
  /** T-528: opens the Payment screen for a table. Absent: the Pay button stays off. */
  onPay?: (sessionId: string) => void;
  /** T-528: prints the last receipt again (REPRINT). Absent or false: no button. */
  canReprint?: boolean;
  onReprint?: () => void;
  /** T-620: the "Void table" control. Absent: none. `blockedNote` set (a cashier offline): the control is drawn off and says why. */
  voidTable?: { onVoid: (sessionId: string) => void; blockedNote: string | null };
  /** T-671 S1: the manager's way past the heads lock. `note` set (offline): the button is drawn off and says why. Absent: no button. */
  unlockHeads?: { onUnlock: (sessionId: string) => void; note: string | null };
  /** T-681 H1: the cashier's correction of a COUNTED table's guests (up or down, with a reason). `note` set (offline): drawn off and says why. Absent: no button. */
  correctHeads?: { onCorrect: (sessionId: string) => void; note: string | null };
  /** T-721: the "Table code" button of an open dine-in table (the code a diner joins with). `note` set (offline): drawn off and says why. Absent: no button. */
  tableCode?: { onOpen: (sessionId: string) => void; note: string | null };
  /** T-729 S4: the "Voucher" button of an open bill (one-time promo or complaint code). `note` set (offline): drawn off and says why. Absent: no button. */
  voucher?: { onOpen: (sessionId: string) => void; note: string | null };
  /** T-734 S4: the "Loyalty" button of an open bill, beside Voucher (link a member's card, put a reward code on the bill). `note` set (offline): drawn off and says why. Absent: no button. */
  loyalty?: { onOpen: (sessionId: string) => void; note: string | null };
}

// Plain literals: the touch-target census reads them. `min-h-12` is 3rem (POS_TOUCH), `min-h-16` is 4rem; both come from the spacing scale.
const SEAT = 'min-h-16 inline-flex items-center justify-center gap-2 rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';
const TAKE_OUT = 'min-h-16 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-6 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const VOID = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-danger bg-surface px-4 text-sm font-semibold text-danger hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:cursor-not-allowed disabled:opacity-60';
const STEP = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const PAY = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const TILE = 'flex min-h-24 w-full flex-col gap-1 rounded-2xl border bg-surface p-4 text-left hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

const standLabel = (t: Tile): string => standLabelOf({ number: t.standNumber, name: t.standName });
const headsText = (t: Tile): string =>
  t.online ? 'Online order' : t.mode === 'take_out' ? 'Take-out' : `${t.headsCashier} heads${t.headsServer !== null && t.headsServer !== t.headsCashier ? ` (server counted ${t.headsServer})` : ''}`;

function TimeBar({ openedAtDevice, nowMs, warnMinutes }: { openedAtDevice: string; nowMs: number; warnMinutes: number | null }) {
  const clock = tileClock(openedAtDevice, nowMs, warnMinutes);
  const pct = warnMinutes === null ? 0 : Math.min(100, Math.round((clock.minutes / warnMinutes) * 100));
  return (
    <div className="mt-auto pt-2">
      <p className={`text-sm ${clock.warn ? 'font-semibold text-danger' : 'text-muted'}`}>
        Seated {clock.label}
        {clock.warn ? ` · over ${offlineFor((warnMinutes ?? 0) * 60_000)}` : ''}
      </p>
      <div className="mt-1 h-2 w-full rounded-full bg-closed-soft" aria-hidden="true">
        <div className={`h-2 rounded-full ${clock.warn ? 'bg-brand' : 'bg-success'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function TileCard({ tile, loaded, selected, nowMs, warnMinutes, onSelect }: { tile: Tile; loaded: boolean; selected: boolean; nowMs: number; warnMinutes: number | null; onSelect: () => void }) {
  return (
    <li>
      <button type="button" data-erp-size="free" aria-pressed={selected} className={`${TILE} ${selected ? 'border-ink bg-warning-soft' : 'border-surface-border'}`} onClick={onSelect}>
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-display text-2xl font-bold">{standLabel(tile)}</span>
          {tile.headsMismatch ? <Badge tone="warning" label={`Heads ${tile.headsCashier} vs ${tile.headsServer}`} /> : null}
          {tile.pending ? <Badge tone="info" label="Sending" /> : null}
          {tile.paid ? <Badge tone="success" label="Paid, sending" /> : null}
          {tile.billRequestedAt && !tile.paid ? <Badge tone="warning" label={SETTLING_TAG} /> : null}
        </span>
        {/* One line, never wrapping, so the grid stays even; the full sentence is the accessible label (T-528 Addendum, P1). */}
        <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-sm text-muted">
          <span className="min-w-0 truncate">
            {headsText(tile)}
            {tile.packageName ? ` · ${tile.packageName}` : tile.mode === 'dine_in' && loaded ? ' · à la carte only' : ''}
          </span>
          {tile.needsHeads ? (
            <span role="note" className="shrink-0 truncate" aria-label="Heads not checked yet. The server confirms the count at the stand." title="Heads not checked yet. The server confirms the count at the stand.">
              Heads: not checked
            </span>
          ) : null}
        </span>
        <TimeBar openedAtDevice={tile.openedAtDevice} nowMs={nowMs} warnMinutes={warnMinutes} />
      </button>
    </li>
  );
}

/** T-787: the Served button of one line. */
function ServedButton({ name, busy, onServe }: { name: string; busy: boolean; onServe: () => void }) {
  return (
    <button type="button" data-erp-size="free" className={SECONDARY} disabled={busy} aria-disabled={busy} aria-label={`Served ${name}`} onClick={onServe}>
      Served
    </button>
  );
}

function LineRow({ line, readOnly, onCancel, onServe, serving }: { line: ProjectedLine; readOnly: boolean; onCancel: () => void; onServe?: () => void; serving: boolean }) {
  const served = line.servedQty ?? 0;
  const rest = line.qty - served;
  // A part-served line offers only the rest (the served part stays on the bill); nothing left, nothing to cancel.
  const cancellable = !readOnly && !line.cancelled && !line.extraHeads && line.kitchenStatus === 'queued' && rest > 0;
  const servable = !readOnly && !line.cancelled && !line.extraHeads && !line.pending && line.kitchenStatus === 'queued' && rest > 0;
  return (
    <li className="flex items-start justify-between gap-3 border-b border-surface-border py-3">
      <div className="min-w-0">
        <p className={`text-sm font-semibold ${line.cancelled ? 'text-muted line-through' : ''}`}>
          {line.qty} × {line.name}
        </p>
        {line.optionNames.length > 0 ? <p className="text-xs text-muted">{line.optionNames.join(', ')}</p> : null}
        {line.note ? <p className="text-xs text-muted">Note: {line.note}</p> : null}
        <p className="mt-1 flex flex-wrap items-center gap-2">
          {line.cancelled ? (
            <Badge tone="closed" label="Cancelling…" />
          ) : line.kitchenStatus === 'served' ? (
            <Badge tone="success" label="Served" />
          ) : line.pending ? (
            <Badge tone="warning" label="Queued" />
          ) : null}
          {line.pending ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-info" />
              Sending
            </span>
          ) : null}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        {line.unitPrice !== null ? (
          <p className={`text-sm tabular-nums ${line.cancelled ? 'text-muted line-through' : ''}`}>
            {line.qty} × {peso(line.unitPrice)}
          </p>
        ) : null}
        {cancellable ? (
          <button type="button" data-erp-size="free" className={SECONDARY} aria-label={served > 0 ? `Cancel the rest of ${line.name}` : `Cancel ${line.name}`} onClick={onCancel}>
            {served > 0 ? `Cancel the rest (${rest})` : 'Cancel'}
          </button>
        ) : null}
        {servable && onServe ? <ServedButton name={line.name} busy={serving} onServe={onServe} /> : null}
      </div>
    </li>
  );
}

interface PanelProps {
  onDetails?: () => void;
  tile: Tile;
  session: ProjectedSession | undefined;
  readOnly: boolean;
  nowMs: number;
  onHeads: (delta: 1 | -1) => void;
  onAddItems: () => void;
  onlinePrices: boolean;
  onCancelLine: (lineId: string, name?: string) => void;
  onServe?: (lineId: string) => void;
  servingLineId?: string | null;
  offline?: boolean;
  onPay?: () => void;
  onVoid?: () => void;
  voidBlockedNote?: string | null;
  onUnlockHeads?: () => void;
  unlockNote?: string | null;
  onCorrectHeads?: () => void;
  correctNote?: string | null;
  onTableCode?: () => void;
  tableCodeNote?: string | null;
  onVoucher?: () => void;
  voucherNote?: string | null;
  onLoyalty?: () => void;
  loyaltyNote?: string | null;
}

function Panel({ tile, session, readOnly, nowMs, onHeads, onDetails, onAddItems, onlinePrices, onCancelLine, onServe, servingLineId, offline, onPay, onVoid, voidBlockedNote, onUnlockHeads, unlockNote, onCorrectHeads, correctNote, onTableCode, tableCodeNote, onVoucher, voucherNote, onLoyalty, loyaltyNote }: PanelProps) {
  const lines = session?.lines.filter((l) => !l.cancelled) ?? [];
  // T-671 S1 (v1 pending_verification): a dine-in package table is not billed until a server has counted the heads.
  const headsLock = tile.needsHeads && tile.paid !== true;
  // T-787: a dine-in table with a pending order is neither paid nor voided; when the kitchen cannot be asked the till only reminds.
  const checked = !readOnly && tile.mode === 'dine_in' && tile.paid !== true && session !== undefined;
  const noAdding = tile.online === true && !onlinePrices;
  const held = checked && !offline ? pendingOrdersSentence(pendingOnTill(session)) : null;
  // Refills are never on the bill, so they are not among the lines: they get their own rows here, or the cashier could not clear them.
  const offBill = checked ? (session.waiting?.lines ?? []).filter((w) => !session.lines.some((l) => l.id === w.id)) : [];
  const canPay = onPay !== undefined && tile.paid !== true && session?.loaded === true && lines.length > 0 && !headsLock && held === null;
  const clock = tileClock(tile.openedAtDevice, nowMs, null); // the panel shows only the label
  return (
    <aside aria-label={`${standLabel(tile)} order`} className="flex flex-col rounded-2xl border border-surface-border bg-surface p-4 lg:w-96 lg:shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-2xl font-bold">{standLabel(tile)}</h2>
        {tile.headsMismatch ? <Badge tone="warning" label={`Heads ${tile.headsCashier} vs ${tile.headsServer}`} /> : null}
        {tile.billRequestedAt && !tile.paid ? <Badge tone="warning" label={`${SETTLING_TAG} ${billAskedClock(tile.billRequestedAt)}`.trim()} /> : null}
      </div>
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {headsText(tile)} · seated {clock.label}
          {tile.needsHeads ? ' · heads not checked' : ''}
        </p>
        {!readOnly && tile.mode === 'dine_in' ? (
          <div className="flex items-center gap-2" role="group" aria-label="Heads">
            <button type="button" data-erp-size="free" className={STEP} aria-label="Fewer heads" onClick={() => onHeads(-1)}>
              −
            </button>
            <span className="min-w-8 text-center text-lg font-semibold tabular-nums">{tile.headsCashier}</span>
            <button type="button" data-erp-size="free" className={STEP} aria-label="More heads" onClick={() => onHeads(1)}>
              +
            </button>
          </div>
        ) : null}
      </div>
      {!readOnly && onCorrectHeads && tile.mode === 'dine_in' && tile.headsServer !== null && tile.paid !== true ? (
        <div className="mt-2 space-y-1">
          <button type="button" data-erp-size="free" className={SECONDARY} disabled={!!correctNote} aria-disabled={!!correctNote} onClick={onCorrectHeads}>
            Correct guest count
          </button>
          {correctNote ? <p className="text-xs text-muted">{correctNote}</p> : null}
        </div>
      ) : null}
      {!readOnly && onTableCode && tile.mode === 'dine_in' && tile.paid !== true ? (
        <div className="mt-2 space-y-2">
          <button type="button" data-erp-size="free" className={SECONDARY} disabled={!!tableCodeNote} aria-disabled={!!tableCodeNote} onClick={onTableCode}>
            Table code
          </button>
          {tableCodeNote ? <p className="text-xs text-muted">{tableCodeNote}</p> : null}
        </div>
      ) : null}
      {session && !session.loaded ? <p className="mt-4 text-sm text-muted">Loading this table…</p> : null}
      {session && session.loaded && session.lines.length === 0 ? <p className="mt-4 text-sm text-muted">Nothing ordered yet.</p> : null}
      {session && session.lines.length > 0 ? (
        <ul className="mt-2">
          {session.lines.map((l) => (
            <LineRow key={l.id} line={l} readOnly={readOnly} onCancel={() => onCancelLine(l.id)} {...(onServe ? { onServe: () => onServe(l.id) } : {})} serving={servingLineId === l.id} />
          ))}
        </ul>
      ) : null}
      {offBill.length > 0 ? (
        <ul aria-label="Refills not served">
          {offBill.map((w) => (
            <li key={w.id} className="flex items-center justify-between gap-4 border-b border-surface-border py-2">
              <p className="min-w-0 text-sm font-semibold">{w.name}</p>
              <div className="flex shrink-0 flex-col items-end gap-2">
                <button type="button" data-erp-size="free" className={SECONDARY} aria-label={`Cancel ${w.name}`} onClick={() => onCancelLine(w.id, w.name)}>
                  Cancel
                </button>
                {onServe ? <ServedButton name={w.name} busy={servingLineId === w.id} onServe={() => onServe(w.id)} /> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {readOnly ? null : (
        <div className="mt-4 flex flex-col gap-3">
          <button type="button" data-erp-size="free" className={`${SECONDARY} disabled:cursor-not-allowed disabled:opacity-60`} disabled={noAdding} aria-disabled={noAdding} onClick={onAddItems}>
            Add items
          </button>
          {noAdding ? <p className="text-xs text-muted">Needs internet.</p> : null}
          {onDetails && tile.paid !== true ? (
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={onDetails}>
              Details
            </button>
          ) : null}
          {/* T-778: the server takes no voucher on a website order. */}
          {onVoucher && tile.paid !== true && !tile.online ? (
            <div className="space-y-2">
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={!!voucherNote} aria-disabled={!!voucherNote} onClick={onVoucher}>
                Voucher
              </button>
              {voucherNote ? <p className="text-xs text-muted">{voucherNote}</p> : null}
            </div>
          ) : null}
          {onLoyalty && tile.paid !== true ? (
            <div className="space-y-2">
              <button type="button" data-erp-size="free" className={SECONDARY} disabled={!!loyaltyNote} aria-disabled={!!loyaltyNote} onClick={onLoyalty}>
                Loyalty
              </button>
              {loyaltyNote ? <p className="text-xs text-muted">{loyaltyNote}</p> : null}
            </div>
          ) : null}
          <button type="button" data-erp-size="free" className={PAY} disabled={!canPay} aria-disabled={!canPay} onClick={onPay}>
            {tile.paid ? 'Paid, sending' : 'Pay'}
          </button>
          {headsLock && lines.length > 0 ? (
            <div className="space-y-2">
              <p role="status" className="text-sm font-semibold text-warning-ink">{HEADS_LOCK_NOTE}</p>
              {onUnlockHeads ? (
                <button type="button" data-erp-size="free" className={SECONDARY} disabled={!!unlockNote} aria-disabled={!!unlockNote} onClick={onUnlockHeads}>
                  Manager unlock
                </button>
              ) : null}
              {unlockNote ? <p className="text-xs text-muted">{unlockNote}</p> : null}
            </div>
          ) : null}
          {/* T-778: a website order's table is cancelled with its order, never voided here. */}
          {tile.online && tile.paid !== true ? (
            <Link href="/pos/online" data-erp-size="free" className={VOID} title="Cancel it from Online orders">
              Online
            </Link>
          ) : onVoid && tile.paid !== true ? (
            <>
              <button type="button" data-erp-size="free" className={VOID} disabled={!!voidBlockedNote || held !== null} aria-disabled={!!voidBlockedNote || held !== null} onClick={onVoid}>
                Void table
              </button>
              {voidBlockedNote ? <p className="text-xs text-muted">{voidBlockedNote}</p> : null}
            </>
          ) : null}
          {held ? <p role="status" className="text-sm font-semibold text-warning-ink">{held}</p> : null}
          {checked && offline ? <p className="text-xs text-muted">{PENDING_UNCHECKED_NOTE}</p> : null}
        </div>
      )}
    </aside>
  );
}

export function OrdersView(p: OrdersViewProps) {
  const selected = p.tiles.find((t) => t.sessionId === p.selectedSessionId) ?? null;
  const heads = p.tiles.reduce((n, t) => n + t.headsCashier, 0);
  const panelRef = useRef<HTMLDivElement>(null);
  const prevSelected = useRef<string | null>(p.selectedSessionId);
  useEffect(() => {
    const changed = p.selectedSessionId !== null && p.selectedSessionId !== prevSelected.current;
    prevSelected.current = p.selectedSessionId;
    if (!changed || window.innerWidth >= 1024) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }, [p.selectedSessionId]);
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <section aria-labelledby="pos-orders-title" className="min-w-0 flex-1">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 id="pos-orders-title" className="font-display text-3xl font-bold">
              Open orders
            </h1>
            <p className="text-sm text-muted">
              {p.tiles.length} open · {heads} heads
            </p>
          </div>
          {p.readOnly ? null : (
            <div className="flex flex-wrap gap-3">
              {p.canReprint && p.onReprint ? (
                <button type="button" data-erp-size="free" className={TAKE_OUT} onClick={p.onReprint}>
                  Reprint last receipt
                </button>
              ) : null}
              <button type="button" data-erp-size="free" className={TAKE_OUT} onClick={p.onTakeOut}>
                Take-out
              </button>
              <button type="button" data-erp-size="free" className={SEAT} onClick={p.onSeat}>
                Seat a party
              </button>
            </div>
          )}
        </div>
        {p.readOnly ? <p className="mt-3 rounded-2xl bg-info-soft px-4 py-3 text-sm font-semibold text-info">{POS_READ_ONLY_NOTE}</p> : null}
        {p.tiles.length === 0 ? (
          <p className="mt-6 text-sm text-muted">No open orders.</p>
        ) : (
          <ul className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {p.tiles.map((t) => (
              <TileCard key={t.sessionId} tile={t} loaded={p.sessions[t.sessionId]?.loaded === true} selected={t.sessionId === p.selectedSessionId} nowMs={p.nowMs} warnMinutes={p.warnMinutes ?? null} onSelect={() => p.onSelect(t.sessionId)} />
            ))}
          </ul>
        )}
      </section>
      {selected ? (
        <div ref={panelRef} className="w-full lg:w-auto lg:shrink-0">
          <Panel
            tile={selected}
            session={p.sessions[selected.sessionId]}
            readOnly={p.readOnly}
            nowMs={p.nowMs}
            onHeads={(d) => p.onHeads(selected.sessionId, d)}
            onAddItems={() => p.onAddItems(selected.sessionId)}
            onlinePrices={p.onlinePrices !== false}
            onDetails={p.onDetails ? () => p.onDetails!(selected.sessionId) : undefined}
            onCancelLine={p.onCancelLine}
            {...(p.onServe ? { onServe: p.onServe } : {})}
            servingLineId={p.servingLineId ?? null}
            offline={p.offline === true}
            {...(p.onPay ? { onPay: () => p.onPay!(selected.sessionId) } : {})}
            {...(p.unlockHeads ? { onUnlockHeads: () => p.unlockHeads!.onUnlock(selected.sessionId), unlockNote: p.unlockHeads.note } : {})}
            {...(p.correctHeads ? { onCorrectHeads: () => p.correctHeads!.onCorrect(selected.sessionId), correctNote: p.correctHeads.note } : {})}
            {...(p.voucher ? { onVoucher: () => p.voucher!.onOpen(selected.sessionId), voucherNote: p.voucher.note } : {})}
            {...(p.loyalty ? { onLoyalty: () => p.loyalty!.onOpen(selected.sessionId), loyaltyNote: p.loyalty.note } : {})}
            {...(p.tableCode ? { onTableCode: () => p.tableCode!.onOpen(selected.sessionId), tableCodeNote: p.tableCode.note } : {})}
            {...(p.voidTable ? { onVoid: () => p.voidTable!.onVoid(selected.sessionId), voidBlockedNote: p.voidTable.blockedNote } : {})}
          />
        </div>
      ) : null}
    </div>
  );
}
