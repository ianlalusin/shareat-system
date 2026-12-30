/**
 * T-778 WO-7a - the pure half of the till's Online tab: the list's shape, its three pills, what each row offers and why a button is off, and when to poll.
 * No React, no network. The server (`packages/domain/src/site/staff.ts`) judges every write; nothing here decides money.
 */
import type { SiteOrderFulfilment, SiteOrderPayMethod, SiteOrderStatus } from '@shareat/db/schema';

export const ONLINE_POLL_MS = 15_000;
export const ONLINE_NEEDS_INTERNET = 'Needs internet.';
export const ONLINE_NOT_PAIRED = 'Online orders are run from the store tablet.';
export const ONLINE_NOT_LOADED = 'The list could not be refreshed. It will try again.';

/** One row of `/api/pos/online/list`. */
export interface OnlineOrder {
  orderId: string;
  status: SiteOrderStatus;
  fulfilment: SiteOrderFulfilment;
  payMethod: SiteOrderPayMethod;
  name: string | null;
  phone: string | null;
  address: string | null;
  addressNotes: string | null;
  notes: string | null;
  lines: readonly { name: string; variantLabel: string | null; optionNames: readonly string[]; qty: number }[];
  total: string;
  sessionId: string | null;
  paymentConfirmed: boolean;
  paid: boolean;
  tableVoided: boolean;
  tenderId: string | null;
  createdAtMs: number;
}

export type Group = 'waiting' | 'preparing' | 'ready';
export const GROUPS: readonly { key: Group; label: string }[] = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready' },
];

export function groupOf(status: SiteOrderStatus): Group | null {
  if (status === 'awaiting_payment' || status === 'placed' || status === 'expired') return 'waiting';
  if (status === 'accepted') return 'preparing';
  return status === 'ready' || status === 'out_for_delivery' ? 'ready' : null;
}

export function ordersIn(orders: readonly OnlineOrder[], group: Group): OnlineOrder[] {
  return orders.filter((o) => groupOf(o.status) === group).sort((a, b) => a.createdAtMs - b.createdAtMs || a.orderId.localeCompare(b.orderId));
}

/** The one order whose Accept is filled: the oldest that can be accepted. */
export const filledAcceptId = (orders: readonly OnlineOrder[]): string | null => ordersIn(orders, 'waiting').find((o) => o.status === 'placed')?.orderId ?? null;

/** Orders not yet accepted that someone must still act on; an expired one is not counted. */
const toAct = (orders: readonly OnlineOrder[]) => orders.filter((o) => o.status === 'placed' || o.status === 'awaiting_payment');
export const toActCount = (orders: readonly OnlineOrder[]): number => toAct(orders).length;
/** `seen` null = the first list this screen got, which never rings. */
export const newToAct = (seen: ReadonlySet<string> | null, orders: readonly OnlineOrder[]): string[] =>
  seen === null ? [] : toAct(orders).map((o) => o.orderId).filter((id) => !seen.has(id));

export type OnlineActionName = 'accept' | 'reject' | 'cancel' | 'confirm' | 'takeBack' | 'ready' | 'out' | 'pay' | 'handOver';
export interface OnlineButton {
  action: OnlineActionName;
  label: string;
  title: string;
  /** Why it is off; null = it can be tapped. */
  blocked: string | null;
  filled: boolean;
}
export interface ActionContext {
  online: boolean;
  paired: boolean;
  filledId: string | null;
}

const WORDS: Record<OnlineActionName, [label: string, title: string]> = {
  accept: ['Accept', 'Accept the order'],
  reject: ['Reject', 'Reject the order'],
  cancel: ['Cancel', 'Cancel the order'],
  confirm: ['Confirm', 'Confirm the wallet payment'],
  takeBack: ['Take back', 'Take back the payment'],
  ready: ['Ready', 'Mark it ready'],
  out: ['Send out', 'Out for delivery'],
  pay: ['Pay', 'Open the Pay screen'],
  handOver: ['Hand over', 'Hand over the order'],
};

export function actionsFor(o: OnlineOrder, c: ActionContext): { row: OnlineButton[]; more: OnlineButton[] } {
  const off = !c.paired ? ONLINE_NOT_PAIRED : !c.online ? ONLINE_NEEDS_INTERNET : null;
  const make = (action: OnlineActionName, why: string | null = null, filled = false): OnlineButton => ({
    action, label: WORDS[action][0], title: WORDS[action][1], blocked: off ?? why, filled,
  });
  const row: OnlineButton[] = [];
  const more: OnlineButton[] = [];
  const wallet = o.payMethod === 'wallet';
  const canTakeBack = wallet && o.paymentConfirmed && !o.paid;

  if (o.status === 'expired') return { row: [make('confirm')], more };
  if (o.status === 'awaiting_payment' || o.status === 'placed') {
    if (o.status === 'awaiting_payment') row.push(make('confirm'));
    else row.push(make('accept', null, o.orderId === c.filledId));
    row.push(make('reject', o.paymentConfirmed ? 'Money was received. Take it back first.' : null));
    if (canTakeBack) more.push(make('takeBack'));
    return { row, more };
  }
  if (o.tableVoided && !o.paid) {
    if (canTakeBack) row.push(make('takeBack'));
    row.push(make('cancel'));
    return { row, more };
  }
  row.push(o.paid ? make('handOver') : make('pay', wallet && !o.paymentConfirmed ? 'Confirm the wallet payment first.' : null));
  if (wallet && !o.paymentConfirmed) row.push(make('confirm'));
  if (o.status === 'accepted') row.push(make('ready'));
  if (o.status === 'ready' && o.fulfilment === 'delivery') row.push(make('out'));
  if (!o.paid) row.push(make('cancel', o.paymentConfirmed ? 'Money was received. Complete the sale, then refund it.' : null));
  if (o.status === 'accepted' && o.fulfilment === 'delivery') more.push(make('out'));
  if (canTakeBack) more.push(make('takeBack'));
  return { row, more };
}

/** `activeWallets` null = the tablet has no price list yet, so nothing is claimed. */
export function walletOffNote(o: OnlineOrder, activeWallets: readonly string[] | null): string | null {
  if (!activeWallets || !o.paymentConfirmed || o.paid || !o.tenderId || activeWallets.includes(o.tenderId)) return null;
  return 'The confirmed payment type is switched off. Take back, then confirm another.';
}

export const headline = (o: OnlineOrder): string => o.name?.trim() || 'Old order';

export function ageText(createdAtMs: number, nowMs: number): string {
  const min = Math.max(0, Math.floor((nowMs - createdAtMs) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** The Online tab's Pay request. Dropped, not kept, once the cashier has something open or the table is already paid: a late load must never flip their screen. */
export const payRequestStep = (a: { loaded: boolean; listed: boolean; paid: boolean; busy: boolean }): 'wait' | 'open' | 'drop' =>
  a.busy || a.paid ? 'drop' : a.loaded && a.listed ? 'open' : 'wait';

/** What the server's layout says about this store. */
export interface OnlineFacts {
  /** Website ordering is switched on at this store. */
  on: boolean;
  /** An order was still open when the page was served. */
  open: boolean;
}
export const onlineShown = (facts: OnlineFacts | undefined, state: { orders: readonly OnlineOrder[]; loaded: boolean }): boolean =>
  facts?.on === true || (state.loaded ? state.orders.length > 0 : facts?.open === true);

export const shouldPoll = (a: { paired: boolean; online: boolean; offlineActor: boolean; recordSale: boolean; shown: boolean }): boolean =>
  a.paired && a.online && !a.offlineActor && a.recordSale && a.shown;
