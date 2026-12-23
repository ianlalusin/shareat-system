/**
 * Pure Manila operating-hours and haversine-distance helpers for the public website shop
 * (T-778 WO-3).
 */
import { BUSINESS_TIMEZONE } from '@shareat/core/datetime';
import type { SiteOpenMode } from '@shareat/db';

const manilaHmFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIMEZONE,
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

/** Current Manila wall-clock time as minutes since midnight [0n, 1439n] (bigint cannot be NaN). */
export function manilaMinutesOf(instant: Date): bigint {
  const parts = manilaHmFormatter.formatToParts(instant);
  const hh = BigInt(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24n;
  const mm = BigInt(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return hh * 60n + mm;
}

/** Parse 'HH:MM' or 'HH:MM:SS' into minutes since midnight [0n, 1439n], or null if invalid. */
export function parseTimeMinutes(raw: string | null | undefined): bigint | null {
  if (!raw) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(raw.trim());
  if (!m) return null;
  return BigInt(m[1]!) * 60n + BigInt(m[2]!);
}

export interface StoreOpenInput {
  readonly hasSettings: boolean;
  readonly openMode: SiteOpenMode | null;
  readonly opensAt: string | null;
  readonly closesAt: string | null;
}

/**
 * Whether a store accepts online orders at `now` (Manila time).
 *
 * Rules (BOSS ruling, 23 Dec 2026):
 *   - No settings row -> closed.
 *   - open_mode = 'open' -> open.
 *   - open_mode = 'closed' -> closed.
 *   - open_mode = 'auto' -> open inside [opens_at, closes_at) in Manila (closing may pass midnight);
 *     no hours set -> closed.
 */
export function isStoreOpenNow(input: StoreOpenInput, now: Date): boolean {
  if (!input.hasSettings || !input.openMode) return false;
  if (input.openMode === 'open') return true;
  if (input.openMode === 'closed') return false;
  const openMin = parseTimeMinutes(input.opensAt);
  const closeMin = parseTimeMinutes(input.closesAt);
  if (openMin === null || closeMin === null || openMin === closeMin) return false;
  const cur = manilaMinutesOf(now);
  if (openMin < closeMin) {
    return cur >= openMin && cur < closeMin;
  }
  // Overnight window (e.g. 17:00 to 02:00 next day).
  return cur >= openMin || cur < closeMin;
}

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;

/** Great-circle distance in kilometres between two WGS84 coordinates. */
export function haversineKm(
  a: { readonly lat: number; readonly lng: number },
  b: { readonly lat: number; readonly lng: number },
): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

/**
 * Exact decimal comparison (in thousandths of a km = metres) without relational operators on
 * string-derived floats: returns true when `distanceKm <= radiusKmText`.
 */
export function isWithinRadiusKm(distanceKm: number, radiusKmText: string): boolean {
  const m = /^(\d+)(?:\.(\d{1,3})\d*)?$/.exec(radiusKmText.trim());
  if (!m) return false;
  const limitMetres = BigInt(m[1]!) * 1000n + BigInt((m[2] ?? '').padEnd(3, '0'));
  const distMetres = BigInt(Math.round(distanceKm * 1000));
  return distMetres <= limitMetres;
}
