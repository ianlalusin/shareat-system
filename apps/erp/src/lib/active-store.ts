/**
 * UX batch §6b + T-764: the one remembered store for the whole ERP (path /). This file OWNS the cookie, for reads AND writes: no other file names it
 * (the census test in `t764-all-stores.test.ts` fails if one does). Presentation only: scope is still checked by every reader.
 *
 * The cookie holds either a store id (a single store, as before) or `all:<last single store id>` (the "All stores" choice, which keeps the last
 * single store behind it so a one-store screen still has a store to work on). Everything read from it - and from `?store=` - is client input:
 * `storeChoice` only ever hands back an id that is in the list the caller holds.
 */
const ACTIVE_STORE_COOKIE = 'shareat_store';

/** The value `?store=` carries for the "All stores" choice, and the id the top-bar option has. */
export const ALL_STORES = 'all';

/** True for `all` and anything shaped `all:...`: a value no single-store page may ever take as a store id. */
export function isAllStoresValue(value: string | undefined | null): boolean {
  return value === ALL_STORES || (typeof value === 'string' && value.startsWith(`${ALL_STORES}:`));
}

export interface StoreChoice {
  /** The viewer chose "All stores". */
  all: boolean;
  /** The last single store, only when it is still one of `stores`. */
  storeId: string | undefined;
}

/**
 * The ONE parser of the remembered choice. `stores` is what THIS actor holds on THIS route: the id inside the cookie (single or after `all:`) is
 * untrusted and is returned only when it is in that list; anything else (foreign org, out of scope, garbage, nothing after the colon, empty) yields no store.
 */
export function storeChoice(cookieValue: string | undefined | null, stores: readonly { id: string }[]): StoreChoice {
  const raw = cookieValue ?? '';
  const all = isAllStoresValue(raw);
  const id = all ? raw.slice(ALL_STORES.length + 1) : raw;
  return { all, storeId: stores.find((s) => s.id === id)?.id };
}

/**
 * T-771 S1 - the ONE store the top bar shows: the remembered single store when it is in `headerStores`, else the first ACTIVE store, else the first.
 * `AppShell` and every store page ask this, so the header and the page cannot name different stores.
 */
export function topBarStoreId(cookieValue: string | undefined | null, headerStores: readonly { id: string; isActive: boolean }[]): string | undefined {
  return storeChoice(cookieValue, headerStores).storeId ?? (headerStores.find((s) => s.isActive) ?? headerStores[0])?.id;
}

/** `topBarStoreId` reading the cookie jar (`await cookies()`). */
export function topBarStoreIdFromJar(jar: { get(name: string): { value: string } | undefined }, headerStores: readonly { id: string; isActive: boolean }[]): string | undefined {
  return topBarStoreId(jar.get(ACTIVE_STORE_COOKIE)?.value, headerStores);
}

/** True when the cookie names some store (single, or behind `all:`), whether or not this viewer holds it. */
export function cookieNamesAStore(jar: { get(name: string): { value: string } | undefined }): boolean {
  const raw = jar.get(ACTIVE_STORE_COOKIE)?.value ?? '';
  return (isAllStoresValue(raw) ? raw.slice(ALL_STORES.length + 1) : raw) !== '';
}

/** Reads the remembered choice from a cookie jar (`await cookies()`); the pure part stays testable without next/headers. */
export function rememberedStoreChoice(jar: { get(name: string): { value: string } | undefined }, stores: readonly { id: string }[]): StoreChoice {
  return storeChoice(jar.get(ACTIVE_STORE_COOKIE)?.value, stores);
}

/** The `document.cookie` string the picker writes: a store id, or `all:<last single store>`. */
export function activeStoreCookie(choice: { all: boolean; storeId: string | undefined }): string {
  const value = choice.all ? `${ALL_STORES}:${choice.storeId ?? ''}` : (choice.storeId ?? '');
  return `${ACTIVE_STORE_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
}

/** The routes whose screens can show several stores. Plain data so the client picker can import it. */
export interface AllStoresRoute {
  /** Exact path, or the prefix of a family when `prefix` is set. */
  path: string;
  prefix?: true;
  /** Offered only to a viewer who covers the whole organisation (dashboard and reports: a manager gets no total across stores yet). */
  orgWideOnly?: true;
}
export const ALL_STORES_ROUTES: readonly AllStoresRoute[] = [
  { path: '/expenses' },
  { path: '/findings' },
  { path: '/findings/scorecard' },
  { path: '/daily-review' },
  { path: '/liabilities' },
  { path: '/loans' },
  { path: '/owners' },
  { path: '/prepaid' },
  { path: '/money-accounts' },
  { path: '/money-transfers' },
  { path: '/settings/customer-app/feedback' },
  // T-771 S2: the settings screens with one row or card per store follow the top bar (the org-wide pieces on them stay org-wide).
  { path: '/settings/face-clock' },
  { path: '/settings/tablets' },
  { path: '/settings/pos-link' },
  { path: '/settings/social' },
  { path: '/settings/ai-hub' },
  // T-771 S3: the lists that had their own store filter now follow the top bar; "All stores" is every store the viewer holds.
  { path: '/sales-days' },
  { path: '/sales-days/receipts' },
  { path: '/fixed-assets' },
  { path: '/documents' },
  { path: '/payroll/statutory-payments' },
  { path: '/channel-settlements/review' },
  { path: '/statutory-discounts' },
  { path: '/', orgWideOnly: true },
  { path: '/reports', prefix: true, orgWideOnly: true },
];

/** The entry for `pathname`, or undefined on a screen that works on one store. */
export function allStoresRouteFor(pathname: string): AllStoresRoute | undefined {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return ALL_STORES_ROUTES.find((r) => (r.prefix ? clean === r.path || clean.startsWith(`${r.path}/`) : clean === r.path));
}

/** Does this path offer "All stores" to this viewer? Needs two or more stores to mean anything. */
export function offersAllStores(pathname: string, orgWide: boolean, storeCount: number): boolean {
  const route = allStoresRouteFor(pathname);
  return Boolean(route) && storeCount >= 2 && (!route?.orgWideOnly || orgWide);
}
