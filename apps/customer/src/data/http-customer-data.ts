/**
 * T-721/T-722 (diner app C1, C2) - the real CustomerData: the table join and the live menu talk to /api/diner (this and http-lobby-data are the only files that may call `fetch(`).
 * The diner is identified by HttpOnly cookies the server sets; this layer never sees them. Everything beyond the menu (orders, bill, feedback, sign-up) arrives in C3 on: until then each of those
 * answers "Not available yet" instead of showing made-up data. `base` is '' on the web (same origin); the APK passes the server origin.
 */
import { money } from '@shareat/core/money';
import type { CustomerData } from './customer-data';
import type { MenuItem, MenuVariant, PromoBanner, Result, TableSession } from './types';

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
  soldOut: boolean;
  photoUrl: string | null;
  variants: { id: string; label: string | null; price: string | null; soldOut: boolean; optionGroups: { id: string; name: string; mode: 'single' | 'multi'; min: number; max: number; values: { id: string; name: string; priceDelta: string }[] }[] }[];
}
interface WireMenu {
  categories: { id: string; name: string }[];
  items: WireItem[];
  refills: WireItem[];
}

/** One card per item, in the server's order: category tabs by ERP order, then the Refills section. Pure; exported for the tests. */
export function menuItemsFromWire(menu: WireMenu): MenuItem[] {
  const nameOf = new Map(menu.categories.map((c) => [c.id, c.name]));
  const order = new Map(menu.categories.map((c, i) => [c.id, i]));
  const card = (w: WireItem, category: string): MenuItem => {
    const variants: MenuVariant[] = w.variants.map((v) => ({ id: v.id, label: v.label, price: v.price === null ? null : money(v.price), soldOut: v.soldOut, optionGroups: v.optionGroups.map((g) => ({ ...g, values: g.values.map((o) => ({ ...o, priceDelta: money(o.priceDelta) })) })) }));
    const show = variants.find((v) => !v.soldOut) ?? variants[0];
    return { id: w.id, name: w.name, category, kind: w.kind, price: show?.price ?? money('0'), description: w.description, soldOut: w.soldOut, photoUrl: w.photoUrl, variants };
  };
  const adds = [...menu.items]
    .sort((a, b) => (order.get(a.categoryId) ?? 0) - (order.get(b.categoryId) ?? 0)) // stable: the server's item order holds inside a category
    .map((w) => card(w, nameOf.get(w.categoryId) ?? 'Menu'));
  return [...adds, ...menu.refills.map((w) => card(w, REFILLS_CATEGORY))];
}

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
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE };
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
    return { ok: false, reason: typeof json?.error === 'string' && json.error.length > 0 ? json.error : UNREACHABLE };
  }
  return {
    joinByPin: (pin) => post('/api/diner/join-code', { code: pin }),
    joinByQr: (qrToken) => post('/api/diner/join-qr', { token: qrToken }),
    getMenu: () => call<MenuItem[]>('GET', '/api/diner/menu', null, (j) => (j.menu ? menuItemsFromWire(j.menu as WireMenu) : null)),
    getMenuHash: () => call<string>('GET', '/api/diner/menu/hash', null, (j) => (typeof j.hash === 'string' ? j.hash : null)),
    getBanners: () => get<PromoBanner[]>(`${base}/api/diner/banners`, 'banners'),
    placeOrder: () => na(),
    getOrders: () => na(),
    getBill: () => na(),
    submitFeedback: () => na(),
    requestSignUpCode: () => na(),
    signUp: () => na(),
    signIn: () => na(),
    subscribe: () => () => undefined,
  };
}
