/**
 * T-778 WO-5 - what staff do with a website order at the till: accept, reject or cancel, confirm the wallet money, ready, out, handed over.
 * docs/tasks/778-wo-5.md. Accept opens an ordinary take-out session on the online channel through `openStand`, `addLines` and `addCharge`;
 * the sale is rung by `completeSale` on the Pay screen. Every write: authorize first, then the tablet (R1), then lock, rule, one guarded
 * UPDATE, event, audit and state version, all in the caller's transaction.
 */
import { authorize, type Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { compare, money, ZERO } from '@shareat/core/money';
import { menuRepo, posV2Repo, siteOrdersRepo, siteRepo, type Tx } from '@shareat/db';
import { addCharge } from '../pos/charges';
import { addLines, notSoldOnline, openStand, type LineInput } from '../pos/order';
import { priceBill, voidUnpaidSession } from '../pos/sale';
import { audit, loadLiveCharges, loadLiveLines, recordedDifferently, requireContext, uuidInput, uuidv5 } from '../pos/shared';
import { POS_PAYMENT_REFERENCE_RULES, POS_REASON_RULES } from '../field-rules/pos';
import { assertFieldRules } from '../shared/field-rules-assert';
import { refuse } from '../shared/refusal';
import { isStoreLiveOnDate } from './stores';

export interface SiteOrderActionInput {
  storeId: string;
  pairingId: string | null;
  orderId: string;
}

type Order = siteOrdersRepo.StaffSiteOrder;
type Status = Order['status'];

const MONEY_RECEIVED = 'Money was received. Complete the sale, then refund it.';
const MONEY_TO_SEND_BACK = 'Money was received. Send it back in the wallet app, take the payment back here, then reject.';
const MONEY_TABLE_VOIDED = 'Send the money back in the wallet app, take the payment back here, then cancel.';
const PRICE_CHANGED = 'The price of this order changed. Call the customer.';
const ACCEPTED_ON: readonly Status[] = ['accepted', 'ready', 'out_for_delivery', 'completed'];
const STATUS_SENTENCE: Record<Status, string> = {
  placed: 'This order has not been accepted yet.',
  awaiting_payment: 'Confirm the wallet payment first.',
  accepted: 'This order is already accepted.',
  ready: 'This order is already ready.',
  out_for_delivery: 'This order is already out for delivery.',
  completed: 'This order is already completed.',
  cancelled: 'This order was cancelled.',
  rejected: 'This order was rejected.',
  expired: 'This order has expired.',
};

const wrongStatus = (order: Order) => refuse(`site order: ${order.status}`, STATUS_SENTENCE[order.status]);
const justChanged = () => refuse('site order: changed while we worked on it', 'This order just changed. Try again.');

async function enter(tx: Tx, actor: Actor, input: SiteOrderActionInput): Promise<{ pairingId: string; orderId: string }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, false);
  return { pairingId: pairingId!, orderId: uuidInput(input.orderId, 'The order') };
}

/** The order locked, after its session: `completeSale` locks the session and then reads the order, so every writer takes the session first. */
async function lockOrder(tx: Tx, orgId: string, storeId: string, orderId: string) {
  const read = async (forUpdate: boolean) => {
    const order = await siteOrdersRepo.staffOrder(tx, orgId, storeId, orderId, { forUpdate });
    if (!order) throw refuse('site order: not found', 'Order not found.');
    return order;
  };
  const seen = await read(false);
  const session = seen.sessionId ? await posV2Repo.lockSession(tx, orgId, storeId, seen.sessionId) : undefined;
  const order = await read(true);
  // Accepted while we waited: the session is not locked, so only a caller that needs no session lock may go on.
  return { order, session, stale: order.sessionId !== seen.sessionId };
}

async function lockFresh(tx: Tx, orgId: string, storeId: string, orderId: string) {
  const locked = await lockOrder(tx, orgId, storeId, orderId);
  if (locked.stale) throw justChanged();
  return locked;
}

/** The one guarded UPDATE with its event, audit row and state version. */
async function change(
  tx: Tx,
  actor: Actor,
  ctx: { storeId: string; pairingId: string },
  order: Order,
  set: siteOrdersRepo.SiteOrderChange,
  log: { event: string; action: 'site_order.status_changed' | 'site_order.payment_confirmed' | 'site_order.payment_unconfirmed'; after?: Record<string, unknown> },
): Promise<void> {
  if (!(await siteOrdersRepo.changeStaffOrder(tx, actor.orgId, ctx.storeId, order.id, [order.status], set))) throw justChanged();
  await siteOrdersRepo.insertStaffEvent(tx, actor.orgId, ctx.storeId, order.id, log.event, actor.personId);
  const row = {
    storeId: ctx.storeId, entityId: order.id, pairingId: ctx.pairingId, at: new Date(),
    before: { status: order.status },
    after: { status: set.status ?? order.status, ...log.after },
  };
  // One literal call per action: the audit coverage scan reads the name at the call.
  if (log.action === 'site_order.payment_confirmed') await audit(tx, actor, 'site_order.payment_confirmed', row);
  else if (log.action === 'site_order.payment_unconfirmed') await audit(tx, actor, 'site_order.payment_unconfirmed', row);
  else await audit(tx, actor, 'site_order.status_changed', row);
  await posV2Repo.bumpStateVersion(tx, actor.orgId, ctx.storeId);
}

/** The order's own notes as one kitchen line note (200 characters, the column's limit). */
const kitchenNote = (notes: string | null): string => (notes ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');

export async function acceptSiteOrder(tx: Tx, actor: Actor, input: SiteOrderActionInput): Promise<{ wrote: boolean; sessionId: string }> {
  const { pairingId, orderId } = await enter(tx, actor, input);
  const { storeId } = input;
  const { order } = await lockOrder(tx, actor.orgId, storeId, orderId);
  if (order.sessionId && ACCEPTED_ON.includes(order.status)) return { wrote: false, sessionId: order.sessionId };
  if (order.status !== 'placed') throw wrongStatus(order);

  // The menu, hours and sold-out marks are judged as they stood when the diner was shown the price.
  const placedAt = new Date(order.createdAtMs);
  const sessionId = order.id;
  const opened = await openStand(tx, actor, {
    storeId, pairingId, sessionId, mode: 'take_out', headsCashier: 0, openedAtDevice: new Date(), priceChannel: 'online',
    seatingNote: order.fulfilment === 'delivery' ? 'Online delivery' : 'Online pickup',
  });
  if (!opened.wrote) throw recordedDifferently();

  const note = kitchenNote(order.notes);
  const lines: LineInput[] = [];
  for (const [i, l] of order.lines.entries()) {
    const variant = await menuRepo.getVariant(tx, actor.orgId, l.variantId);
    if (!variant) throw notSoldOnline();
    lines.push({
      lineId: uuidv5(`line-${i}`, order.id), menuItemId: variant.menuItemId, variantId: l.variantId, qty: l.qty,
      optionValueIds: [...l.optionValueIds], addedAtDevice: placedAt, ...(note ? { note } : {}),
    });
  }
  await addLines(tx, actor, { storeId, pairingId, sessionId, lines });
  if (order.fulfilment === 'delivery' && compare(money(order.deliveryFee), ZERO) > 0) {
    await addCharge(tx, actor, {
      storeId, pairingId, sessionId, chargeId: uuidv5('delivery-fee', order.id), name: 'Delivery fee', unitAmount: order.deliveryFee, qty: 1, addedAtDevice: placedAt,
    });
  }

  const taxType = await posV2Repo.getOrgTaxType(tx, actor.orgId);
  const { priced } = await priceBill(
    tx, actor.orgId, storeId, taxType,
    await loadLiveLines(tx, actor.orgId, storeId, sessionId), await loadLiveCharges(tx, actor.orgId, storeId, sessionId), undefined, placedAt,
  );
  if (compare(priced.amountDue, money(order.total)) !== 0) throw refuse('site order: session total differs from the order total', PRICE_CHANGED);

  await change(tx, actor, { storeId, pairingId }, order, { status: 'accepted', sessionId }, { event: 'accepted', action: 'site_order.status_changed' });
  return { wrote: true, sessionId };
}

export async function confirmWalletPayment(
  tx: Tx,
  actor: Actor,
  input: SiteOrderActionInput & { reference: string; tenderId: string; checkedApp: boolean },
): Promise<{ wrote: boolean }> {
  const { pairingId, orderId } = await enter(tx, actor, input);
  if (input.checkedApp !== true) throw refuse('site order: wallet app not checked', 'Check in the wallet app that the money arrived, then confirm.');
  // The Pay screen's rule, so the same text goes on the sale. A control character is read as blank: the database cannot store a NUL.
  const trimmed = typeof input.reference === 'string' ? input.reference.trim() : '';
  const typed = /\p{Cc}/u.test(trimmed) ? '' : trimmed;
  const reference = assertFieldRules(POS_PAYMENT_REFERENCE_RULES, { referenceNo: typed }).referenceNo!;
  const tenderId = uuidInput(input.tenderId, 'The payment type');
  const [tender] = await posV2Repo.listTenders(tx, actor.orgId, [tenderId]);
  if (!tender || tender.storeId !== input.storeId || tender.kind !== 'wallet' || !tender.isActive) {
    throw refuse('site order: not an active wallet tender of this store', "Choose one of this store's wallet payment types.");
  }

  const { order } = await lockFresh(tx, actor.orgId, input.storeId, orderId);
  if (order.payMethod !== 'wallet') throw refuse('site order: cash order', 'This is a cash order. There is no wallet payment to confirm.');
  if (order.status === 'cancelled' || order.status === 'rejected') throw wrongStatus(order);
  if (order.paymentConfirmed) {
    if (order.walletReference === reference && order.tenderId === tenderId) return { wrote: false };
    throw refuse('site order: already confirmed', 'This payment is already confirmed. Take it back first to change it.');
  }
  // shortcut: no lock or unique index, so two confirmations at the same moment could both pass.
  if (await siteOrdersRepo.referenceHeld(tx, actor.orgId, input.storeId, order.id, tenderId, reference)) {
    throw refuse('site order: reference already used', 'This reference is already on another online order. Check the wallet app again.');
  }
  // A late payment counts: an expired order comes back.
  const status = order.status === 'awaiting_payment' || order.status === 'expired' ? 'placed' : order.status;
  await change(tx, actor, { storeId: input.storeId, pairingId }, order, { status, payment: { personId: actor.personId, reference, tenderId } }, {
    event: 'payment_confirmed', action: 'site_order.payment_confirmed', after: { tenderId },
  });
  return { wrote: true };
}

export async function unconfirmWalletPayment(tx: Tx, actor: Actor, input: SiteOrderActionInput & { reason: string }): Promise<{ wrote: boolean }> {
  const { pairingId, orderId } = await enter(tx, actor, input);
  const { reason } = assertFieldRules(POS_REASON_RULES, { reason: typeof input.reason === 'string' ? input.reason : '' });
  const { order, session } = await lockFresh(tx, actor.orgId, input.storeId, orderId);
  if (order.status === 'completed' || session?.status === 'paid') throw refuse('site order: already sold', 'This order was already sold. Refund the sale instead.');
  if (!order.paymentConfirmed) return { wrote: false };
  // shortcut: an accepted or later order keeps its status, so the diner's page may still say paid; the sale stays refused until a payment is confirmed.
  const status = order.status === 'placed' ? 'awaiting_payment' : order.status;
  await change(tx, actor, { storeId: input.storeId, pairingId }, order, { status, payment: null }, {
    event: 'payment_unconfirmed', action: 'site_order.payment_unconfirmed', after: { reason },
  });
  return { wrote: true };
}

/** Reject (before Accept) or cancel (after it). Never once money was received. */
export async function rejectOrCancelSiteOrder(tx: Tx, actor: Actor, input: SiteOrderActionInput & { reason: string }): Promise<{ wrote: boolean }> {
  const { pairingId, orderId } = await enter(tx, actor, input);
  const { storeId } = input;
  const reason = assertFieldRules(POS_REASON_RULES, { reason: typeof input.reason === 'string' ? input.reason : '' }).reason!;
  const { order, session } = await lockFresh(tx, actor.orgId, storeId, orderId);
  if (order.status === 'cancelled' || order.status === 'rejected') return { wrote: false };
  if (order.paymentConfirmed || session?.status === 'paid') {
    const sentence = session?.status === 'voided' ? MONEY_TABLE_VOIDED : order.sessionId ? MONEY_RECEIVED : MONEY_TO_SEND_BACK;
    throw refuse('site order: money received', sentence);
  }
  if (order.status === 'completed' || order.status === 'expired') throw wrongStatus(order);
  const status = order.status === 'placed' || order.status === 'awaiting_payment' ? 'rejected' : 'cancelled';
  // The order first: the void refuses a session whose order is still live.
  await change(tx, actor, { storeId, pairingId }, order, { status, cancelReason: reason }, { event: status, action: 'site_order.status_changed', after: { reason } });
  if (order.sessionId) await voidUnpaidSession(tx, actor, { storeId, pairingId, sessionId: order.sessionId, reason, voidedAtDevice: new Date(), offline: false });
  return { wrote: true };
}

async function advance(tx: Tx, actor: Actor, input: SiteOrderActionInput, to: 'ready' | 'out_for_delivery' | 'completed', from: readonly Status[]): Promise<{ wrote: boolean }> {
  const { pairingId, orderId } = await enter(tx, actor, input);
  const { order, session } = await lockFresh(tx, actor.orgId, input.storeId, orderId);
  if (order.status === to) return { wrote: false };
  if (to === 'out_for_delivery' && order.fulfilment !== 'delivery') throw refuse('site order: pickup cannot go out', 'This is a pickup order.');
  if (!from.includes(order.status)) throw wrongStatus(order);
  if (to === 'completed' && !(session && (await posV2Repo.getReceiptBySession(tx, actor.orgId, input.storeId, session.id)))) {
    throw refuse('site order: no receipt yet', 'Ring the sale on the Pay screen first.');
  }
  await change(tx, actor, { storeId: input.storeId, pairingId }, order, { status: to }, { event: to, action: 'site_order.status_changed' });
  return { wrote: true };
}

export const markReady = (tx: Tx, actor: Actor, input: SiteOrderActionInput) => advance(tx, actor, input, 'ready', ['accepted']);
export const markOutForDelivery = (tx: Tx, actor: Actor, input: SiteOrderActionInput) => advance(tx, actor, input, 'out_for_delivery', ['accepted', 'ready']);
/** Records that the food went. The sale itself is rung on the Pay screen. */
export const markHandedOver = (tx: Tx, actor: Actor, input: SiteOrderActionInput) => advance(tx, actor, input, 'completed', ['accepted', 'ready', 'out_for_delivery']);

export async function listOpenSiteOrders(tx: Tx, actor: Actor, input: { storeId: string; pairingId: string | null }) {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  await requireContext(tx, actor, input.storeId, input.pairingId, false);
  return { orders: await siteOrdersRepo.openStoreOrders(tx, actor.orgId, input.storeId) };
}

/** What the till's frame needs to offer the Online tab: website ordering on at this store, or an order still open. The list and every write check `record_sale` themselves. */
export async function onlineTillFacts(tx: Tx, orgId: string, storeId: string): Promise<{ on: boolean; open: boolean }> {
  const store = (await siteRepo.listLiveStores(tx)).find((s) => s.storeId === storeId);
  const on = !!store && isStoreLiveOnDate(store.liveFrom, toBusinessDate(new Date())) && store.hasSettings && (store.pickupOn || store.deliveryOn);
  return { on, open: (await siteOrdersRepo.openStoreOrders(tx, orgId, storeId)).length > 0 };
}
