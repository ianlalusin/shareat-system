/**
 * T-721/T-722 (diner app C1, C2) - the real CustomerData: the table join and the live menu talk to /api/diner (this and http-lobby-data are the only files that may call `fetch(`).
 * The diner is identified by HttpOnly cookies the server sets; this layer never sees them. Orders (T-723) are real; the rest beyond the menu (bill, feedback, sign-up) arrives in C4 on: until then each of those
 * answers "Not available yet" instead of showing made-up data. `base` is '' on the web (same origin); the APK passes the server origin.
 */
import { money } from '@shareat/core/money';
import type { CustomerData } from './customer-data';
import type { Bill, CallReason, FeedbackOutcome, FeedbackState, MenuItem, MenuVariant, Order, OrderLine, OrderStatus, PromoBanner, Result, ServiceRequest, ServiceState, TableSession } from './types';

export const NOT_AVAILABLE_YET = 'Not available yet.';
const UNREACHABLE = 'Could not reach the server. Check your connection and try again.';
export const REFILLS_CATEGORY = 'Refills';

const na = <T>(): Promise<Result<T>> => Promise.resolve({ ok: false, reason: NOT_AVAILABLE_YET });

/** The wire shape of /api/diner/menu (packages/domain/src/diner/menu.ts, with the photo address filled in by the route). */
interface WireItem {
  id: string;
  name: string;
  description: string | null;
  categoryId: string;
  kind: 'addon' | 'refill';
  side?: boolean;
  soldOut: boolean;
  photoUrl: string | null;
  variants: { id: string; label: string | null; price: string | null; soldOut: boolean; isDefault?: boolean; optionGroups: { id: string; name: string; mode: 'single' | 'multi'; min: number; max: number; values: { id: string; name: string; priceDelta: string }[] }[] }[];
}
interface WireMenu {
  categories: { id: string; name: string }[];
  items: WireItem[];
  refills: WireItem[];
  packageName?: string | null;
}

/** One card per item, in the server's order: category tabs by ERP order, then the Refills section. Pure; exported for the tests. */
export function menuItemsFromWire(menu: WireMenu): MenuItem[] {
  const nameOf = new Map(menu.categories.map((c) => [c.id, c.name]));
  const order = new Map(menu.categories.map((c, i) => [c.id, i]));
  const card = (w: WireItem, category: string): MenuItem => {
    const variants: MenuVariant[] = w.variants.map((v) => ({ id: v.id, label: v.label, price: v.price === null ? null : money(v.price), soldOut: v.soldOut, ...(v.isDefault === true ? { isDefault: true } : {}), optionGroups: v.optionGroups.map((g) => ({ ...g, values: g.values.map((o) => ({ ...o, priceDelta: money(o.priceDelta) })) })) }));
    const show = variants.find((v) => !v.soldOut) ?? variants[0];
    return { id: w.id, name: w.name, category, kind: w.kind, ...(w.kind === 'refill' ? { side: w.side === true } : {}), price: show?.price ?? money('0'), description: w.description, soldOut: w.soldOut, photoUrl: w.photoUrl, variants };
  };
  const adds = [...menu.items]
    .sort((a, b) => (order.get(a.categoryId) ?? 0) - (order.get(b.categoryId) ?? 0)) // stable: the server's item order holds inside a category
    .map((w) => card(w, nameOf.get(w.categoryId) ?? 'Menu'));
  return [...adds, ...menu.refills.map((w) => card(w, REFILLS_CATEGORY))];
}

/** The wire shape of one request (packages/domain/src/diner/orders.ts DinerRequestView). */
export interface WireRequest {
  id: string;
  kind: 'addon' | 'refill';
  status: 'pending' | 'confirmed' | 'declined' | 'expired';
  lines: { itemId: string; variantId: string; optionValueIds: string[]; name: string; variantLabel: string | null; optionNames: string[]; qty: number }[];
  createdAt: string;
  declineReason: string | null;
  /** T-733: how far a confirmed request is served. */
  serving?: 'preparing' | 'partly' | 'served' | null;
}
const STATUS_OF: Record<WireRequest['status'], OrderStatus> = { pending: 'waiting', confirmed: 'confirmed', declined: 'declined', expired: 'expired' };

/** A request as the phone's Order. Pure; exported for the tests. The label is the server's own text: name, size, choices. */
export function orderFromWire(w: WireRequest): Order {
  const lines: OrderLine[] = w.lines.map((l) => ({
    itemId: l.itemId,
    qty: l.qty,
    variantId: l.variantId,
    ...(l.optionValueIds.length > 0 ? { optionIds: [...l.optionValueIds] } : {}),
    label: [l.name, [l.variantLabel, ...l.optionNames].filter((x): x is string => !!x).join(', ')].filter(Boolean).join(' - '),
  }));
  // T-733 ruling 1: sent -> confirmed -> served (or declined). A confirmed request reads as partly served or served once the kitchen has served its lines.
  const status: OrderStatus = w.status === 'confirmed' && w.serving === 'served' ? 'served' : w.status === 'confirmed' && w.serving === 'partly' ? 'partly_served' : STATUS_OF[w.status];
  return { orderId: w.id, clientRequestId: w.id, lines, status, placedAt: Date.parse(w.createdAt), kind: w.kind, declineReason: w.declineReason };
}

/** The wire shape of one service request (packages/domain/src/diner/service.ts DinerServiceView). */
export interface WireService {
  id: string;
  kind: 'call_staff' | 'griller' | 'bill_request';
  reason: CallReason | null;
  status: ServiceRequest['status'];
  createdAt: string;
  declineReason: string | null;
}
export const serviceFromWire = (w: WireService): ServiceRequest => ({ id: w.id, kind: w.kind, reason: w.reason, status: w.status, placedAt: Date.parse(w.createdAt), declineReason: w.declineReason });

/** The wire shape of /api/diner/bill (packages/domain/src/diner/bill.ts DinerBillView). Pure; exported for the tests. */
export interface WireBill {
  lines: { name: string; qty: number; heads: number | null; isPackage: boolean; gross: string; discount: string; net: string }[];
  charges: { name: string; qty: number; amount: string }[];
  subtotal: string;
  discountTotal: string;
  /** T-734: loyalty rewards on the table; an older server sends none. */
  loyalty?: { name: string; amount: string }[];
  /** T-801: the percent or peso voucher on the table; an older server sends none. */
  voucher?: { label: string; amount: string } | null;
  total: string;
  vatAmount: string;
  chargeTotal: string;
  amountDue: string;
  vatRegistered: boolean;
}
export function billFromWire(w: WireBill): Bill {
  return {
    lines: w.lines.map((l) => ({ name: l.name, qty: l.qty, heads: l.heads, discount: money(l.discount), amount: money(l.net) })),
    subtotal: money(w.total),
    isEstimate: true,
    discountTotal: money(w.discountTotal),
    ...(w.voucher ? { voucher: { label: w.voucher.label, amount: money(w.voucher.amount) } } : {}),
    ...(w.loyalty && w.loyalty.length > 0 ? { loyalty: w.loyalty.map((l) => ({ name: l.name, amount: money(l.amount) })) } : {}),
    charges: w.charges.map((c) => ({ name: c.name, qty: c.qty, amount: money(c.amount) })),
    chargeTotal: money(w.chargeTotal),
    ...(w.vatRegistered ? { vatAmount: money(w.vatAmount) } : {}),
    amountDue: money(w.amountDue),
  };
}

/** How often the Orders screen asks the server for a change of status while it is open and visible. */
export const ORDERS_POLL_MS = 5000;

export function createHttpCustomerData(base: string): CustomerData {
  async function call<T>(method: 'GET' | 'POST', path: string, body: Record<string, unknown> | null, pick: (json: Record<string, unknown>) => T | null): Promise<Result<T>> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        credentials: 'include',
        cache: 'no-store',
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    const json: Record<string, unknown> | null = await res.json().then((j: unknown) => j as Record<string, unknown>, () => null);
    if (res.ok && json?.ok) {
      const value = pick(json);
      if (value !== null) return { ok: true, value };
    }
    const retryAfterMs = typeof json?.retryAfterMs === 'number' && Number.isFinite(json.retryAfterMs) && json.retryAfterMs > 0 ? json.retryAfterMs : undefined;
    const ended = res.status === 410 ? (true as const) : undefined;
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE, ...(retryAfterMs === undefined ? {} : { retryAfterMs }), ...(ended ? { ended } : {}) };
  }
  const post = (path: string, body: Record<string, unknown>) => call<TableSession>('POST', path, body, (j) => (j.session as TableSession | undefined) ?? null);
  async function get<T>(url: string, key: string): Promise<Result<T>> {
    let res: Response;
    try {
      res = await fetch(url, { method: 'GET', credentials: 'include', cache: 'no-store' });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    const json: Record<string, unknown> | null = await res.json().then((j: unknown) => j as Record<string, unknown>, () => null);
    if (res.ok && json?.ok === true && key in json) return { ok: true, value: json[key] as T };
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE, ...(res.status === 410 ? { ended: true as const } : {}) };
  }
  async function sendFeedback(rating: number, text: string, name: string | undefined): Promise<Result<FeedbackOutcome>> {
    let res: Response;
    try {
      res = await fetch(`${base}/api/diner/feedback`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ rating, suggestion: text, name }) });
    } catch {
      return { ok: false, reason: UNREACHABLE };
    }
    const json: { ok?: boolean; error?: string; outcome?: FeedbackOutcome } | null = await res.json().then((j: unknown) => j as { ok?: boolean; error?: string; outcome?: FeedbackOutcome }, () => null);
    if (res.ok && json?.ok && json.outcome) return { ok: true, value: json.outcome };
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE, ...(res.status === 410 ? { ended: true as const } : {}) };
  }
  return {
    joinByPin: (pin) => post('/api/diner/join-code', { code: pin }),
    joinByQr: (qrToken) => post('/api/diner/join-qr', { token: qrToken }),
    getMenu: () => call<MenuItem[]>('GET', '/api/diner/menu', null, (j) => (j.menu ? menuItemsFromWire(j.menu as WireMenu) : null)),
    getMenuWithHash: () =>
      call<{ items: MenuItem[]; hash: string | null; packageName?: string | null }>('GET', '/api/diner/menu', null, (j) => {
        if (!j.menu) return null;
        const menu = j.menu as WireMenu & { hash?: unknown };
        const packageName = typeof menu.packageName === 'string' && menu.packageName.trim() !== '' ? menu.packageName.trim() : null;
        return { items: menuItemsFromWire(menu), hash: typeof menu.hash === 'string' ? menu.hash : null, packageName };
      }),
    getMenuHash: () => call<string>('GET', '/api/diner/menu/hash', null, (j) => (typeof j.hash === 'string' ? j.hash : null)),
    getBanners: () => get<PromoBanner[]>(`${base}/api/diner/banners`, 'banners'),
    placeOrder: (_session, lines, clientRequestId, kind = 'addon') =>
      call<Order>(
        'POST',
        '/api/diner/requests',
        { requestId: clientRequestId, kind, lines: lines.map((l) => ({ variantId: l.variantId, qty: l.qty, ...(l.optionIds?.length ? { optionValueIds: l.optionIds } : {}) })) },
        (j) => (j.request ? orderFromWire(j.request as WireRequest) : null),
      ),
    getOrders: () => call<Order[]>('GET', '/api/diner/requests', null, (j) => (Array.isArray(j.requests) ? (j.requests as WireRequest[]).map(orderFromWire) : null)),
    getBill: () => call<Bill>('GET', '/api/diner/bill', null, (j) => (j.bill ? billFromWire(j.bill as WireBill) : null)),
    getServiceState: () =>
      call<ServiceState>('GET', '/api/diner/service', null, (j) =>
        Array.isArray(j.requests)
          ? {
              requests: (j.requests as WireService[]).map(serviceFromWire),
              callOpen: j.callOpen === true,
              griller: j.griller ? { name: String((j.griller as { name: string }).name), amount: money(String((j.griller as { amount: string }).amount)) } : null,
              billRequest: j.billRequest ? { id: String((j.billRequest as { id: string }).id), status: (j.billRequest as { status: 'open' | 'paid' }).status, placedAt: Date.parse(String((j.billRequest as { createdAt: string }).createdAt)) } : null,
            }
          : null,
      ),
    callStaff: (_session, clientRequestId, reason) =>
      call<{ request: ServiceRequest; alreadyCalled: boolean }>('POST', '/api/diner/service', { kind: 'call_staff', requestId: clientRequestId, reason }, (j) => (j.request ? { request: serviceFromWire(j.request as WireService), alreadyCalled: j.alreadyCalled === true } : null)),
    requestGriller: (_session, clientRequestId) => call<ServiceRequest>('POST', '/api/diner/service', { kind: 'griller', requestId: clientRequestId }, (j) => (j.request ? serviceFromWire(j.request as WireService) : null)),
    requestBill: (_session, clientRequestId) =>
      call<{ request: ServiceRequest; alreadyRequested: boolean }>('POST', '/api/diner/bill-request', { action: 'request', requestId: clientRequestId }, (j) => (j.request ? { request: serviceFromWire(j.request as WireService), alreadyRequested: j.alreadyRequested === true } : null)),
    cancelBillRequest: (_session, requestId) => call<ServiceRequest>('POST', '/api/diner/bill-request', { action: 'cancel', requestId }, (j) => (j.request ? serviceFromWire(j.request as WireService) : null)),
    // The table and the phone come from the signed cookie the server set, never from these arguments.
    submitFeedback: (_sessionId, _participantId, rating, text, name) => sendFeedback(rating, text, name),
    getFeedbackState: () => get<FeedbackState>(`${base}/api/diner/feedback`, 'state'),
    requestSignUpCode: () => na(),
    signUp: () => na(),
    signIn: () => na(),
    // no push channel: while the Orders screen is open and the page visible, ask again every few seconds (a status the staff changed shows up on its own)
    subscribe: (_session, listener) => {
      const timer = setInterval(() => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') listener({ orderId: '', status: 'waiting' });
      }, ORDERS_POLL_MS);
      return () => clearInterval(timer);
    },
  };
}
