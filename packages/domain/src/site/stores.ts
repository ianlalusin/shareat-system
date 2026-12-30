/**
 * T-778 WO-3 — public list of branches served by v2 (`GET /api/site/stores`).
 *
 * Reads the `site_live_stores` security_barrier view under `withSitePrincipal` (`shareat_site`):
 * only active stores whose `pos_stores.mode = 'live'` and `live_from <= today` (Manila) appear.
 * Wallet fields and internal staff identifiers are never read or returned.
 */
import { businessDayRange, parseBusinessDate, toBusinessDate, type BusinessDate } from '@shareat/core/datetime';
import { siteRepo, type SiteLiveStoreRow, type Tx } from '@shareat/db';
import { isStoreOpenNow } from './hours';

/** Public branch entry for the website store picker (v1 `getStorefrontStores` field names). */
export interface PublicSiteStore {
  readonly storeId: string;
  readonly code: string;
  readonly name: string;
  readonly openNow: boolean;
  readonly pickupEnabled: boolean;
  readonly deliveryEnabled: boolean;
  readonly deliveryFee: string | null;
  readonly deliveryRadiusKm: string | null;
  readonly minOrder: string | null;
  readonly prepEtaMinutes: number;
  readonly contactPhone: string | null;
  readonly serviceAreaNote: string;
  readonly lat: number | null;
  readonly lng: number | null;
}

function coordOrNull(v: string | null): number | null {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** True when `liveFrom` (YYYY-MM-DD) is on or before `today` (Manila calendar date). */
export function isStoreLiveOnDate(liveFrom: string, today: BusinessDate): boolean {
  let parsed: BusinessDate;
  try {
    parsed = parseBusinessDate(liveFrom);
  } catch {
    return false;
  }
  return businessDayRange(parsed).start.getTime() <= businessDayRange(today).start.getTime();
}

/** Pure projection from one `site_live_stores` row into the public website store shape. */
export function toPublicSiteStore(row: SiteLiveStoreRow, now: Date): PublicSiteStore {
  const lat = coordOrNull(row.lat);
  const lng = coordOrNull(row.lng);
  const validPair = lat !== null && lng !== null;
  return {
    storeId: row.storeId,
    code: row.code,
    name: row.name,
    openNow: isStoreOpenNow(row, now),
    pickupEnabled: row.pickupOn,
    deliveryEnabled: row.deliveryOn && row.deliveryFee !== null,
    deliveryFee: row.deliveryFee,
    deliveryRadiusKm: row.deliveryRadiusKm,
    minOrder: row.minOrder,
    prepEtaMinutes: row.prepMinutes,
    contactPhone: row.contactPhone,
    serviceAreaNote: row.serviceNote ?? '',
    lat: validPair ? lat : null,
    lng: validPair ? lng : null,
  };
}

/** Pure filter + projection over raw `site_live_stores` rows for `now`. */
export function filterLiveSiteStores(rows: readonly SiteLiveStoreRow[], now: Date): PublicSiteStore[] {
  const today = toBusinessDate(now);
  return rows
    .filter((r) => isStoreLiveOnDate(r.liveFrom, today))
    .map((r) => toPublicSiteStore(r, now));
}

/** Branches currently live on v2 for the bound org (runs inside `withSitePrincipal`). */
export async function listSiteStores(tx: Tx, opts?: { readonly now?: Date }): Promise<PublicSiteStore[]> {
  const now = opts?.now ?? new Date();
  const rows = await siteRepo.listLiveStores(tx);
  return filterLiveSiteStores(rows, now);
}
