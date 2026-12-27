/**
 * T-778 WO-4 - SQL for website orders. Everything but `expireUnpaidOrders` and `clearOldOrderContacts` runs under `withSitePrincipal` (`shareat_site`), which may name only the
 * columns migration 0360 grants it: raw SQL, because a drizzle insert lists every column.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Decimal, Money } from '@shareat/core/money';
import { siteOrderEvents, siteOrders } from '../../schema/site-orders';
import type { SiteOrderFulfilment, SiteOrderLine, SiteOrderPayMethod, SiteOrderStatus } from '../../schema/site-orders';
import type { Tx } from '../client';

export interface SiteOrderRow {
  readonly id: string;
  readonly storeId: string;
  readonly status: SiteOrderStatus;
  readonly fulfilment: SiteOrderFulfilment;
  readonly payMethod: SiteOrderPayMethod;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly address: string | null;
  readonly addressNotes: string | null;
  readonly lines: readonly SiteOrderLine[];
  readonly subtotal: string;
  readonly deliveryFee: string;
  readonly total: string;
  readonly createdAtMs: number;
  /** Age by the database clock. */
  readonly ageSeconds: number;
}

export interface NewSiteOrder {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly status: 'placed' | 'awaiting_payment';
  readonly contactName: string;
  readonly contactPhone: string;
  readonly contactEmail: string | null;
  readonly fulfilment: SiteOrderFulfilment;
  readonly address: string | null;
  readonly addressNotes: string | null;
  readonly geoLat: Decimal<'9,6'> | null;
  readonly geoLng: Decimal<'9,6'> | null;
  readonly notes: string | null;
  readonly payMethod: SiteOrderPayMethod;
  readonly lines: readonly SiteOrderLine[];
  readonly subtotal: Money;
  readonly deliveryFee: Money;
  readonly total: Money;
  readonly tokenHash: string;
  readonly checkoutJti: string;
}

export interface SiteStoreContact {
  readonly walletName: string | null;
  readonly walletNumber: string | null;
  readonly contactPhone: string | null;
  readonly prepMinutes: number;
  readonly hasWalletQr: boolean;
}

const rowsOf = async (tx: Tx, query: ReturnType<typeof sql>): Promise<Record<string, unknown>[]> =>
  (await tx.execute(query)) as unknown as Record<string, unknown>[];

const text = (v: unknown): string | null => (v == null ? null : String(v));

const COLUMNS = sql`id::text as id, store_id::text as store_id, status, fulfilment, pay_method, contact_name, contact_phone, address, address_notes,
  lines, subtotal::text as subtotal, delivery_fee::text as delivery_fee, total::text as total,
  (extract(epoch from created_at) * 1000)::bigint::text as created_ms, extract(epoch from (now() - created_at))::bigint::text as age_seconds`;

function mapOrder(r: Record<string, unknown>): SiteOrderRow {
  return {
    id: String(r.id),
    storeId: String(r.store_id),
    status: String(r.status) as SiteOrderStatus,
    fulfilment: String(r.fulfilment) as SiteOrderFulfilment,
    payMethod: String(r.pay_method) as SiteOrderPayMethod,
    contactName: text(r.contact_name),
    contactPhone: text(r.contact_phone),
    address: text(r.address),
    addressNotes: text(r.address_notes),
    lines: (typeof r.lines === 'string' ? JSON.parse(r.lines) : r.lines) as SiteOrderLine[],
    subtotal: String(r.subtotal),
    deliveryFee: String(r.delivery_fee),
    total: String(r.total),
    createdAtMs: Number(r.created_ms),
    ageSeconds: Number(r.age_seconds),
  };
}

export async function orderByTokenHash(tx: Tx, orgId: string, tokenHash: string): Promise<SiteOrderRow | null> {
  const [r] = await rowsOf(tx, sql`select ${COLUMNS} from site_orders where org_id = ${orgId}::uuid and token_hash = ${tokenHash}`);
  return r ? mapOrder(r) : null;
}

/** One order by id; the row-level policy shows it only to its own token hash or phone. */
export async function orderById(tx: Tx, orgId: string, id: string): Promise<SiteOrderRow | null> {
  const [r] = await rowsOf(tx, sql`select ${COLUMNS} from site_orders where org_id = ${orgId}::uuid and id = ${id}::uuid`);
  return r ? mapOrder(r) : null;
}

export async function newestOrdersOfPhone(tx: Tx, orgId: string, storeId: string, phone: string, limit: number): Promise<SiteOrderRow[]> {
  const rows = await rowsOf(
    tx,
    sql`select ${COLUMNS} from site_orders
         where org_id = ${orgId}::uuid and store_id = ${storeId}::uuid and contact_phone = ${phone}
         order by created_at desc, id desc limit ${limit}`,
  );
  return rows.map(mapOrder);
}

export async function countUnpaidOrdersOfPhone(tx: Tx, orgId: string, phone: string): Promise<bigint> {
  const [r] = await rowsOf(
    tx,
    sql`select count(*)::int as n from site_orders
         where org_id = ${orgId}::uuid and contact_phone = ${phone} and status in ('awaiting_payment', 'placed')`,
  );
  return BigInt(String(r?.n ?? 0));
}

export async function countUnpaidWalletOrdersOfStore(tx: Tx, storeId: string): Promise<bigint> {
  const [r] = await rowsOf(tx, sql`select unpaid_count from site_unpaid_order_counts where store_id = ${storeId}::uuid`);
  return BigInt(String(r?.unpaid_count ?? 0));
}

export async function storeContact(tx: Tx, orgId: string, storeId: string): Promise<SiteStoreContact | null> {
  const [r] = await rowsOf(
    tx,
    sql`select wallet_name, wallet_number, contact_phone, prep_minutes, wallet_qr_file_id is not null as has_wallet_qr from site_store_settings
         where org_id = ${orgId}::uuid and store_id = ${storeId}::uuid`,
  );
  return r
    ? { walletName: text(r.wallet_name), walletNumber: text(r.wallet_number), contactPhone: text(r.contact_phone), prepMinutes: Number(r.prep_minutes), hasWalletQr: r.has_wallet_qr === true }
    : null;
}

/** Held to the end of the transaction, so two posts for one key run one after the other. */
export async function lockForOrdering(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** The order and its one `placed` event. */
export async function insertPlacedOrder(tx: Tx, o: NewSiteOrder): Promise<void> {
  await tx.execute(sql`
    insert into site_orders (id, org_id, store_id, status, contact_name, contact_phone, contact_email, fulfilment, address, address_notes,
                             geo_lat, geo_lng, notes, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
    values (${o.id}::uuid, ${o.orgId}::uuid, ${o.storeId}::uuid, ${o.status}, ${o.contactName}, ${o.contactPhone}, ${o.contactEmail}, ${o.fulfilment},
            ${o.address}, ${o.addressNotes}, ${o.geoLat}, ${o.geoLng}, ${o.notes}, ${o.payMethod}, ${JSON.stringify(o.lines)}::jsonb,
            ${o.subtotal}, ${o.deliveryFee}, ${o.total}, ${o.tokenHash}, ${o.checkoutJti})`);
  await tx.execute(sql`
    insert into site_order_events (id, org_id, store_id, order_id, kind)
    values (uuidv7(), ${o.orgId}::uuid, ${o.storeId}::uuid, ${o.id}::uuid, 'placed')`);
}

/** Staff/system principal. One statement by the database clock; a confirmed payment is left alone. Returns how many expired. */
export async function expireUnpaidOrders(tx: Tx, orgId: string, minutes: number): Promise<number> {
  const rows = await rowsOf(
    tx,
    sql`with gone as (
          update site_orders set status = 'expired', updated_at = now()
           where org_id = ${orgId}::uuid and status = 'awaiting_payment' and payment_confirmed_at is null
             and created_at < now() - make_interval(mins => ${minutes}::int)
          returning id, org_id, store_id
        )
        insert into site_order_events (org_id, store_id, order_id, kind)
        select org_id, store_id, id, 'expired' from gone
        returning order_id`,
  );
  return rows.length;
}

/**
 * T-778 WO-33 - system principal. One statement by the database clock over every status; `updated_at` is not moved. Irreversible.
 * Returns how many orders were blanked.
 */
export async function clearOldOrderContacts(tx: Tx, orgId: string, days: number): Promise<number> {
  const rows = await rowsOf(
    tx,
    sql`update site_orders
           set contact_name = null, contact_phone = null, contact_email = null, address = null, address_notes = null,
               geo_lat = null, geo_lng = null, notes = null, wallet_reference = null, cancel_reason = null, personal_cleared_at = now()
         where org_id = ${orgId}::uuid and personal_cleared_at is null
           and updated_at < now() - make_interval(days => ${days}::int)
        returning id`,
  );
  return rows.length;
}

// ---------------------------------------------------------------------------------------------------------------------
// T-778 WO-5 - the till's actions on an order. Staff principal (`shareat_app`), one store.
// ---------------------------------------------------------------------------------------------------------------------
export interface StaffSiteOrder {
  readonly id: string;
  readonly status: SiteOrderStatus;
  readonly fulfilment: SiteOrderFulfilment;
  readonly payMethod: SiteOrderPayMethod;
  readonly lines: readonly SiteOrderLine[];
  readonly notes: string | null;
  readonly deliveryFee: string;
  readonly total: string;
  readonly sessionId: string | null;
  readonly paymentConfirmed: boolean;
  readonly walletReference: string | null;
  readonly tenderId: string | null;
  readonly createdAtMs: number;
}

export async function staffOrder(tx: Tx, orgId: string, storeId: string, id: string, opts: { forUpdate?: boolean } = {}): Promise<StaffSiteOrder | null> {
  const [r] = await rowsOf(
    tx,
    sql`select id::text as id, status, fulfilment, pay_method, lines, notes, delivery_fee::text as delivery_fee, total::text as total, session_id::text as session_id,
               payment_confirmed_at is not null as confirmed, wallet_reference, tender_id::text as tender_id, (extract(epoch from created_at) * 1000)::bigint::text as created_ms
          from site_orders
         where org_id = ${orgId}::uuid and store_id = ${storeId}::uuid and id = ${id}::uuid ${opts.forUpdate ? sql`for update` : sql``}`,
  );
  return r
    ? {
        id: String(r.id),
        status: String(r.status) as SiteOrderStatus,
        fulfilment: String(r.fulfilment) as SiteOrderFulfilment,
        payMethod: String(r.pay_method) as SiteOrderPayMethod,
        lines: (typeof r.lines === 'string' ? JSON.parse(r.lines) : r.lines) as SiteOrderLine[],
        notes: text(r.notes),
        deliveryFee: String(r.delivery_fee),
        total: String(r.total),
        sessionId: text(r.session_id),
        paymentConfirmed: Boolean(r.confirmed),
        walletReference: text(r.wallet_reference),
        tenderId: text(r.tender_id),
        createdAtMs: Number(r.created_ms),
      }
    : null;
}

export interface SiteOrderChange {
  readonly status?: SiteOrderStatus;
  readonly sessionId?: string;
  readonly cancelReason?: string;
  /** A person confirms the money, or null takes the confirmation away. */
  readonly payment?: { readonly personId: string; readonly reference: string; readonly tenderId: string } | null;
}

/** One UPDATE guarded by the status it moves from. False = the order was not in one of them. */
export async function changeStaffOrder(tx: Tx, orgId: string, storeId: string, id: string, from: readonly SiteOrderStatus[], change: SiteOrderChange): Promise<boolean> {
  const p = change.payment;
  const rows = await tx
    .update(siteOrders)
    .set({
      updatedAt: sql`now()`,
      status: change.status,
      sessionId: change.sessionId,
      cancelReason: change.cancelReason,
      ...(p === undefined
        ? {}
        : { paymentConfirmedAt: p ? sql`now()` : null, paymentConfirmedBy: p?.personId ?? null, walletReference: p?.reference ?? null, tenderId: p?.tenderId ?? null }),
    })
    .where(and(eq(siteOrders.orgId, orgId), eq(siteOrders.storeId, storeId), eq(siteOrders.id, id), inArray(siteOrders.status, [...from])))
    .returning({ id: siteOrders.id });
  return rows.length === 1;
}

/** Another order of the store already holds this wallet reference as a confirmed payment on the same tender. */
export async function referenceHeld(tx: Tx, orgId: string, storeId: string, exceptOrderId: string, tenderId: string, reference: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from site_orders
     where org_id = ${orgId}::uuid and store_id = ${storeId}::uuid and id <> ${exceptOrderId}::uuid and tender_id = ${tenderId}::uuid
       and payment_confirmed_at is not null and lower(btrim(wallet_reference)) = lower(${reference})
     limit 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}

export async function insertStaffEvent(tx: Tx, orgId: string, storeId: string, orderId: string, kind: string, personId: string): Promise<void> {
  await tx.insert(siteOrderEvents).values({ orgId, storeId, orderId, kind, byPersonId: personId });
}

/** The orders the till still acts on, oldest first; an expired one stays for a day so a late payment can be confirmed. */
export async function openStoreOrders(tx: Tx, orgId: string, storeId: string) {
  const rows = await rowsOf(
    tx,
    sql`select o.id::text as id, o.status, o.fulfilment, o.pay_method, o.contact_name, o.contact_phone, o.address, o.address_notes, o.notes, o.lines,
               o.subtotal::text as subtotal, o.delivery_fee::text as delivery_fee, o.total::text as total, o.session_id::text as session_id,
               o.payment_confirmed_at is not null as confirmed, o.tender_id::text as tender_id, (extract(epoch from o.created_at) * 1000)::bigint::text as created_ms,
               s.status as session_status
          from site_orders o
          left join table_sessions s on s.store_id = o.store_id and s.id = o.session_id
         where o.org_id = ${orgId}::uuid and o.store_id = ${storeId}::uuid
           and (o.status in ('awaiting_payment', 'placed', 'accepted', 'ready', 'out_for_delivery')
                or (o.status = 'expired' and o.created_at > now() - interval '1 day'))
         order by o.created_at, o.id`,
  );
  return rows.map((r) => ({
    orderId: String(r.id),
    status: String(r.status) as SiteOrderStatus,
    fulfilment: String(r.fulfilment) as SiteOrderFulfilment,
    payMethod: String(r.pay_method) as SiteOrderPayMethod,
    name: text(r.contact_name),
    phone: text(r.contact_phone),
    address: text(r.address),
    addressNotes: text(r.address_notes),
    notes: text(r.notes),
    lines: (typeof r.lines === 'string' ? JSON.parse(r.lines) : r.lines) as SiteOrderLine[],
    subtotal: String(r.subtotal),
    deliveryFee: String(r.delivery_fee),
    total: String(r.total),
    sessionId: text(r.session_id),
    paymentConfirmed: Boolean(r.confirmed),
    paid: r.session_status === 'paid',
    tableVoided: r.session_status === 'voided',
    tenderId: text(r.tender_id),
    createdAtMs: Number(r.created_ms),
  }));
}
