/**
 * T-778 WO-3 — SQL reads for the public website (`/api/site/*`), running under `withSitePrincipal`
 * (`shareat_site`, migrations 0360 + 0362). Every query selects ONLY columns granted to `shareat_site`
 * or reads the `security_barrier` view `site_live_stores`. The one exception is `orderOfSession`, a staff read for the till.
 */
import { sql } from 'drizzle-orm';
import type { SiteOrderPayMethod } from '../../schema/site-orders';
import type { SiteOpenMode } from '../../schema/site-store-settings';
import type { Tx } from '../client';

export interface SiteLiveStoreRow {
  readonly storeId: string;
  readonly code: string;
  readonly name: string;
  readonly timezone: string;
  readonly liveFrom: string;
  readonly openMode: SiteOpenMode | null;
  readonly opensAt: string | null;
  readonly closesAt: string | null;
  readonly pickupOn: boolean;
  readonly deliveryOn: boolean;
  readonly deliveryFee: string | null;
  readonly deliveryRadiusKm: string | null;
  readonly minOrder: string | null;
  readonly prepMinutes: number;
  readonly lat: string | null;
  readonly lng: string | null;
  readonly contactPhone: string | null;
  readonly serviceNote: string | null;
  readonly hasSettings: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mapLiveStore(r: Record<string, unknown>): SiteLiveStoreRow {
  return {
    storeId: String(r.store_id),
    code: String(r.code),
    name: String(r.name),
    timezone: String(r.timezone),
    liveFrom: String(r.live_from).slice(0, 10),
    openMode: r.open_mode == null ? null : (String(r.open_mode) as SiteOpenMode),
    opensAt: r.opens_at == null ? null : String(r.opens_at),
    closesAt: r.closes_at == null ? null : String(r.closes_at),
    pickupOn: Boolean(r.pickup_on),
    deliveryOn: Boolean(r.delivery_on),
    deliveryFee: r.delivery_fee == null ? null : String(r.delivery_fee),
    deliveryRadiusKm: r.delivery_radius_km == null ? null : String(r.delivery_radius_km),
    minOrder: r.min_order == null ? null : String(r.min_order),
    prepMinutes: Number(r.prep_minutes ?? 30),
    lat: r.lat == null ? null : String(r.lat),
    lng: r.lng == null ? null : String(r.lng),
    contactPhone: r.contact_phone == null ? null : String(r.contact_phone),
    serviceNote: r.service_note == null ? null : String(r.service_note),
    hasSettings: Boolean(r.has_settings),
  };
}

/** All active POS-live stores of the bound org from `site_live_stores` (never exposes wallet or updated_by). */
export async function listLiveStores(tx: Tx): Promise<SiteLiveStoreRow[]> {
  const rows = (await tx.execute(sql`
    select store_id::text as store_id, code, name, timezone, live_from::text as live_from,
           open_mode, opens_at::text as opens_at, closes_at::text as closes_at,
           pickup_on, delivery_on, delivery_fee::text as delivery_fee,
           delivery_radius_km::text as delivery_radius_km, min_order::text as min_order,
           prep_minutes, lat::text as lat, lng::text as lng,
           contact_phone, service_note, has_settings
      from site_live_stores
     order by name asc, code asc
  `)) as unknown as Record<string, unknown>[];
  return rows.map(mapLiveStore);
}

/** Find one active POS-live store of the bound org by store code (case-insensitive) or UUID store_id. */
export async function getLiveStoreByRef(tx: Tx, ref: string): Promise<SiteLiveStoreRow | null> {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.length > 64) return null;
  const rows = (await tx.execute(
    UUID_RE.test(trimmed)
      ? sql`
          select store_id::text as store_id, code, name, timezone, live_from::text as live_from,
                 open_mode, opens_at::text as opens_at, closes_at::text as closes_at,
                 pickup_on, delivery_on, delivery_fee::text as delivery_fee,
                 delivery_radius_km::text as delivery_radius_km, min_order::text as min_order,
                 prep_minutes, lat::text as lat, lng::text as lng,
                 contact_phone, service_note, has_settings
            from site_live_stores
           where store_id = ${trimmed}::uuid
           limit 1`
      : sql`
          select store_id::text as store_id, code, name, timezone, live_from::text as live_from,
                 open_mode, opens_at::text as opens_at, closes_at::text as closes_at,
                 pickup_on, delivery_on, delivery_fee::text as delivery_fee,
                 delivery_radius_km::text as delivery_radius_km, min_order::text as min_order,
                 prep_minutes, lat::text as lat, lng::text as lng,
                 contact_phone, service_note, has_settings
            from site_live_stores
           where lower(code) = lower(${trimmed})
           limit 1`,
  )) as unknown as Record<string, unknown>[];
  return rows[0] ? mapLiveStore(rows[0]) : null;
}

/** The website order a till session was opened from, if any (`session_id` is unique). Staff principal. */
export async function orderOfSession(tx: Tx, orgId: string, storeId: string, sessionId: string): Promise<{ orderId: string; payMethod: SiteOrderPayMethod; paymentConfirmed: boolean; status: string; tenderId: string | null; tenderName: string | null; reference: string | null; total: string } | null> {
  const rows = (await tx.execute(sql`
    select o.id::text as id, o.status, o.pay_method, o.payment_confirmed_at is not null as confirmed, o.tender_id::text as tender_id, t.name as tender_name, o.wallet_reference, o.total::text as total
      from site_orders o
      left join tenders t on t.id = o.tender_id and t.org_id = o.org_id
     where o.org_id = ${orgId}::uuid and o.store_id = ${storeId}::uuid and o.session_id = ${sessionId}::uuid
  `)) as unknown as Record<string, unknown>[];
  return rows[0] ? {
    orderId: String(rows[0].id), reference: rows[0].wallet_reference === null ? null : String(rows[0].wallet_reference),
    payMethod: String(rows[0].pay_method) as SiteOrderPayMethod, paymentConfirmed: Boolean(rows[0].confirmed), status: String(rows[0].status),
    tenderId: rows[0].tender_id === null ? null : String(rows[0].tender_id), tenderName: rows[0].tender_name === null ? null : String(rows[0].tender_name), total: String(rows[0].total),
  } : null;
}
