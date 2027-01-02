'use client';

/**
 * T-527 R3, R5 - the three dialogs of the Orders tab: seat a party (new-order.png), take-out, add items to a table, and cancel a line.
 * Each one only collects choices; the container turns them into ONE outbox event and closes the dialog when the save worked. Tap, never type (row 371):
 * the one typed field is the optional note, or the optional take-out name, or the reason when the cashier picks "Other".
 */
import { standLabel } from '@shareat/domain/pos/stand-label';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Dialog, SignalTip } from '@/components/ui';
import { ActionIcon } from '@/components/ui/action-icons';
import { ItemsSoFar, ItemsSoFarTotal } from './ItemsSoFar';
import { MenuPicker } from './MenuPicker';
import type { MenuLike } from './menu-filter';
import { CANCEL_REASON_MAX, CANCEL_REASON_MIN, HEADS_MAX, HEADS_MIN, TAKE_OUT_NAME_MAX, type CartLine, type SeatingFields } from './payloads';
import { CUSTOMER_ADDRESS_MAX, CUSTOMER_NAME_MAX, CUSTOMER_TIN_MAX, SEATING_COUNT_QTY_MAX, SEATING_NOTE_MAX } from '@shareat/domain/pos/rules-leaf';
import { countsOf, takeOutHint } from './seating';
import { ALL_TABLES_TAKEN, OFFLINE_TABLES, seatStandChoices, UNREAD_TABLES, WAITING_TABLES, type OpenTables, type Tile } from './project';
import { useHoldSheetOpen } from '../_lobby/sheet-open';
import { LineApprovalField } from '../_shell/LineApprovalField';
import type { LineApprovalMode } from '../_shell/line-approval';

/** UI starting value for the seat dialog's heads stepper (from the design); not a business setting. */
const START_HEADS = 2;

// Plain literals: the touch-target census reads them.
/** POS-FIX: the picker says Table (not Stand): "Table 1", or the table's own name when it has one. */
const pickerLabel = (s: { number: number; name: string | null }): string => (s.name?.trim() ? `${s.number} · ${s.name.trim()}` : `Table ${s.number}`);
const STAND = 'min-h-12 min-w-12 shrink-0 snap-start rounded-2xl border px-3 text-lg font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const STEP = 'min-h-12 min-w-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface text-xl font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const SEND = 'min-h-16 w-full inline-flex items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CLOSE = 'min-h-12 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-6 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const REASON = 'min-h-12 w-full rounded-2xl border px-4 text-left text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const DETAILS = 'min-h-12 rounded-2xl border px-4 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const COUNTER = 'flex max-w-full items-center';
const FIELD = 'min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const chosen = 'border-ink bg-warning-soft text-ink';
const idle = 'border-surface-border bg-surface text-ink hover:bg-canvas';

export type OrderDialogMode = { kind: 'seat' } | { kind: 'take_out' } | { kind: 'add'; sessionId: string; label: string; heads: number; packageOpen: boolean; takeOut: boolean; /** T-778: a website order's table. */ online?: boolean };
export interface OrderSend {
  standId: string | null;
  heads: number;
  cart: CartLine[];
  name: string;
  /** T-775: the seat sheet only. */
  seating?: SeatingFields;
}

export interface DetailValues {
  note: string;
  name: string;
  tin: string;
  address: string;
}
const DETAIL_FIELDS: { key: keyof DetailValues; label: string; max: number }[] = [
  { key: 'note', label: 'Note', max: SEATING_NOTE_MAX },
  { key: 'name', label: 'Name', max: CUSTOMER_NAME_MAX },
  { key: 'tin', label: 'TIN', max: CUSTOMER_TIN_MAX },
  { key: 'address', label: 'Address', max: CUSTOMER_ADDRESS_MAX },
];
function DetailInputs({ values, onChange }: { values: DetailValues; onChange: (v: DetailValues) => void }) {
  return (
    <div className="space-y-4">
      {DETAIL_FIELDS.map((f) => (
        <label key={f.key} className="block space-y-2 text-sm font-semibold text-muted">
          <span className="block">{f.label}</span>
          <input type="text" data-erp-size="free" autoComplete="off" className={FIELD} value={values[f.key]} onChange={(e) => onChange({ ...values, [f.key]: e.target.value.slice(0, f.max) })} />
        </label>
      ))}
    </div>
  );
}

/** T-775: correct the note and the customer while the table is open. The counts are not here: extra rice is a refill. */
export function DetailsDialog({ label, values, onClose, onConfirm }: { label: string; values: DetailValues; onClose: () => void; onConfirm: (changed: Partial<DetailValues>) => Promise<string | null> }) {
  const [opened] = useState(values);
  const [draft, setDraft] = useState(values);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    const changed = (Object.keys(draft) as (keyof DetailValues)[]).filter((k) => draft[k].trim() !== opened[k].trim());
    const message = await onConfirm(Object.fromEntries(changed.map((k) => [k, draft[k]])));
    setBusy(false);
    if (message) setError(message);
    else onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Details · ${label}`}
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={busy} aria-disabled={busy} onClick={confirm}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      }
    >
      <DetailInputs values={draft} onChange={setDraft} />
    </Dialog>
  );
}

/** `at` is the shell's menu clock (T-559): the picker and the items-so-far price at that instant and flip at each daypart boundary. */
/** T-644 S2: a lobby party seated through this same sheet: its size and the lines that matched the menu start filled in, and the rest are listed for the cashier to tap in. */
export interface SeatPrefill {
  title: string;
  heads: number;
  cart: CartLine[];
  byHand: string[];
  /** T-775: the party's or reservation's name, filled into Details. */
  name?: string;
}

export function OrderDialog({ mode, menu, stands, tiles, onClose, onSend, at, prefill, headsMax = HEADS_MAX, countLabels = [], openTables = 'read' }: { /** Whether the list of free tables can be trusted yet. */ openTables?: OpenTables; /** T-741 S2: the rule pos.party_size_max (from the snapshot). */ headsMax?: number; /** T-775: what the store counts at seating. */ countLabels?: readonly string[]; mode: OrderDialogMode; menu: MenuLike | null; stands: { id: string; number: number; /** T-655: the optional table name. */ name?: string | null }[]; tiles: Tile[]; onClose: () => void; onSend: (o: OrderSend) => Promise<string | null>; at?: Date; prefill?: SeatPrefill }) {
  const [standId, setStandId] = useState<string | null>(null);
  const [heads, setHeads] = useState(prefill?.heads ?? START_HEADS);
  const [cart, setCart] = useState<CartLine[]>(prefill?.cart ?? []);
  const [name, setName] = useState('');
  const [details, setDetails] = useState<DetailValues>({ note: '', name: prefill?.name?.slice(0, CUSTOMER_NAME_MAX) ?? '', tin: '', address: '' });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [touched, setTouched] = useState<Record<string, number>>({});
  const counts = countsOf(countLabels, heads, touched);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seat = mode.kind === 'seat';
  // The tiles as they stood at Send: the cashier's own order must not read as somebody else taking the table.
  const [sentTiles, setSentTiles] = useState<Tile[] | null>(null);
  const shownTiles = sentTiles ?? tiles;
  const free = seatStandChoices(stands, shownTiles);
  const waiting = openTables === 'waiting';
  const standFree = !waiting && free.some((s) => s.id === standId);
  const [taken, setTaken] = useState<string | null>(null);
  useEffect(() => {
    if (standId === null || waiting || seatStandChoices(stands, shownTiles).some((s) => s.id === standId)) return;
    const gone = stands.find((s) => s.id === standId);
    setTaken(`${gone?.name?.trim() || (gone ? `Table ${gone.number}` : 'That table')} was just taken. Pick another.`);
    setStandId(null);
  }, [standId, stands, shownTiles, waiting]);
  useHoldSheetOpen(); // T-644 S3: while this sheet is open the birthday prompt is a banner, never a dialog over a half-built order
  const heading = useRef<HTMLHeadingElement>(null);
  const standButtons = useRef(new Map<string, HTMLButtonElement>());
  // Addendum 2: the stand row slides sideways, so the chosen stand is brought into view whenever the choice changes (never on open: nothing is chosen yet).
  useEffect(() => {
    if (standId !== null) standButtons.current.get(standId)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [standId]);
  // Not a Dialog, so it keeps a Dialog's keyboard manners (T-527b): focus starts inside it, and Escape closes it like Cancel, but only when that loses
  // nothing: not while saving, and not with items picked (Cancel is the explicit way out). An open choice sheet takes Escape first (it calls preventDefault).
  const guard = useRef({ busy: false, items: 0, close: onClose });
  useEffect(() => {
    guard.current = { busy, items: cart.length, close: onClose };
  });
  useEffect(() => {
    heading.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || guard.current.busy || guard.current.items > 0) return;
      guard.current.close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const hint = mode.kind === 'seat' ? (standFree ? null : 'Pick a table first.') : mode.kind === 'take_out' ? takeOutHint(cart.length, name) : cart.length === 0 ? 'Pick at least one item first.' : null;
  const ready = hint === null;
  const title = seat ? (prefill?.title ?? 'Seat a party') : mode.kind === 'take_out' ? 'Take-out' : `Add items · ${mode.label}`;
  const send = async () => {
    setBusy(true);
    setError(null);
    if (seat) setSentTiles(tiles);
    const message = await onSend({ standId, heads: mode.kind === 'add' ? mode.heads : mode.kind === 'take_out' ? 0 : heads, cart, name, ...(seat ? { seating: { counts, ...details } } : {}) });
    setBusy(false);
    if (message) {
      setSentTiles(null);
      setError(message);
    } else onClose();
  };
  const sendLabel = seat ? 'Start order · send to kitchen' : mode.kind === 'take_out' ? 'Send take-out order' : 'Send to kitchen';
  const pickedStand = stands.find((s) => s.id === standId);
  const asideTitle = seat ? (pickedStand ? `${standLabel(pickedStand)} · new` : 'New order') : mode.kind === 'take_out' ? 'Take-out · new' : mode.label;
  // The arrow keys walk the row from the table that has focus, stopping at both ends.
  const walkStands = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const from = free.findIndex((c) => standButtons.current.get(c.id) === e.target);
    const base = from >= 0 ? from : free.findIndex((c) => c.id === standId);
    const next = free[base + (e.key === 'ArrowRight' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    setStandId(next.id);
    setTaken(null);
    standButtons.current.get(next.id)?.focus();
  };
  const pickerHeads = mode.kind === 'add' ? mode.heads : mode.kind === 'take_out' ? null : heads;
  // A panel under the shell's header, not a full-screen cover: the status pill and the tabs stay in view the whole time (T-527b).
  return (
    <section aria-label={title} className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <div className="min-w-0 flex-1 space-y-5 rounded-2xl border border-surface-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 ref={heading} tabIndex={-1} className="font-display text-3xl font-bold focus:outline-none">{title}</h2>
          <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>
            Cancel
          </button>
        </div>
        {seat ? (
          <section aria-label="Table" className="space-y-3">
            <h3 className="text-sm font-semibold text-muted">Table</h3>
            {waiting ? <p className="text-sm text-muted">{WAITING_TABLES}</p> : null}
            {!waiting && free.length > 0 ? (
              <div className="relative flex flex-nowrap gap-2 overflow-x-auto snap-x snap-mandatory pb-2 [scrollbar-width:thin]" onKeyDown={walkStands}>
                {free.map((s) => (
                  <button
                    key={s.id}
                    ref={(el) => {
                      if (el) standButtons.current.set(s.id, el);
                      else standButtons.current.delete(s.id);
                    }}
                    type="button"
                    data-erp-size="free"
                    aria-pressed={s.id === standId}
                    aria-label={pickerLabel(s)}
                    className={`${STAND} ${s.id === standId ? 'border-ink bg-ink text-canvas' : idle}`}
                    onClick={() => {
                      setStandId(s.id);
                      setTaken(null);
                    }}
                  >
                    {s.name?.trim() ? `${s.number} · ${s.name.trim()}` : s.number}
                  </button>
                ))}
              </div>
            ) : null}
            {openTables === 'offline' ? <p className="text-sm text-muted">{OFFLINE_TABLES}</p> : null}
            {openTables === 'unread' ? <p className="text-sm text-muted">{UNREAD_TABLES}</p> : null}
            {!waiting && stands.length > 0 && free.length === 0 ? <p className="text-sm font-semibold">{ALL_TABLES_TAKEN}</p> : null}
            {taken ? <p role="status" className="text-sm font-semibold text-warning-ink">{taken}</p> : null}
            {stands.length === 0 ? <p className="text-sm text-muted">This store has no stands yet. A manager adds them in the ERP.</p> : null}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className={COUNTER} role="group" aria-label="Heads">
                <span className="mr-2 text-sm font-semibold text-muted">Heads</span>
                <button type="button" data-erp-size="free" className={STEP} aria-label="Fewer heads" disabled={heads <= HEADS_MIN} onClick={() => setHeads((h) => Math.max(HEADS_MIN, h - 1))}>
                  −
                </button>
                <span className="min-w-8 text-center text-xl font-semibold tabular-nums">{heads}</span>
                <button type="button" data-erp-size="free" className={STEP} aria-label="More heads" disabled={heads >= headsMax} onClick={() => setHeads((h) => Math.min(headsMax, h + 1))}>
                  +
                </button>
              </div>
              {counts.map((c) => (
                <div key={c.label} className={COUNTER} role="group" aria-label={c.label}>
                  <span className="mr-2 min-w-0 text-sm font-semibold text-muted">{c.label}</span>
                  <button type="button" data-erp-size="free" className={STEP} aria-label={`Fewer ${c.label}`} disabled={c.qty <= 0} onClick={() => setTouched((t) => ({ ...t, [c.label]: c.qty - 1 }))}>
                    −
                  </button>
                  <span data-qty className="min-w-8 text-center text-xl font-semibold tabular-nums">{c.qty}</span>
                  <button type="button" data-erp-size="free" className={STEP} aria-label={`More ${c.label}`} disabled={c.qty >= SEATING_COUNT_QTY_MAX} onClick={() => setTouched((t) => ({ ...t, [c.label]: c.qty + 1 }))}>
                    +
                  </button>
                </div>
              ))}
              <button type="button" data-erp-size="free" className={`${DETAILS} ${idle}`} aria-expanded={detailsOpen} onClick={() => setDetailsOpen((o) => !o)}>
                Details
              </button>
            </div>
            <p className="text-xs text-muted">The server confirms the count at the stand; the higher number is billed.</p>
            {detailsOpen ? <DetailInputs values={details} onChange={setDetails} /> : null}
          </section>
        ) : null}
        {mode.kind === 'take_out' ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Name</span>
            <input type="text" data-erp-size="free" className={FIELD} value={name} onChange={(e) => setName(e.target.value.slice(0, TAKE_OUT_NAME_MAX))} />
          </label>
        ) : null}
        {menu ? (
          <MenuPicker menu={menu} packageOpen={mode.kind === 'add' ? mode.packageOpen : false} hidePackages={mode.kind === 'take_out' || (mode.kind === 'add' && (mode.takeOut || mode.packageOpen))} heads={pickerHeads} cart={cart} onChange={setCart} at={at} />
        ) : (
          <p className="text-sm text-muted">The menu is not on this tablet yet. It loads once the tablet has been online.</p>
        )}
      </div>
      <aside aria-label="New order summary" className="flex flex-col gap-4 rounded-2xl border border-surface-border bg-surface p-4 lg:w-72 lg:shrink-0 xl:w-96">
        <h2 className="font-display text-2xl font-bold">{asideTitle}</h2>
        {seat && prefill && prefill.byHand.length > 0 ? (
          <ul aria-label="Tap in by hand" className="space-y-1 rounded-2xl border border-surface-border bg-canvas p-3 text-sm text-muted">
            {prefill.byHand.map((line, n) => (
              <li key={`${n}-${line}`}>{line}</li>
            ))}
          </ul>
        ) : null}
        {menu ? <ItemsSoFar cart={cart} menu={menu} heads={pickerHeads} onChange={setCart} pinTotal at={at} /> : null}
        {/* Pinned: the running total and the Send button stay in view however long the list grows (T-528 Addendum, P1). */}
        <div className="sticky bottom-0 -mx-4 -mb-4 space-y-3 rounded-b-2xl bg-surface px-4 pb-4">
          {menu ? <ItemsSoFarTotal cart={cart} menu={menu} heads={pickerHeads} at={at} /> : null}
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={send}>
            {busy ? 'Saving…' : sendLabel}
          </button>
          {hint ? <p className="text-center text-xs text-muted">{hint}</p> : null}
        </div>
      </aside>
    </section>
  );
}

/** T-576: `approvalMode` pin = the store asks for a manager PIN (it goes with the reason); review = offline, goes ahead with a "needs manager review" note. */
export function CancelLineDialog({ lineName, reasons, approvalMode = 'none', onClose, onConfirm }: { lineName: string; /** The company's cancel-a-line reasons, "Other" last (`reasonsOf`). */ reasons: readonly string[]; approvalMode?: LineApprovalMode; onClose: () => void; onConfirm: (reason: string, pin: string) => Promise<string | null> }) {
  const [pin, setPin] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typed = other.trim();
  const reason = pick === 'Other' ? typed : pick;
  const ready = reason !== null && reason.length >= CANCEL_REASON_MIN && !(approvalMode === 'pin' && pin === '');
  const confirm = async () => {
    if (!reason) return;
    setBusy(true);
    const message = await onConfirm(reason, approvalMode === 'pin' ? pin : '');
    setBusy(false);
    if (message) setError(message);
    else onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Cancel this line?"
      description={lineName}
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={confirm}>
            Cancel this line
          </button>
        </div>
      }
    >
      <div className="space-y-2" role="group" aria-label="Reason">
        {reasons.map((r) => (
          <button key={r} type="button" data-erp-size="free" aria-pressed={pick === r} className={`${REASON} ${pick === r ? chosen : idle}`} onClick={() => setPick(r)}>
            {r}
          </button>
        ))}
        {pick === 'Other' ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Reason</span>
            <input type="text" data-erp-size="free" autoFocus className={FIELD} value={other} onChange={(e) => setOther(e.target.value.slice(0, CANCEL_REASON_MAX))} />
          </label>
        ) : null}
        <LineApprovalField mode={approvalMode} pin={pin} onPin={setPin} />
      </div>
    </Dialog>
  );
}

/**
 * T-620 / T-671 S2: void a whole unpaid table with a reason only (Ian: "Like v1: reason only") - any cashier, online or offline, no PIN. The server's refusal sentence (table already paid)
 * comes back from `onConfirm` and the table stays.
 */
export function VoidStandDialog({ label, reasons, onClose, onConfirm }: { label: string; /** The company's void-a-table reasons, "Other" last (`reasonsOf`). */ reasons: readonly string[]; onClose: () => void; onConfirm: (reason: string) => Promise<string | null> }) {
  const [pick, setPick] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const typed = other.trim();
  const reason = pick === 'Other' ? typed : pick;
  const ready = reason !== null && reason.length >= CANCEL_REASON_MIN;
  const confirm = async () => {
    if (!reason) return;
    setBusy(true);
    const message = await onConfirm(reason);
    setBusy(false);
    if (message) setError(message);
    else onClose();
  };
  return (
    <Dialog
      open
      // T-787: Confirm may be asking the server; closing then would void a table the cashier thinks was left alone.
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`Void ${label}?`}
      description="This cannot be undone."
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={confirm}>
            {busy ? 'Saving…' : 'Void table'}
          </button>
        </div>
      }
    >
      <div className="space-y-2" role="group" aria-label="Reason">
        {reasons.map((r) => (
          <button key={r} type="button" data-erp-size="free" aria-pressed={pick === r} className={`${REASON} ${pick === r ? chosen : idle}`} onClick={() => setPick(r)}>
            {r}
          </button>
        ))}
        {pick === 'Other' ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Reason</span>
            <input type="text" data-erp-size="free" autoFocus className={FIELD} value={other} onChange={(e) => setOther(e.target.value.slice(0, CANCEL_REASON_MAX))} />
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * T-671 S1: a manager opens the bill of a table no server has counted heads for (v1's bill lock has no way round; this one is audited). A reason from a short list, and the manager's PIN
 * unless the signed-in person may approve. The server's sentence (wrong PIN, no internet) comes back from `onConfirm` and the dialog stays.
 */
export function UnlockHeadsDialog({ label, reasons, needsPin, onClose, onConfirm }: { label: string; /** The company's unlock-a-bill reasons, "Other" last (`reasonsOf`). */ reasons: readonly string[]; needsPin: boolean; onClose: () => void; onConfirm: (reason: string, pin: string) => Promise<string | null> }) {
  const [pin, setPin] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason = pick === 'Other' ? other.trim() : pick;
  const ready = reason !== null && reason.length >= CANCEL_REASON_MIN && !(needsPin && pin === '');
  const confirm = async () => {
    if (!reason) return;
    setBusy(true);
    const message = await onConfirm(reason, needsPin ? pin : '');
    setBusy(false);
    if (message) setError(message);
    else onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Unlock the bill for ${label}?`}
      description="No server has counted the heads yet. Unlocking bills the cashier's count. It is recorded with your reason."
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={confirm}>
            {busy ? 'Unlocking…' : 'Unlock bill'}
          </button>
        </div>
      }
    >
      <div className="space-y-2" role="group" aria-label="Reason">
        {reasons.map((r) => (
          <button key={r} type="button" data-erp-size="free" aria-pressed={pick === r} className={`${REASON} ${pick === r ? chosen : idle}`} onClick={() => setPick(r)}>
            {r}
          </button>
        ))}
        {pick === 'Other' ? (
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Reason</span>
            <input type="text" data-erp-size="free" autoFocus className={FIELD} value={other} onChange={(e) => setOther(e.target.value.slice(0, CANCEL_REASON_MAX))} />
          </label>
        ) : null}
        <LineApprovalField mode={needsPin ? 'pin' : 'none'} pin={pin} onPin={setPin} />
      </div>
    </Dialog>
  );
}

/**
 * T-729 S4, T-801: the cashier types (or scans into the box) a one-time voucher code. Check shows what it gives and its terms, then Use voucher puts it on the bill; Enter does the
 * next of the two. A refusal is shown here in the server's words and the window stays. A percent or peso voucher already on the bill is shown with its amount and Remove.
 */
export const VOUCHER_OFFLINE = 'Vouchers need the internet. Connect this tablet, then try again.';
const VOUCHER_SEND = 'min-h-16 w-full inline-flex items-center justify-center gap-2 rounded-full border border-transparent bg-brand px-8 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const VOUCHER_REMOVE = 'min-h-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
export function VoucherDialog({ label, onBill, onClose, onCheck, onRedeem, onRemove }: {
  label: string;
  onBill: { label: string; amount: string | null } | null;
  onClose: () => void;
  onCheck: (code: string) => Promise<{ ok: true; words: string; terms: string | null } | { ok: false; error: string }>;
  onRedeem: (code: string) => Promise<string | null>;
  onRemove: () => Promise<string | null>;
}) {
  const [code, setCode] = useState('');
  const [checked, setChecked] = useState<{ words: string; terms: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = code.trim().length > 0;
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    await work();
    setBusy(false);
  };
  const submit = () => {
    if (!ready) return;
    void run(async () => {
      if (checked) {
        const message = await onRedeem(code.trim());
        if (message) setError(message);
        else onClose();
        return;
      }
      const r = await onCheck(code.trim());
      if (r.ok) setChecked(r);
      else setError(r.error);
    });
  };
  const remove = () =>
    void run(async () => {
      const message = await onRemove();
      if (message) setError(message);
    });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Voucher for ${label}`}
      size="sm"
      footer={
        <div className="w-full space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={VOUCHER_SEND} disabled={!ready || busy} aria-disabled={!ready || busy} onClick={submit}>
            <ActionIcon name={checked ? 'check' : 'search'} size={20} />
            {busy ? 'Checking…' : checked ? 'Use voucher' : 'Check'}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {onBill ? (
          <div aria-label="Voucher on this bill" className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 text-base font-semibold">
              {onBill.label}
              {onBill.amount === null ? null : <span className="ml-2 tabular-nums">-{onBill.amount}</span>}
            </p>
            <button type="button" data-erp-size="free" className={VOUCHER_REMOVE} disabled={busy} aria-disabled={busy} onClick={remove}>
              <ActionIcon name="trash" size={20} />
              Remove
            </button>
          </div>
        ) : null}
        <label className="block space-y-2 text-sm font-semibold text-muted">
          <span className="block">
            Voucher code
            <SignalTip kind="note" label="Voucher code">Type the code from the voucher and check it. Free items are added at ₱0; a percent or peso voucher comes off the bill.</SignalTip>
          </span>
          <input
            type="text"
            data-erp-size="free"
            className={FIELD}
            value={code}
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setCode(e.target.value.toUpperCase());
              setChecked(null);
              setError(null);
            }}
            onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        {checked ? (
          <div role="status" className="space-y-2">
            <p className="text-lg font-semibold">{checked.words}</p>
            {checked.terms ? <p className="whitespace-pre-line text-sm text-muted">{checked.terms}</p> : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * T-734 S4: the cashier's "Loyalty" dialog on an open bill. Three jobs, top to bottom: the card on the bill (name or masked phone, "via cashier" when the cashier added it: it earns
 * points but cannot spend), finding a member (phone, name, or the card QR scanned into the box) to link, and a reward code (6 characters) to put on the bill as a discount. A reward line
 * has its own Remove: the code is given back and the held points are free again. Every rule and sentence is the server's; this only shows them. `act` returns the table's loyalty bill
 * as it stands (or the server's refusal in words), so a change shows at once. Offline: the button is off and says why (LOYALTY_OFFLINE).
 */
export const LOYALTY_OFFLINE = 'Loyalty needs the internet. Connect this tablet, then try again.';
export interface LoyaltyDialogBill {
  card: { memberId: string; name: string; maskedPhone: string; linkedBy: 'diner' | 'cashier'; earnOnly: boolean } | null;
  rewards: { redemptionId: string; rewardName: string; pointsCost: number; amount: string }[];
}
export interface LoyaltyDialogApi {
  read: () => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>;
  find: (query: string) => Promise<{ ok: true; members: { id: string; name: string; maskedPhone: string; balance: number }[] } | { ok: false; error: string }>;
  link: (memberId: string) => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>;
  apply: (code: string) => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>;
  removeReward: (redemptionId: string) => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>;
  removeCard: () => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>;
  /** T-758: the card code for the phone number the customer gave at the counter. */
  cardCode: (phone: string) => Promise<{ ok: true; code: { code: string; minutes: number; parked: boolean } } | { ok: false; error: string }>;
}
export function LoyaltyDialog({ label, onClose, api }: { label: string; onClose: () => void; api: LoyaltyDialogApi }) {
  const [bill, setBill] = useState<LoyaltyDialogBill | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ id: string; name: string; maskedPhone: string; balance: number }[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // T-758: the card code for a customer who wants to open or claim a card on their phone.
  const [cardAsk, setCardAsk] = useState<{ phone: string } | null>(null);
  const [cardShown, setCardShown] = useState<{ code: string; minutes: number; parked: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    void api.read().then((r) => {
      if (!alive) return;
      if (r.ok) setBill(r.bill);
      else setError(r.error);
    });
    return () => {
      alive = false;
    };
    // the first read only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const run = async (job: () => Promise<{ ok: true; bill: LoyaltyDialogBill } | { ok: false; error: string }>, after?: () => void) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await job();
    setBusy(false);
    if (r.ok) {
      setBill(r.bill);
      after?.();
    } else setError(r.error);
  };
  const search = async () => {
    if (busy || query.trim().length === 0) return;
    setBusy(true);
    setError(null);
    const r = await api.find(query.trim());
    setBusy(false);
    if (r.ok) setHits(r.members);
    else setError(r.error);
  };
  const giveCardCode = async () => {
    if (busy || !cardAsk || cardAsk.phone.trim().length === 0) return;
    setBusy(true);
    setError(null);
    const r = await api.cardCode(cardAsk.phone.trim());
    setBusy(false);
    if (r.ok) setCardShown(r.code);
    else setError(r.error);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Loyalty for ${label}`}
      description="Link the member's card to earn points. To use a reward, type the 6-character code the member made in the app."
      size="sm"
      footer={
        <div className="space-y-2">
          {error ? <p role="alert" className="text-sm font-semibold text-danger">{error}</p> : null}
          <button type="button" data-erp-size="free" className={CLOSE} onClick={onClose}>Done</button>
        </div>
      }
    >
      <div className="space-y-4">
        <div aria-label="Card on this bill">
          {bill?.card ? (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-surface-border px-4 py-2">
              <span className="min-w-0 truncate text-base font-semibold" title={bill.card.name}>
                {bill.card.name} <span className="text-sm font-normal text-muted">{bill.card.maskedPhone}{bill.card.earnOnly ? ' · via cashier' : ''}</span>
              </span>
              {bill.card.earnOnly && bill.rewards.length === 0 ? (
                <button type="button" data-erp-size="free" className={CLOSE} disabled={busy} onClick={() => run(api.removeCard)}>Take off</button>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted">{bill ? 'No card on this bill yet.' : 'Reading the bill…'}</p>
          )}
        </div>
        {bill?.card ? null : (
          <div className="space-y-2">
            <label className="block space-y-2 text-sm font-semibold text-muted">
              <span className="block">Find a member (phone, name, or scan their card)</span>
              <input
                type="text"
                data-erp-size="free"
                className={FIELD}
                value={query}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void search();
                  }
                }}
              />
            </label>
            <button type="button" data-erp-size="free" className={CLOSE} disabled={busy || query.trim().length === 0} onClick={search}>Find</button>
            {hits !== null && hits.length === 0 ? <p className="text-sm text-muted">No member found.</p> : null}
            {hits && hits.length > 0 ? (
              <ul aria-label="Members found" className="space-y-2">
                {hits.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2 rounded-2xl border border-surface-border px-4 py-2">
                    <span className="min-w-0 truncate text-base" title={m.name}>
                      {m.name} <span className="text-sm text-muted">{m.maskedPhone} · {m.balance} pts</span>
                    </span>
                    <button type="button" data-erp-size="free" className={CLOSE} disabled={busy} onClick={() => run(() => api.link(m.id), () => setHits(null))}>Link</button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
        {bill && bill.rewards.length > 0 ? (
          <ul aria-label="Rewards on this bill" className="space-y-2">
            {bill.rewards.map((r) => (
              <li key={r.redemptionId} className="flex items-center justify-between gap-2 rounded-2xl border border-surface-border px-4 py-2">
                <span className="min-w-0 truncate text-base" title={r.rewardName}>
                  {r.rewardName} <span className="text-sm text-muted">-₱{r.amount} · {r.pointsCost} pts</span>
                </span>
                <button type="button" data-erp-size="free" className={CLOSE} disabled={busy} onClick={() => run(() => api.removeReward(r.redemptionId))}>Remove</button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="space-y-2">
          <label className="block space-y-2 text-sm font-semibold text-muted">
            <span className="block">Reward code</span>
            <input
              type="text"
              data-erp-size="free"
              className={FIELD}
              value={code}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (code.trim().length > 0) void run(() => api.apply(code.trim()), () => setCode(''));
                }
              }}
            />
          </label>
          <button type="button" data-erp-size="free" className={SEND} disabled={busy || code.trim().length === 0} aria-disabled={busy || code.trim().length === 0} onClick={() => run(() => api.apply(code.trim()), () => setCode(''))}>
            {busy ? 'Checking…' : 'Use reward'}
          </button>
        </div>
        <div className="space-y-2" aria-label="Card code for a new card">
          {cardShown ? (
            <div className="space-y-2 rounded-2xl border border-surface-border px-4 py-2 text-center">
              <p aria-label="Card code" className="font-mono text-4xl font-bold tracking-widest text-ink">{cardShown.code}</p>
              <p className="text-sm text-muted">Good for {cardShown.minutes} minutes</p>
              {cardShown.parked ? <p className="text-sm font-semibold text-ink">This number has an old card with points. Check that the customer is its owner first.</p> : null}
              <button type="button" data-erp-size="free" className={CLOSE} onClick={() => { setCardShown(null); setCardAsk(null); }}>Close</button>
            </div>
          ) : cardAsk ? (
            <>
              <label className="block space-y-2 text-sm font-semibold text-muted">
                <span className="block">Customer's phone number</span>
                <input
                  type="tel"
                  inputMode="tel"
                  data-erp-size="free"
                  className={FIELD}
                  value={cardAsk.phone}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setCardAsk({ phone: e.target.value })}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void giveCardCode();
                    }
                  }}
                />
              </label>
              <button type="button" data-erp-size="free" className={SEND} disabled={busy || cardAsk.phone.trim().length === 0} aria-disabled={busy || cardAsk.phone.trim().length === 0} onClick={giveCardCode}>
                {busy ? 'Checking…' : 'Show code'}
              </button>
            </>
          ) : (
            <button type="button" data-erp-size="free" className={CLOSE} disabled={busy} onClick={() => setCardAsk({ phone: '' })}>Card code</button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
