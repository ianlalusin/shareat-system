/**
 * T-778 WO-1 (migration 0360) - public website online orders (`site_orders`) and their append-only
 * status history (`site_order_events`). docs/tasks/778-online-orders.md §5-6; docs/tasks/778-wo-1.md.
 *
 * Money is stored as numeric(14,2) (never float; finite CHECKs). Personal contact fields are required
 * until the retention job sets `personal_cleared_at` and blanks all personal columns while keeping totals.
 *
 * NOTE: hand-added in migration 0360 - ENABLE + FORCE RLS, standard org isolation policies (`org_id = app_current_org()`),
 * narrow NOLOGIN role `shareat_site` + column grants + RESTRICTIVE SELECT/INSERT policies on `site_orders` and
 * store-scoped menu/sold-out/photo/day-close/business-rule reads, view `site_unpaid_order_counts`,
 * `shareat_app` column-level UPDATE grant on `site_orders` (no DELETE), and the ENABLE ALWAYS append-only trigger
 * `site_order_events_append_only` refusing UPDATE and DELETE on `site_order_events`.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { tenders } from './pos-v1';
import { tableSessions } from './pos-v2';
import { stores } from './stores';

export const SITE_ORDER_STATUSES = [
  'placed',
  'awaiting_payment',
  'accepted',
  'ready',
  'out_for_delivery',
  'completed',
  'cancelled',
  'rejected',
  'expired',
] as const;
export type SiteOrderStatus = (typeof SITE_ORDER_STATUSES)[number];

export const SITE_ORDER_FULFILMENTS = ['pickup', 'delivery'] as const;
export type SiteOrderFulfilment = (typeof SITE_ORDER_FULFILMENTS)[number];

export const SITE_ORDER_PAY_METHODS = ['wallet', 'cod'] as const;
export type SiteOrderPayMethod = (typeof SITE_ORDER_PAY_METHODS)[number];

/** Snapshot of one ordered line as priced server-side on the online channel (unitPrice as text decimal money, 2 dp). */
export interface SiteOrderLine {
  readonly variantId: string;
  readonly optionValueIds: readonly string[];
  readonly name: string;
  readonly variantLabel: string | null;
  readonly optionNames: readonly string[];
  readonly qty: number;
  readonly unitPrice: string;
}

export const siteOrders = pgTable(
  'site_orders',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    status: text('status', { enum: SITE_ORDER_STATUSES }).notNull(),
    /** Required while personal_cleared_at IS NULL; nulled together with all other personal columns by retention. */
    contactName: text('contact_name'),
    contactPhone: text('contact_phone'),
    contactEmail: text('contact_email'),
    fulfilment: text('fulfilment', { enum: SITE_ORDER_FULFILMENTS }).notNull(),
    address: text('address'),
    addressNotes: text('address_notes'),
    geoLat: numeric('geo_lat', { precision: 9, scale: 6 }),
    geoLng: numeric('geo_lng', { precision: 9, scale: 6 }),
    notes: text('notes'),
    payMethod: text('pay_method', { enum: SITE_ORDER_PAY_METHODS }).notNull(),
    lines: jsonb('lines').$type<SiteOrderLine[]>().notNull(),
    subtotal: numeric('subtotal', { precision: 14, scale: 2 }).notNull(),
    deliveryFee: numeric('delivery_fee', { precision: 14, scale: 2 }).notNull().default('0'),
    total: numeric('total', { precision: 14, scale: 2 }).notNull(),
    /** Hash of the public order lookup token (raw token is never stored). */
    tokenHash: text('token_hash').notNull(),
    /** Single-use OTP checkout token id, unique per org. */
    checkoutJti: text('checkout_jti').notNull(),
    /** Take-out session opened when staff Accept the order; composite FK (store_id, session_id) -> table_sessions. */
    sessionId: uuid('session_id'),
    paymentConfirmedAt: timestamp('payment_confirmed_at', { withTimezone: true }),
    paymentConfirmedBy: uuid('payment_confirmed_by').references(() => persons.id, { onDelete: 'restrict' }),
    /** Nullable; retention may also blank wallet_reference and cancel_reason to NULL when personal_cleared_at is set. */
    walletReference: text('wallet_reference'),
    tenderId: uuid('tender_id').references(() => tenders.id, { onDelete: 'restrict' }),
    cancelReason: text('cancel_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    personalClearedAt: timestamp('personal_cleared_at', { withTimezone: true }),
  },
  (t) => [
    unique('site_orders_org_id_id_unique').on(t.orgId, t.id),
    unique('site_orders_store_id_id_unique').on(t.storeId, t.id),
    unique('site_orders_org_checkout_jti_unique').on(t.orgId, t.checkoutJti),
    unique('site_orders_token_hash_unique').on(t.tokenHash),
    // NOTE: site_orders_session_key partial UNIQUE (session_id) WHERE session_id IS NOT NULL - hand-added in migration 0360.
    uniqueIndex('site_orders_session_key')
      .on(t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    index('site_orders_store_status_idx').on(t.storeId, t.status, t.createdAt),
    // NOTE: site_orders_org_phone_idx partial index (org_id, contact_phone, created_at) WHERE contact_phone IS NOT NULL - hand-added in migration 0360.
    index('site_orders_org_phone_idx')
      .on(t.orgId, t.contactPhone, t.createdAt)
      .where(sql`${t.contactPhone} is not null`),
    check(
      'site_orders_status_check',
      sql`${t.status} in ('placed','awaiting_payment','accepted','ready','out_for_delivery','completed','cancelled','rejected','expired')`,
    ),
    check('site_orders_fulfilment_check', sql`${t.fulfilment} in ('pickup','delivery')`),
    check('site_orders_pay_method_check', sql`${t.payMethod} in ('wallet','cod')`),
    check(
      'site_orders_personal_shape_check',
      sql`(${t.personalClearedAt} is null and ${t.contactName} is not null and length(btrim(${t.contactName})) between 1 and 120 and ${t.contactPhone} is not null and length(btrim(${t.contactPhone})) between 3 and 30) or (${t.personalClearedAt} is not null and ${t.contactName} is null and ${t.contactPhone} is null and ${t.contactEmail} is null and ${t.address} is null and ${t.addressNotes} is null and ${t.geoLat} is null and ${t.geoLng} is null and ${t.notes} is null)`,
    ),
    check(
      'site_orders_delivery_address_check',
      sql`${t.fulfilment} <> 'delivery' or ${t.personalClearedAt} is not null or (${t.address} is not null and length(btrim(${t.address})) between 1 and 300)`,
    ),
    check('site_orders_contact_email_check', sql`${t.contactEmail} is null or char_length(${t.contactEmail}) <= 254`),
    check('site_orders_address_check', sql`${t.address} is null or char_length(${t.address}) <= 300`),
    check('site_orders_address_notes_check', sql`${t.addressNotes} is null or char_length(${t.addressNotes}) <= 300`),
    check('site_orders_notes_check', sql`${t.notes} is null or char_length(${t.notes}) <= 500`),
    check('site_orders_geo_lat_finite_check', sql`${t.geoLat} > '-Infinity'::numeric and ${t.geoLat} < 'Infinity'::numeric`),
    check('site_orders_geo_lng_finite_check', sql`${t.geoLng} > '-Infinity'::numeric and ${t.geoLng} < 'Infinity'::numeric`),
    check('site_orders_geo_lat_check', sql`${t.geoLat} is null or ${t.geoLat} between -90 and 90`),
    check('site_orders_geo_lng_check', sql`${t.geoLng} is null or ${t.geoLng} between -180 and 180`),
    check('site_orders_lines_check', sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) between 1 and 100`),
    check('site_orders_subtotal_finite_check', sql`${t.subtotal} > '-Infinity'::numeric and ${t.subtotal} < 'Infinity'::numeric`),
    check('site_orders_subtotal_non_negative_check', sql`${t.subtotal} >= 0`),
    check('site_orders_delivery_fee_finite_check', sql`${t.deliveryFee} > '-Infinity'::numeric and ${t.deliveryFee} < 'Infinity'::numeric`),
    check('site_orders_delivery_fee_non_negative_check', sql`${t.deliveryFee} >= 0`),
    check('site_orders_total_finite_check', sql`${t.total} > '-Infinity'::numeric and ${t.total} < 'Infinity'::numeric`),
    check('site_orders_total_non_negative_check', sql`${t.total} >= 0`),
    check('site_orders_total_sum_check', sql`${t.total} = ${t.subtotal} + ${t.deliveryFee}`),
    check('site_orders_token_hash_check', sql`length(btrim(${t.tokenHash})) >= 32`),
    check('site_orders_checkout_jti_check', sql`length(btrim(${t.checkoutJti})) between 1 and 200`),
    check(
      'site_orders_payment_confirm_pair_check',
      sql`(${t.paymentConfirmedAt} is null) = (${t.paymentConfirmedBy} is null)`,
    ),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'site_orders_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'site_orders_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.paymentConfirmedBy], foreignColumns: [persons.orgId, persons.id], name: 'site_orders_payment_confirmed_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.tenderId], foreignColumns: [tenders.orgId, tenders.id], name: 'site_orders_tender_id_same_org_fk' }).onDelete('restrict'),
  ],
);

export const siteOrderEvents = pgTable(
  'site_order_events',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite same-store FK (store_id, order_id) -> site_orders(store_id, id) only (matches session_id). */
    orderId: uuid('order_id').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    byPersonId: uuid('by_person_id').references(() => persons.id, { onDelete: 'restrict' }),
    kind: text('kind').notNull(),
    /** Never personal data: site_order_events is append-only and is not edited by personal-data retention. */
    note: text('note'),
  },
  (t) => [
    // NOTE: the append-only trigger site_order_events_append_only (BEFORE UPDATE OR DELETE, ENABLE ALWAYS) is hand-added in migration 0360.
    index('site_order_events_order_at_idx').on(t.orderId, t.at),
    check('site_order_events_kind_check', sql`length(btrim(${t.kind})) between 1 and 60`),
    check('site_order_events_note_check', sql`${t.note} is null or length(btrim(${t.note})) between 1 and 500`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'site_order_events_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.orderId], foreignColumns: [siteOrders.storeId, siteOrders.id], name: 'site_order_events_order_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.byPersonId], foreignColumns: [persons.orgId, persons.id], name: 'site_order_events_by_person_same_org_fk' }).onDelete('restrict'),
  ],
);

export type SiteOrderRow = typeof siteOrders.$inferSelect;
export type SiteOrderEventRow = typeof siteOrderEvents.$inferSelect;
