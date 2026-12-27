/**
 * T-778 WO-3 (migration 0362) — per-store online ordering settings for the public website shop.
 *
 * One row per store (PK (org_id, store_id), UNIQUE (store_id)). Null `delivery_radius_km` or
 * `min_order` means no limit. `delivery_on = true` requires `delivery_fee IS NOT NULL`, and a
 * non-null `delivery_radius_km` requires `lat` and `lng`.
 *
 * `shareat_site` reads this table through a RESTRICTIVE one-store policy (`app.site_store`) with
 * no `updated_by` grant, and lists live stores via the `security_barrier` view `site_live_stores`
 * (which never exposes wallet_name, wallet_number, or updated_by). `wallet_qr_file_id` (0367) points at the wallet's QR picture; the site role reads the id only, never the file.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { storedFiles } from './stored-files';
import { stores } from './stores';

export const SITE_OPEN_MODES = ['auto', 'open', 'closed'] as const;
export type SiteOpenMode = (typeof SITE_OPEN_MODES)[number];

export const siteStoreSettings = pgTable(
  'site_store_settings',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),

    openMode: text('open_mode', { enum: SITE_OPEN_MODES }).notNull().default('auto'),
    opensAt: time('opens_at'),
    closesAt: time('closes_at'),
    pickupOn: boolean('pickup_on').notNull().default(true),
    deliveryOn: boolean('delivery_on').notNull().default(false),
    deliveryFee: numeric('delivery_fee', { precision: 14, scale: 2 }),
    deliveryRadiusKm: numeric('delivery_radius_km', { precision: 6, scale: 2 }),
    minOrder: numeric('min_order', { precision: 14, scale: 2 }),
    prepMinutes: integer('prep_minutes').notNull().default(30),
    lat: numeric('lat', { precision: 9, scale: 6 }),
    lng: numeric('lng', { precision: 9, scale: 6 }),
    walletName: text('wallet_name'),
    walletNumber: text('wallet_number'),
    walletQrFileId: uuid('wallet_qr_file_id').references(() => storedFiles.id, { onDelete: 'restrict' }),
    contactPhone: text('contact_phone'),
    serviceNote: text('service_note'),
    updatedBy: uuid('updated_by').references(() => persons.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.storeId], name: 'site_store_settings_pkey' }),
    unique('site_store_settings_store_id_unique').on(t.storeId),
    foreignKey({
      columns: [t.orgId, t.storeId],
      foreignColumns: [stores.orgId, stores.id],
      name: 'site_store_settings_store_id_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.updatedBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'site_store_settings_updated_by_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.walletQrFileId],
      foreignColumns: [storedFiles.orgId, storedFiles.id],
      name: 'site_store_settings_wallet_qr_file_same_org_fk',
    }).onDelete('restrict'),
    check('site_store_settings_open_mode_check', sql`${t.openMode} in ('auto','open','closed')`),
    check(
      'site_store_settings_hours_pair_check',
      sql`(${t.opensAt} is null) = (${t.closesAt} is null) and (${t.opensAt} is null or ${t.opensAt} <> ${t.closesAt})`,
    ),
    check('site_store_settings_hours_range_check', sql`${t.opensAt} < '24:00'::time and ${t.closesAt} < '24:00'::time`),
    check('site_store_settings_delivery_fee_finite_check', sql`${t.deliveryFee} > '-Infinity'::numeric and ${t.deliveryFee} < 'Infinity'::numeric`),
    check('site_store_settings_delivery_fee_nonneg_check', sql`${t.deliveryFee} is null or ${t.deliveryFee} >= 0`),
    check('site_store_settings_delivery_requires_fee_check', sql`not ${t.deliveryOn} or ${t.deliveryFee} is not null`),
    check('site_store_settings_delivery_radius_km_finite_check', sql`${t.deliveryRadiusKm} > '-Infinity'::numeric and ${t.deliveryRadiusKm} < 'Infinity'::numeric`),
    check('site_store_settings_delivery_radius_km_pos_check', sql`${t.deliveryRadiusKm} is null or ${t.deliveryRadiusKm} > 0`),
    check('site_store_settings_min_order_finite_check', sql`${t.minOrder} > '-Infinity'::numeric and ${t.minOrder} < 'Infinity'::numeric`),
    check('site_store_settings_min_order_pos_check', sql`${t.minOrder} is null or ${t.minOrder} > 0`),
    check('site_store_settings_prep_minutes_check', sql`${t.prepMinutes} between 5 and 240`),
    check('site_store_settings_lat_finite_check', sql`${t.lat} > '-Infinity'::numeric and ${t.lat} < 'Infinity'::numeric`),
    check('site_store_settings_lng_finite_check', sql`${t.lng} > '-Infinity'::numeric and ${t.lng} < 'Infinity'::numeric`),
    check('site_store_settings_lat_range_check', sql`${t.lat} is null or ${t.lat} between -90 and 90`),
    check('site_store_settings_lng_range_check', sql`${t.lng} is null or ${t.lng} between -180 and 180`),
    check('site_store_settings_coords_pair_check', sql`(${t.lat} is null) = (${t.lng} is null)`),
    check('site_store_settings_radius_requires_coords_check', sql`${t.deliveryRadiusKm} is null or (${t.lat} is not null and ${t.lng} is not null)`),
    check('site_store_settings_wallet_name_len_check', sql`${t.walletName} is null or length(${t.walletName}) <= 120`),
    check('site_store_settings_wallet_number_len_check', sql`${t.walletNumber} is null or length(${t.walletNumber}) <= 60`),
    check('site_store_settings_contact_phone_len_check', sql`${t.contactPhone} is null or length(${t.contactPhone}) <= 40`),
    check('site_store_settings_service_note_len_check', sql`${t.serviceNote} is null or length(${t.serviceNote}) <= 500`),
  ],
);

export type SiteStoreSettingsRow = typeof siteStoreSettings.$inferSelect;
