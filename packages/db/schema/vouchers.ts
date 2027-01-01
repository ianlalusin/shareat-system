/**
 * T-729 (migration 0327) - one-time promo and complaint vouchers: a code that gives one free a-la-carte item, once, booked as marketing cost (not revenue, not a discount).
 * docs/tasks/729-promo-and-complaint-vouchers.md.
 *
 * `voucher_batches`: one issue run (reason, name, the one free item, the stores it works at, the expiry). Never edited.
 * `vouchers`: one row per code. Stored status is active | used | cancelled; "expired" is DERIVED (active and now() > the batch's expires_at), never stored.
 *
 * T-801 (migration 0375): a batch gives free items (`voucher_batch_items`), a percent or pesos off; `voucher_terms_templates` holds reusable terms.
 * NOTE: hand-added in migration 0327 - ENABLE + FORCE RLS and the org policies, the shape CHECKs (code, status, used_* all set iff used, cancelled_* iff cancelled), the partial unique
 * index vouchers_used_line_key (one live line per voucher), the trigger voucher_batch_items_item_check (the item must be a-la-carte; moved by 0375), the grants, and
 * table_session_lines.voucher_id (declared in pos-v2.ts).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { menuItems } from './menu';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const VOUCHER_REASONS = ['promo', 'complaint'] as const;
export type VoucherReason = (typeof VOUCHER_REASONS)[number];
export const VOUCHER_STATUSES = ['active', 'used', 'cancelled'] as const;
export const VOUCHER_GIVES = ['items', 'percent', 'fixed'] as const;
export type VoucherGives = (typeof VOUCHER_GIVES)[number];
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

export const voucherBatches = pgTable(
  'voucher_batches',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    reason: text('reason', { enum: VOUCHER_REASONS }).notNull(),
    name: text('name').notNull(),
    /** T-801: not read or written any more (voucher_batch_items); kept for the previous release during a deploy. */
    menuItemId: uuid('menu_item_id'),
    /** null = every store of the organisation. */
    storeIds: uuid('store_ids').array(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    issuedBy: uuid('issued_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    gives: text('gives', { enum: VOUCHER_GIVES }).notNull().default('items'),
    /** A percent for 'percent', pesos for 'fixed', NULL for 'items'. */
    value: numeric('value', { precision: 14, scale: 2 }),
    maxOff: numeric('max_off', { precision: 14, scale: 2 }),
    minBill: numeric('min_bill', { precision: 14, scale: 2 }),
    /** The only column that may change after issue (column grant). */
    terms: text('terms'),
  },
  (t) => [
    check('voucher_batches_gives_check', sql`${t.gives} in ('items','percent','fixed')`),
    check('voucher_batches_value_finite_check', sql`${t.value} > '-Infinity'::numeric and ${t.value} < 'Infinity'::numeric`),
    check('voucher_batches_max_off_finite_check', sql`${t.maxOff} > '-Infinity'::numeric and ${t.maxOff} < 'Infinity'::numeric`),
    check('voucher_batches_min_bill_finite_check', sql`${t.minBill} > '-Infinity'::numeric and ${t.minBill} < 'Infinity'::numeric`),
    // NOTE: voucher_batches_gives_shape_check and voucher_batches_terms_check are hand-added in migration 0375.
    unique('voucher_batches_org_id_id_unique').on(t.orgId, t.id),
    index('voucher_batches_org_idx').on(t.orgId, t.createdAt),
    check('voucher_batches_reason_check', sql`${t.reason} in ('promo','complaint')`),
    check('voucher_batches_name_check', sql`length(btrim(${t.name})) between 1 and 120`),
    check('voucher_batches_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    check('voucher_batches_stores_check', sql`${t.storeIds} is null or cardinality(${t.storeIds}) >= 1`),
    foreignKey({ columns: [t.orgId, t.menuItemId], foreignColumns: [menuItems.orgId, menuItems.id], name: 'voucher_batches_item_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.issuedBy], foreignColumns: [persons.orgId, persons.id], name: 'voucher_batches_issued_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const vouchers = pgTable(
  'vouchers',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    batchId: uuid('batch_id').notNull(),
    /** Eight characters from ABCDEFGHJKLMNPQRSTUVWXYZ23456789; unique per organisation. Never written to a log or an audit row in full: audits carry the voucher id. */
    code: text('code').notNull(),
    status: text('status', { enum: VOUCHER_STATUSES }).notNull().default('active'),
    usedStoreId: uuid('used_store_id'),
    usedSessionId: uuid('used_session_id'),
    usedLineId: uuid('used_line_id'),
    usedBy: uuid('used_by'),
    usedAt: timestamp('used_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('vouchers_org_id_id_unique').on(t.orgId, t.id),
    unique('vouchers_org_code_key').on(t.orgId, t.code),
    uniqueIndex('vouchers_used_line_key').on(t.usedLineId).where(sql`${t.usedLineId} is not null`),
    /** T-801: one money voucher (no line) per bill. */
    uniqueIndex('vouchers_used_money_session_key').on(t.usedSessionId).where(sql`${t.status} = 'used' and ${t.usedLineId} is null`),
    index('vouchers_batch_idx').on(t.batchId, t.status),
    index('vouchers_used_session_idx').on(t.usedSessionId).where(sql`${t.usedSessionId} is not null`),
    check('vouchers_code_check', sql`${t.code} ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$'`),
    check('vouchers_status_check', sql`${t.status} in ('active','used','cancelled')`),
    check(
      'vouchers_used_shape_check',
      sql`(${t.status} = 'used') = (${t.usedStoreId} is not null and ${t.usedSessionId} is not null and ${t.usedBy} is not null and ${t.usedAt} is not null) and (${t.status} = 'used' or (${t.usedStoreId} is null and ${t.usedSessionId} is null and ${t.usedLineId} is null and ${t.usedBy} is null and ${t.usedAt} is null))`,
    ),
    check('vouchers_cancelled_shape_check', sql`(${t.status} = 'cancelled') = (${t.cancelledBy} is not null and ${t.cancelledAt} is not null)`),
    foreignKey({ columns: [t.orgId, t.batchId], foreignColumns: [voucherBatches.orgId, voucherBatches.id], name: 'vouchers_batch_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.usedStoreId], foreignColumns: [stores.orgId, stores.id], name: 'vouchers_used_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.usedBy], foreignColumns: [persons.orgId, persons.id], name: 'vouchers_used_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.cancelledBy], foreignColumns: [persons.orgId, persons.id], name: 'vouchers_cancelled_by_same_org_fk' }).onDelete('restrict'),
    // NOTE: the composite FK (used_store_id, used_session_id) -> table_sessions (store_id, id) is hand-added in migration 0327. used_line_id has NO foreign key (it would cycle with table_session_lines.voucher_id and break the cutover purge order); it is in NO_FK_REFERENCES.
  ],
);

export const voucherBatchItems = pgTable(
  'voucher_batch_items',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    batchId: uuid('batch_id').notNull(),
    lineNo: integer('line_no').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    qty: integer('qty').notNull(),
  },
  (t) => [
    unique('voucher_batch_items_batch_line_key').on(t.batchId, t.lineNo),
    unique('voucher_batch_items_batch_item_key').on(t.batchId, t.menuItemId),
    check('voucher_batch_items_line_no_check', sql`${t.lineNo} between 1 and 5`),
    check('voucher_batch_items_qty_check', sql`${t.qty} between 1 and 10`),
    foreignKey({ columns: [t.orgId, t.batchId], foreignColumns: [voucherBatches.orgId, voucherBatches.id], name: 'voucher_batch_items_batch_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.menuItemId], foreignColumns: [menuItems.orgId, menuItems.id], name: 'voucher_batch_items_item_same_org_fk' }).onDelete('restrict'),
  ],
);

export const voucherTermsTemplates = pgTable(
  'voucher_terms_templates',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    body: text('body').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('voucher_terms_templates_name_check', sql`length(btrim(${t.name})) between 1 and 60`),
    check('voucher_terms_templates_body_check', sql`length(${t.body}) between 1 and 2000`),
    // NOTE: the unique index voucher_terms_templates_active_name_key (org_id, lower(btrim(name))) WHERE active is hand-added in migration 0375.
  ],
);
