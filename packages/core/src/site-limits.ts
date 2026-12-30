/**
 * Technical anti-abuse and request-shape limits for the public website `/api/site/*` routes
 * (T-778 WO-3). Mirrors `packages/core/src/lobby-limits.ts` — a db-free leaf with no imports.
 *
 * Business values (unpaid expiry, retention days, per-address/per-phone/per-store order caps,
 * delivery fee, radius, minimum order, prep time) live in `business_rule_values` and
 * `site_store_settings`, never here.
 */

/** Security (in-memory anti-abuse): public site GET reads (`stores`, `menu`, `packages`) per client address bucket per window. */
export const SITE_READ_LIMIT = 60;
export const SITE_READ_WINDOW_MS = 60_000;

/** Security (in-memory anti-abuse): public site `GET /api/site/menu-photo` per client address bucket per window (a menu page loads many photos at once). */
export const SITE_PHOTO_LIMIT = 600;
export const SITE_PHOTO_WINDOW_MS = 60_000;

/** Security (in-memory anti-abuse): public site `POST /api/site/quote` requests per client address bucket per window. */
export const SITE_QUOTE_LIMIT = 30;
export const SITE_QUOTE_WINDOW_MS = 60_000;

/** Performance: how long the public menu, packages and quote routes may reuse one store's loaded menu. An order never does. */
export const SITE_MENU_CACHE_MS = 10_000;

/** Format: request-shape bounds on a single cart quote / order payload. */
export const SITE_MAX_LINES = 50;
export const SITE_MAX_LINE_QTY = 99;

/** Security: the window `online.order_limit_per_address` counts in. */
export const SITE_ORDER_WINDOW_MS = 10 * 60_000;
