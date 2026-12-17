/**
 * T-723 - the diner's order REQUESTS (the phone side). docs/tasks/723-diner-orders.md rulings 1-4, 6, 7.
 *
 * A diner never writes a bill line. `submitDinerRequest` checks what the phone asked for against the SERVER's own view of the table and the menu, and writes one `diner_order_requests` row;
 * a server or cashier then confirms it on the POS (order-staff.ts), which calls the existing addLines / requestRefill. Nothing here prices anything: a request carries no money, and the confirm
 * prices from the menu at confirm time (billed at confirm, Ian 14 Dec 2026).
 *
 * Runs on the transaction of `withDinerPrincipal`. The checks, in order (each one a plain sentence; none trusts the phone):
 *   1. the participant and the table (checkDinerParticipant: revoked, stale, closed, app off all end the call with the join screen's sentence)
 *   2. a replay of the same id: same content = the stored answer, no write; different content = refused (DINER_REQUEST_CHANGED)
 *   3. the diner's waiting limit (`customer.max_pending_requests`)
 *   4. every line against `loadDinerMenu` (the one diner menu: diner-orderable, store-orderable now, not sold out, variant and option rules)
 *   5. the SAME caps staff are held to (LINE_QTY_MAX per line, LINES_PER_ORDER_MAX per request, imported from pos/order.ts - never a second copy)
 *   6. refills only: the table must hold a package and ask only that package's refills; a meat is one at a time, a side up to `pos.refill_side_max`; and the three pacing gates of the store
 *      (cooldown after a serve, a refill still in the kitchen, the first serving not out yet) are HARD here, where for staff they only warn.
 */
import { dinerOrdersRepo, dinerServiceRepo, type DinerRequestLine, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';
import { readRefillSideMax } from '../business-rules/pos-rules';
import { LINES_PER_ORDER_MAX, LINE_QTY_MAX } from '../pos/order';
import { foldRefillPacing, refillWaitMs } from '../pos/refill-pacing';
import { REFILL_TIMING_DEFAULTS } from '../pos/refill-timings';
import { soldOutSentence } from '../pos/sold-out';
import { uuidInput } from '../pos/shared';
import { checkDinerParticipant } from './join';
import { loadDinerMenu, type DinerMenu, type DinerMenuItem, type DinerMenuVariant } from './menu';
import { dinerOrderRefusal, dinerRefusal } from './refusal';

export type DinerRequestKind = 'addon' | 'refill';
export type DinerRequestStatus = 'pending' | 'confirmed' | 'declined' | 'expired';

export interface DinerRequestLineInput {
  readonly variantId: string;
  readonly optionValueIds?: readonly string[];
  readonly qty: number;
}
export interface DinerRequestInput {
  /** The phone's clientRequestId: one id per press of Send; a retry sends the same id. */
  readonly requestId: string;
  readonly kind: DinerRequestKind;
  readonly lines: readonly DinerRequestLineInput[];
}
export interface DinerAccess {
  readonly orgId: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly version: number;
}
export interface DinerRequestView {
  readonly id: string;
  readonly kind: DinerRequestKind;
  readonly status: DinerRequestStatus;
  readonly lines: readonly { readonly itemId: string; readonly variantId: string; readonly optionValueIds: readonly string[]; readonly name: string; readonly variantLabel: string | null; readonly optionNames: readonly string[]; readonly qty: number }[];
  readonly createdAt: string;
  /** Present when declined: the reason staff gave. */
  readonly declineReason: string | null;
  /** T-733: how far a CONFIRMED request is served: 'preparing' (none yet), 'partly' or 'served'. null while it is not confirmed (or no line was written). */
  readonly serving: 'preparing' | 'partly' | 'served' | null;
}

const viewOf = (r: dinerOrdersRepo.OwnRequest, progress?: { unitsTotal: number; unitsServed: number }): DinerRequestView => ({
  id: r.id,
  kind: r.kind,
  status: r.status,
  lines: r.lines.map((l) => ({ itemId: l.itemId, variantId: l.variantId, optionValueIds: l.optionValueIds, name: l.name, variantLabel: l.variantLabel, optionNames: l.optionNames, qty: l.qty })),
  createdAt: r.createdAt.toISOString(),
  declineReason: r.declineReason,
  serving: r.status !== 'confirmed' || !progress || progress.unitsTotal === 0 ? null : progress.unitsServed >= progress.unitsTotal ? 'served' : progress.unitsServed > 0 ? 'partly' : 'preparing',
});

const refuseOrder = (sentence: string, detail: string) => dinerOrderRefusal(sentence, detail);

interface Cleaned {
  readonly variantId: string;
  readonly optionValueIds: readonly string[];
  readonly qty: number;
}

/** The phone's lines as plain data: every field checked, repeated (variant, options) lines merged by adding their quantities, and a stable order. */
function cleanLines(raw: unknown): Cleaned[] {
  if (!Array.isArray(raw) || raw.length < 1) throw refuseOrder('Pick at least one item to send.', 'no lines');
  if (raw.length > LINES_PER_ORDER_MAX) throw refuseOrder(`Send at most ${LINES_PER_ORDER_MAX} items at a time.`, 'too many lines');
  const merged = new Map<string, Cleaned>();
  for (const l of raw as Record<string, unknown>[]) {
    const variantId = typeof l?.variantId === 'string' ? l.variantId.toLowerCase() : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(variantId)) throw refuseOrder('One of the items is not valid. Refresh the menu and try again.', 'bad variant id');
    const qty = l.qty;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > LINE_QTY_MAX) throw refuseOrder(`The quantity must be a whole number from 1 to ${LINE_QTY_MAX}.`, 'bad qty');
    const ov = l.optionValueIds === undefined ? [] : l.optionValueIds;
    if (!Array.isArray(ov) || ov.some((x) => typeof x !== 'string' || x.length > 64)) throw refuseOrder('One of the choices is not valid. Refresh the menu and try again.', 'bad option ids');
    const options = [...new Set(ov as string[])].sort();
    const key = `${variantId}|${options.join(',')}`;
    const have = merged.get(key);
    const total = (have?.qty ?? 0) + qty;
    if (total > LINE_QTY_MAX) throw refuseOrder(`The quantity must be a whole number from 1 to ${LINE_QTY_MAX}.`, 'merged qty over cap');
    merged.set(key, { variantId, optionValueIds: options, qty: total });
  }
  return [...merged.values()].sort((a, b) => (a.variantId + a.optionValueIds.join()).localeCompare(b.variantId + b.optionValueIds.join()));
}

const sameContent = (stored: dinerOrdersRepo.OwnRequest, kind: DinerRequestKind, lines: readonly Cleaned[]): boolean =>
  stored.kind === kind &&
  stored.lines.length === lines.length &&
  [...stored.lines]
    .map((l) => ({ variantId: l.variantId, optionValueIds: [...l.optionValueIds].sort(), qty: l.qty }))
    .sort((a, b) => (a.variantId + a.optionValueIds.join()).localeCompare(b.variantId + b.optionValueIds.join()))
    .every((l, i) => l.variantId === lines[i]!.variantId && l.qty === lines[i]!.qty && l.optionValueIds.join() === lines[i]!.optionValueIds.join());

function findVariant(menu: DinerMenu, variantId: string): { item: DinerMenuItem; variant: DinerMenuVariant } | undefined {
  for (const item of [...menu.items, ...menu.refills]) {
    const variant = item.variants.find((v) => v.id === variantId);
    if (variant) return { item, variant };
  }
  return undefined;
}

/** The choices of one line against the variant's option groups: every id belongs to a group, and each group's count is inside its min and max. Returns the names for the staff screen. */
function checkChoices(item: DinerMenuItem, variant: DinerMenuVariant, chosen: readonly string[]): string[] {
  const names: string[] = [];
  for (const id of chosen) {
    const found = variant.optionGroups.some((g) => g.values.some((v) => v.id === id));
    if (!found) throw refuseOrder(`${item.name}: that choice is not available any more. Refresh the menu.`, 'option not offered');
  }
  for (const g of variant.optionGroups) {
    const picked = g.values.filter((v) => chosen.includes(v.id));
    if (picked.length < g.min) throw refuseOrder(`${item.name}: choose ${g.min === 1 ? 'one' : `at least ${g.min}`} for ${g.name}.`, 'option group below min');
    if (picked.length > g.max) throw refuseOrder(`${item.name}: choose at most ${g.max} for ${g.name}.`, 'option group above max');
    names.push(...picked.map((p) => p.name));
  }
  return names;
}

const minutesSentence = (ms: number): string => `Your next refill can be asked in ${Math.max(1, Math.ceil(ms / 60_000))} min.`;

/**
 * Sends one request. Returns the stored request and whether this call was a replay (the same id already stored with the same content: nothing was written).
 * Every refusal is a `DinerRefusal` whose `userMessage` is the sentence the phone shows.
 */
export async function submitDinerRequest(tx: Tx, a: DinerAccess, input: DinerRequestInput): Promise<{ request: DinerRequestView; replay: boolean }> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId); // FIRST: the two restrictive policies read it
  await dinerOrdersRepo.lockParticipant(tx, a.participantId); // one send per phone at a time: the pending count and the same-meat check below read rows a parallel send is about to write
  const who = await checkDinerParticipant(tx, a);
  let requestId: string;
  try {
    requestId = uuidInput(input.requestId, 'The request id');
  } catch {
    throw refuseOrder('That order could not be sent. Try again.', 'bad request id');
  }
  if (input.kind !== 'addon' && input.kind !== 'refill') throw refuseOrder('That order could not be sent. Try again.', 'bad kind');
  const lines = cleanLines(input.lines);

  const seen = await dinerOrdersRepo.getOwn(tx, a.orgId, requestId);
  if (seen) {
    if (!sameContent(seen, input.kind, lines)) throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different content');
    return { request: viewOf(seen), replay: true };
  }

  const today = toBusinessDate();
  const book = await loadRuleBook(tx, a.orgId, ['customer.request_expiry_minutes', 'customer.max_pending_requests']);
  const expiryMinutes = book.valueOn('customer.request_expiry_minutes', today).minutes();
  const maxPending = book.valueOn('customer.max_pending_requests', today).count();
  const waiting = await dinerOrdersRepo.countPendingOwn(tx, a.orgId, a.participantId);
  if (waiting >= maxPending) throw refuseOrder(`You already have ${waiting} ${waiting === 1 ? 'order' : 'orders'} waiting for staff. Wait for ${waiting === 1 ? 'it' : 'them'} to be confirmed first.`, 'too many pending');

  const menu = await loadDinerMenu(tx, a);
  const stored: DinerRequestLine[] = [];
  const chosenItems = new Set<string>();
  for (const l of lines) {
    const hit = findVariant(menu, l.variantId);
    if (!hit) throw refuseOrder('One of the items is not on the menu any more. Refresh the menu and try again.', 'variant not on the diner menu');
    const { item, variant } = hit;
    if (input.kind === 'addon' && item.kind !== 'addon') throw refuseOrder('Refills are asked from the Refills section, not with add-ons.', 'refill in an add-on request');
    if (input.kind === 'refill' && item.kind !== 'refill') throw refuseOrder('Add-ons are ordered separately from refills.', 'add-on in a refill request');
    if (variant.soldOut || item.soldOut) throw refuseOrder(soldOutSentence(item.name), 'sold out');
    if (input.kind === 'addon' && variant.price === null) throw refuseOrder(`${item.name} has no price set, so it cannot be ordered from a phone. Ask your server.`, 'no price');
    if (input.kind === 'refill') {
      if (chosenItems.has(item.id)) throw refuseOrder('Each meat can be in a refill request only once.', 'same refill twice');
      chosenItems.add(item.id);
    }
    const optionNames = checkChoices(item, variant, l.optionValueIds);
    stored.push({ itemId: item.id, variantId: variant.id, optionValueIds: l.optionValueIds, qty: l.qty, name: item.name, variantLabel: variant.label, optionNames });
  }

  if (input.kind === 'refill') await checkRefills(tx, a, who.storeId, menu, stored, today);

  const { inserted } = await dinerOrdersRepo.insertRequest(tx, { id: requestId, orgId: a.orgId, storeId: who.storeId, sessionId: a.sessionId, participantId: a.participantId, kind: input.kind, lines: stored, expiryMinutes });
  const row = await dinerOrdersRepo.getOwn(tx, a.orgId, requestId);
  if (!row) throw refuseOrder('That order could not be sent. Try again.', 'id in use by another phone'); // the id belongs to another participant's row: invisible here
  if (!inserted) {
    // two sends of the same id raced: the other one won; this one answers with what is stored, or refuses if it was different
    if (!sameContent(row, input.kind, lines)) throw dinerRefusal('DINER_REQUEST_CHANGED', 'same id, different content (race)');
    return { request: viewOf(row), replay: true };
  }
  return { request: viewOf(row), replay: false };
}

/** Rule 4: only the table's own package's refills, a meat one at a time, a side up to the store limit, and the three pacing gates held hard. */
async function checkRefills(tx: Tx, a: DinerAccess, storeId: string, menu: DinerMenu, lines: readonly DinerRequestLine[], today: string): Promise<void> {
  if (menu.refills.length === 0) throw refuseOrder('This table has no package, so there is nothing to refill.', 'refill on an a la carte table');
  const sideMax = await readRefillSideMax(tx, a.orgId, today);
  const own = await dinerOrdersRepo.listOwn(tx, a.orgId, a.sessionId, a.participantId);
  const waitingItems = new Set(own.filter((r) => r.status === 'pending' && r.kind === 'refill').flatMap((r) => r.lines.map((l) => l.itemId)));
  const now = (await dinerOrdersRepo.dbNow(tx)).getTime();
  const timings = (await dinerOrdersRepo.refillTimingsOfStore(tx, a.orgId, storeId)) ?? REFILL_TIMING_DEFAULTS; // the store's three numbers (the diner role reads exactly those columns), else the company defaults
  const pacing = foldRefillPacing(
    (await dinerOrdersRepo.pacingFacts(tx, a.orgId, a.sessionId)).map((f) => ({ sessionId: a.sessionId, kind: f.kind, menuItemId: f.menuItemId, qty: f.qty, servedQty: f.servedQty, cancelledQty: f.cancelledQty, addedAtDevice: f.addedAtDevice, servedAtDevice: f.servedAtDevice })),
  ).get(a.sessionId);
  let longest = 0;
  for (const l of lines) {
    const card = menu.refills.find((r) => r.id === l.itemId);
    if (!card) throw refuseOrder('That refill is not part of this table\'s package.', 'not a refill of the package');
    if (card.side) {
      if (l.qty > sideMax) throw refuseOrder(`${card.name}: ask for ${sideMax} or fewer at a time.`, 'side over the limit');
    } else if (l.qty !== 1) {
      throw refuseOrder(`${card.name} is one refill per request. Ask again for another.`, 'one per meat');
    }
    if (waitingItems.has(l.itemId)) throw refuseOrder(`${card.name} is already waiting for staff to confirm.`, 'same refill already pending');
    longest = Math.max(longest, refillWaitMs(pacing, l.itemId, timings, now));
  }
  if (longest > 0) throw dinerOrderRefusal(minutesSentence(longest), 'refill pacing', Math.ceil(longest));
}

/** The phone's own requests of this table, newest first, each with the status the clock implies (a pending request past its life reads as expired). */
export async function listDinerRequests(tx: Tx, a: DinerAccess): Promise<DinerRequestView[]> {
  await dinerOrdersRepo.bindParticipant(tx, a.participantId);
  await checkDinerParticipant(tx, a);
  const own = await dinerOrdersRepo.listOwn(tx, a.orgId, a.sessionId, a.participantId);
  const progress = own.some((r) => r.status === 'confirmed') ? await dinerServiceRepo.requestProgress(tx, a.orgId, a.participantId) : new Map<string, { unitsTotal: number; unitsServed: number }>();
  return own.map((r) => viewOf(r, progress.get(r.id)));
}
