/**
 * T-727 (migration 0324) - the diner app's promo banners (v1 "flash ads"): per store, an image, what a tap does (close it, or open a link), active, and an order.
 * docs/tasks/727-diner-erp-controls.md rule 5.
 *
 * The image is a `stored_files` row of purpose `diner_banner`. A banner is never deleted: "delete" sets `active` false and the row is kept. The link is https only and at most
 * 500 characters; it is required exactly when the tap opens a link (both held by CHECKs). The diner role has NO grant on this table or on stored_files: the diner app reads
 * banners through a server function under the system principal that returns short-lived signed URLs.
 *
 * NOTE: hand-added in migration 0324 - ENABLE + FORCE RLS and the org policy, the shape CHECKs and the grants (shareat_app SELECT, INSERT, column UPDATE; no DELETE).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { storedFiles } from './stored-files';
import { stores } from './stores';

export const DINER_BANNER_CLICKS = ['close', 'link'] as const;
export type DinerBannerClick = (typeof DINER_BANNER_CLICKS)[number];

export const dinerBanners = pgTable(
  'diner_banners',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    storedFileId: uuid('stored_file_id').notNull().references(() => storedFiles.id, { onDelete: 'restrict' }),
    clickBehavior: text('click_behavior', { enum: DINER_BANNER_CLICKS }).notNull(),
    linkUrl: text('link_url'),
    active: boolean('active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdBy: uuid('created_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('diner_banners_store_idx').on(t.storeId, t.active, t.sortOrder),
    index('diner_banners_file_idx').on(t.storedFileId),
    check('diner_banners_click_behavior_check', sql`${t.clickBehavior} in ('close','link')`),
    check('diner_banners_link_shape_check', sql`(${t.clickBehavior} = 'link') = (${t.linkUrl} is not null)`),
    check('diner_banners_link_url_check', sql`${t.linkUrl} is null or (${t.linkUrl} ~ '^https://[^[:space:]]+$' and char_length(${t.linkUrl}) <= 500)`),
    check('diner_banners_sort_order_check', sql`${t.sortOrder} between 0 and 1000`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_banners_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storedFileId], foreignColumns: [storedFiles.orgId, storedFiles.id], name: 'diner_banners_stored_file_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_banners_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_banners_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type DinerBannerRow = typeof dinerBanners.$inferSelect;
