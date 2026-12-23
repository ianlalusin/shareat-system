/**
 * T-527 R3, R5, R6 - the events the Orders tab writes, and the one write path. docs/tasks/527-pos-orders-screen.md.
 * Each payload is the T-524 input shape WITHOUT `storeId` or `pairingId` (T-525 R3): the server takes both from the pairing. The inbox refuses a key it
 * does not know, so a key with no value is left out, never sent as `undefined`.
 * Every write goes `enqueue` first, then `requestDrain`; the server re-checks and re-prices every action.
 */
import type { ProjectedStoreMenu, StoreMenuV2 } from '@shareat/domain';
import { saveFailureMessage, type NewPosEvent, type PosEvent } from '@/lib/pos-device';
import type { ApprovalFields } from '../_shell/line-approval';
import { asStoreMenu } from './menu-filter';
import { CUSTOMER_ADDRESS_MAX, CUSTOMER_NAME_MAX, CUSTOMER_TIN_MAX, PARTY_SIZE_CEILING, REASON_OTHER, REASON_TYPED_KINDS, SEATING_NOTE_MAX, type ReasonKindKey, type SeatingCount, type SnapshotReason } from '@shareat/domain/pos/rules-leaf';

/** T-775: what the cashier typed and counted at seating. */
export interface SeatingFields {
  counts?: readonly SeatingCount[];
  note?: string;
  name?: string;
  tin?: string;
  address?: string;
}
/** Trimmed, cut to `max`, with no half of an emoji left: the inbox parks a broken character, and with it the table's later events. */
export const cutText = (v: string, max: number): string => v.trim().slice(0, max).replace(/\p{Cs}/gu, '').trim();

/** Only the keys with a value: the inbox refuses a key it does not know, and an older server knows none of these. */
function seatingKeys(s: SeatingFields = {}): Record<string, unknown> {
  const text = [['seatingNote', s.note, SEATING_NOTE_MAX], ['customerName', s.name, CUSTOMER_NAME_MAX], ['customerTin', s.tin, CUSTOMER_TIN_MAX], ['customerAddress', s.address, CUSTOMER_ADDRESS_MAX]] as const;
  return {
    ...(s.counts && s.counts.length > 0 ? { seatingCounts: s.counts.map((c) => ({ label: c.label, qty: c.qty })) } : {}),
    ...Object.fromEntries(text.flatMap(([k, v, max]) => {
      const t = cutText(v ?? '', max);
      return t ? [[k, t]] : [];
    })),
  };
}

export interface CartLine {
  itemId: string;
  variantId?: string;
  qty: number;
  note?: string;
  optionValueIds?: string[];
}

export const POS_ENQUEUE_FAILED = 'This tablet could not save that. Nothing was sent. Try again.';
export const POS_READ_ONLY_NOTE = 'Orders are taken on the store tablet.';

/** The shape limits of the seat dialog's fields (the server's own bounds are wider: 200 for a note). */
export const HEADS_MIN = 1;
/** The FORMAT ceiling of the heads fields (the database CHECK). The limit in force is the rule `pos.party_size_max`, which the snapshot carries: use `headsMaxOf`. */
export const HEADS_MAX = PARTY_SIZE_CEILING;
/** T-741 S2: the most guests one table can hold, from the snapshot (`rules.partySizeMax`). A snapshot cached before the rule existed has none: the ceiling. */
export const headsMaxOf = (partySizeMax: number | null | undefined): number => (typeof partySizeMax === 'number' && Number.isInteger(partySizeMax) && partySizeMax >= 1 ? Math.min(partySizeMax, HEADS_MAX) : HEADS_MAX);
export const NOTE_MAX = 120;
export const TAKE_OUT_NAME_MAX = 40;
export const CANCEL_REASON_MIN = 3;
export const CANCEL_REASON_MAX = 200;

type Menu = StoreMenuV2 | ProjectedStoreMenu;
interface Common {
  personId: string;
  menu: Menu;
  now: Date;
  newId: () => string;
}
type EventLine = { lineId: string; menuItemId: string; variantId?: string; qty: number; note?: string; addedAtDevice: string; optionValueIds?: string[] };

function checkHeads(heads: number): void {
  if (!Number.isInteger(heads) || heads < HEADS_MIN || heads > HEADS_MAX) throw new Error(`Heads must be a whole number from ${HEADS_MIN} to ${HEADS_MAX}.`);
}

function eventLines(c: Common & { cart: readonly CartLine[]; heads: number; firstNote?: string }): EventLine[] {
  const items = asStoreMenu(c.menu).items;
  const at = c.now.toISOString();
  return c.cart.map((l, i) => {
    const isPackage = items.find((x) => x.id === l.itemId)?.itemType === 'package';
    const own = l.note?.trim() ?? '';
    const note = i === 0 && c.firstNote ? (own ? `${c.firstNote} - ${own}` : c.firstNote) : own;
    return {
      lineId: c.newId(),
      menuItemId: l.itemId,
      ...(l.variantId ? { variantId: l.variantId } : {}),
      qty: isPackage ? c.heads : l.qty, // a package is billed per head (T-524 ruling 3); the server derives the bundle's extra-heads line
      ...(note ? { note } : {}),
      addedAtDevice: at, // one time for the whole event; the cart order rides in the line ids (ids.ts)
      ...(l.optionValueIds && l.optionValueIds.length > 0 ? { optionValueIds: l.optionValueIds } : {}),
    };
  });
}

export function seatEvent(i: Common & { standId: string; heads: number; cart: readonly CartLine[]; seating?: SeatingFields }): NewPosEvent {
  checkHeads(i.heads);
  const sessionId = i.newId();
  const at = i.now.toISOString();
  return {
    kind: 'stand.opened',
    personId: i.personId,
    occurredAtDevice: at,
    payload: { sessionId, mode: 'dine_in', standId: i.standId, headsCashier: i.heads, openedAtDevice: at, lines: eventLines({ ...i, heads: i.heads }), ...seatingKeys(i.seating) },
  };
}

export function takeOutEvent(i: Common & { cart: readonly CartLine[]; name?: string }): NewPosEvent {
  const items = asStoreMenu(i.menu).items;
  if (i.cart.some((l) => items.find((x) => x.id === l.itemId)?.itemType === 'package')) throw new Error('A package can only be sold to a table, not take-out.');
  const sessionId = i.newId();
  const at = i.now.toISOString();
  const name = cutText(i.name ?? '', TAKE_OUT_NAME_MAX);
  return {
    kind: 'stand.opened',
    personId: i.personId,
    occurredAtDevice: at,
    payload: { sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: at, lines: eventLines({ ...i, heads: 0, ...(name ? { firstNote: `For: ${name}` } : {}) }), ...seatingKeys({ name }) },
  };
}

/** T-775: only the texts the cashier changed. An absent one is left alone on the server; an empty one is cleared. */
export function sessionDetailsEvent(i: { personId: string; sessionId: string; note?: string; name?: string; tin?: string; address?: string; now: Date }): NewPosEvent {
  const at = i.now.toISOString();
  const text = [['seatingNote', i.note, SEATING_NOTE_MAX], ['customerName', i.name, CUSTOMER_NAME_MAX], ['customerTin', i.tin, CUSTOMER_TIN_MAX], ['customerAddress', i.address, CUSTOMER_ADDRESS_MAX]] as const;
  return {
    kind: 'session.details_set',
    personId: i.personId,
    occurredAtDevice: at,
    payload: { sessionId: i.sessionId, ...Object.fromEntries(text.flatMap(([k, v, max]) => (v === undefined ? [] : [[k, cutText(v, max)]]))), atDevice: at },
  };
}

export function addLinesEvent(i: Common & { sessionId: string; heads: number; cart: readonly CartLine[] }): NewPosEvent {
  return { kind: 'lines.added', personId: i.personId, occurredAtDevice: i.now.toISOString(), payload: { sessionId: i.sessionId, lines: eventLines(i) } };
}

export function setHeadsEvent(i: { personId: string; sessionId: string; heads: number; now: Date }): NewPosEvent {
  checkHeads(i.heads);
  return { kind: 'heads.set', personId: i.personId, occurredAtDevice: i.now.toISOString(), payload: { sessionId: i.sessionId, headsCashier: i.heads } };
}

export function cancelLineEvent(i: { personId: string; lineId: string; reason: string; now: Date; /** T-576: the manager PIN, or offline: true when the rule asks for one and the till is offline. */ approval?: ApprovalFields }): NewPosEvent {
  return { kind: 'line.cancelled', personId: i.personId, occurredAtDevice: i.now.toISOString(), payload: { lineId: i.lineId, reason: i.reason, ...i.approval } };
}

/** T-620 / T-671 S2: the server's `session.voided` spec (inbox.ts): sessionId, reason, voidedAtDevice and offline. A whole-table void takes a reason only (v1): no PIN, online or offline. */
export function voidSessionEvent(i: { personId: string; sessionId: string; reason: string; now: Date; offline: boolean }): NewPosEvent {
  const at = i.now.toISOString();
  return { kind: 'session.voided', personId: i.personId, occurredAtDevice: at, payload: { sessionId: i.sessionId, reason: i.reason, voidedAtDevice: at, offline: i.offline } };
}

/**
 * T-741 S3: the reasons a dialog offers for one list, from the company's lists in the snapshot (/settings/reasons), in their order. The four typed lists (cancel a line, void a table,
 * kitchen cancel, unlock a bill) end with "Other", which the cashier types; birthday_decline and claim_reject never do. A tablet whose cached snapshot has no `reasons` yet shows only "Other"
 * (typed lists) or nothing (the two fixed lists) until its next refresh.
 */
/** The rows (id and words) of one list, in order, for the two lists that send the reason's id (birthday decline, claim reject): no "Other", never typed. */
export function reasonRowsOf(snapshot: { reasons?: readonly SnapshotReason[] } | null | undefined, kind: ReasonKindKey): { id: string; label: string }[] {
  return (snapshot?.reasons ?? []).filter((r) => r.kind === kind).map((r) => ({ id: r.id, label: r.label }));
}

export function reasonsOf(snapshot: { reasons?: readonly SnapshotReason[] } | null | undefined, kind: ReasonKindKey): string[] {
  const labels = (snapshot?.reasons ?? []).filter((r) => r.kind === kind).map((r) => r.label);
  return (REASON_TYPED_KINDS as readonly string[]).includes(kind) ? [...labels, REASON_OTHER] : labels;
}

/** The one write path: save to the tablet's outbox first, and only then ask for a send. A failed save changes nothing and says so. */
export async function submitPosEvent(
  deps: { enqueue: (e: NewPosEvent) => Promise<PosEvent>; requestDrain: () => void },
  event: NewPosEvent,
): Promise<{ ok: true; event: PosEvent } | { ok: false; message: string }> {
  let stored: PosEvent;
  try {
    stored = await deps.enqueue(event);
  } catch (err) {
    console.error('[pos enqueue] could not save the event', event.kind, err);
    return { ok: false, message: saveFailureMessage(err, POS_ENQUEUE_FAILED) };
  }
  deps.requestDrain();
  return { ok: true, event: stored };
}

/** The person on an event: the cashier who signed in offline when there is one, else the signed-in person (T-526 R5). */
export const actingPersonId = (offlineActor: { personId: string } | null, sessionPersonId: string): string => (offlineActor ? offlineActor.personId : sessionPersonId);

/** Row 447: only a paired store tablet writes orders. Any other browser reads them. */
export const ordersAccess = (a: { paired: boolean }): { canWrite: boolean; note: string | null } => (a.paired ? { canWrite: true, note: null } : { canWrite: false, note: POS_READ_ONLY_NOTE });

/** T-671 S1: what a locked bill says (the server's own sentence, shared so the till and the server never differ). */
export const HEADS_LOCK_NOTE = 'Waiting for the server to confirm the head count.';
/** T-681 H1: a correction's reason is at least this long (the domain's rule). */
export const HEADS_CORRECT_REASON_MIN = 8;
export const HEADS_CORRECT_OFFLINE = 'Correcting the guest count needs the internet.';
export const HEADS_UNLOCK_OFFLINE = 'Unlocking needs the internet.';
