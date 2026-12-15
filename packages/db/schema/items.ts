/**
 * The item master, and the lines that make up a supplier invoice. T-145.
 *
 * ## ⭐ Why this table is ORG-level when v1's is per-store
 *
 * Ian, 2026-08-28: *"yes, i want to track item prices over time."* Measured against v1's live
 * data, that is impossible on its shape: **842 item records across six stores, but only 385
 * distinct names** — 187 of them existing in more than one store as separate documents with
 * separate ids, separate costs, and sometimes separate units. `white onion` is ₱61/kg at Lipa,
 * ₱130/kg at Malvar, and priced in **pcs** at Padre Garcia. A price chart over that has nothing
 * to group by, and averaging it is worse than not drawing it.
 *
 * ## ⛔ There is no stored cost here, and there never will be
 *
 * v1 has `costPerUnit` on every item. It is **zero on 595 of 842 items (71%)** — a snapshot
 * nobody maintained, which is DEF-075's pattern for the seventh time. Cost is derived from
 * `supplierInvoiceLines` (`repo/items.ts`'s `priceHistory`), so it cannot go stale.
 *
 * ## ⚠️ The one place this project deliberately STORES rather than derives
 *
 * `supplierInvoiceLines.conversionFactor` is snapshotted on the line, not read from the item.
 * The distinction matters and is not a contradiction: a balance is a *consequence* of facts and
 * must be recomputed, but a conversion used in a past transaction **is** a fact. If a price query
 * joined to the item for its factor, correcting a pack size next year would silently rewrite what
 * we paid last year.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { expenseCategories, expenseSubcategories } from './expenses';
import { persons } from './persons';
import { stores } from './stores';
import { supplierInvoices } from './suppliers';

/** v1's own vocabulary, from live data: raw_material 340 · supply 207 · retail 234 ·
 *  meat_slab 17 · meat_sliced 44. The meat split is real, not decorative. */
/** T-502 S1: `service` (rent, power, water, internet) is bought on an invoice but NEVER stocked: base unit pcs, purchasable, never sold
 *  (CHECKs `items_service_*`, migration 0224) and refused by trigger on every stock table. */
export const ITEM_KINDS = ['raw_material', 'supply', 'retail', 'meat_slab', 'meat_sliced', 'service'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** T-343 S6a — presentation label, exhaustive over `ITEM_KINDS`. */
export const ITEM_KIND_LABEL: Readonly<Record<ItemKind, string>> = {
  raw_material: 'Raw material',
  supply: 'Supply',
  retail: 'Retail item',
  meat_slab: 'Meat (slab)',
  meat_sliced: 'Meat (sliced)',
  service: 'Service',
};

function humanise(value: string): string {
  const spaced = value.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Total: a value outside `ITEM_KINDS` (`prepped`, a v1 code) humanises instead of throwing. */
export function itemKindLabel(value: string): string {
  return Object.hasOwn(ITEM_KIND_LABEL, value) ? ITEM_KIND_LABEL[value as ItemKind] : humanise(value);
}

/**
 * ⛔ **Units of measure only — never containers.** v1 has 33 items whose `baseUnit` is `box` or
 * `pack`, which is a modelling error: a box is a quantity of something, not a way of measuring it.
 * Containers are PURCHASE units (below) and convert to one of these.
 */
export const BASE_UNITS = ['pcs', 'kg', 'g', 'ltr', 'ml', 'roll'] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];

/** What a supplier may bill in: any base unit, plus the containers v1's data actually uses. */
export const PURCHASE_UNITS = [...BASE_UNITS, 'box', 'pack', 'case', 'sack', 'tray', 'dozen'] as const;
export type PurchaseUnit = (typeof PURCHASE_UNITS)[number];

/** ⭐ `merged` is a third state, not a deletion — a merged item keeps pointing at its winner so
 *  every invoice line that referenced it still resolves, and so the duplicate's existence stays
 *  visible to whoever investigates a price anomaly later. */
export const ITEM_STATUSES = ['active', 'inactive', 'merged'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** Item code `CHWN-001` (T-386): 4 characters from the name + 3 digits. Unique per org, ignoring case. */
    // NOTE: items_code_never_reused trigger hand-added in migration 0189 (T-386)
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ITEM_KINDS }).notNull(),
    /** ⭐ The canonical unit every price is normalised to before it is compared. */
    // NOTE: base_unit history guard (items_unit_history_exists + items_base_unit_fixed) hand-added in migration 0186
    baseUnit: text('base_unit', { enum: BASE_UNITS }).notNull(),
    status: text('status', { enum: ITEM_STATUSES }).notNull().default('active'),
    /**
     * ⭐ **What this item may be bought and sold as — three INDEPENDENT facts** (T-149).
     *
     * Not an enum, because most items are sold to nobody and an enum has nowhere to put them:
     *
     * | | retail | wholesale | purchasable |
     * |---|---|---|---|
     * | Samgyup bento box | ✅ | ⛔ | ⛔ — we make it |
     * | Beef Premium 5kg pack | ⛔ | ✅ | ✅ |
     * | Milkis | ✅ | ✅ | ✅ |
     * | Charcoal, gloves, tissue | ⛔ | ⛔ | ✅ |
     *
     * Same shape as Odoo's "Can be Sold" / "Can be Purchased", which keeps ONE product master
     * across channels rather than a product per channel.
     */
    isPurchasable: boolean('is_purchasable').notNull().default(true),
    /** À la carte: dine-in, take-out, online. ⚠️ T-401 (migration 0196): the ERP now owns the menu (`menu_items`,
     *  `menu_item_variants`, `menu_offers`; bible row 307). This flag is never a second copy of the menu. It is KEPT: it is
     *  the a la carte tick (T-696, bible row 531) - the item screen owns only the tick, the Menu owns price, availability and kitchen. */
    sellableRetail: boolean('sellable_retail').notNull().default(false),
    /** A franchisee or external buyer. Enforced at `setPrice`: no wholesale rate without it. */
    sellableWholesale: boolean('sellable_wholesale').notNull().default(false),
    /**
     * ⭐ T-151. Price this item off ANOTHER item's cost — v1's `costBasisProductId`. Sliced meat
     * prices off its source slab, because the slab is what was actually bought and so is the only
     * thing with a real received cost. Resolved first, before this item's own history.
     */
    costBasisItemId: uuid('cost_basis_item_id'),
    /** Set together with `status = 'merged'` — the DB refuses one without the other. */
    mergedIntoId: uuid('merged_into_id'),
    /**
     * ⭐ T-176 §6. A sliced product's source slab. Bare `uuid` — no `.references()` — same
     * self-referencing convention as `mergedIntoId` above; the FK, the `kind = 'meat_sliced'`
     * CHECK, and the two database-level refusals (an item may not recategorise away from
     * `meat_slab` while a child points at it; a child's `base_unit` must match its slab's) all
     * live in migration `0125_t176_production.sql`, not here. The PARENT side of invariant 7 (a slab with
     * children cannot change unit) is `items_base_unit_fixed`, migration `0186` (T-378).
     */
    parentSlabItemId: uuid('parent_slab_item_id'),
    /**
     * ⭐ T-443 R1 (migration 0210). One level of variations: `Kimchi 250g` / `Kimchi 500g` / `Kimchi 10kg` are each a full item
     * (own code, stock, price history) grouped under a top-level `Kimchi`. Not a pack size of one pool (Ian, R-A).
     * NOTE: hand-added in migration 0210 - the same-org composite FK `items_variant_of_same_org_fk` (items_org_id_id_unique),
     * the CHECK `items_variant_not_self_check`, and the BEFORE INSERT OR UPDATE trigger `items_variant_guard` (serialized per org in migration 0211) (one level, parent
     * not merged, same kind, a parent cannot change kind or merge while it has variations).
     */
    variantOfItemId: uuid('variant_of_item_id'),
    /**
     * T-391 S1 (migration 0193). A DEFAULT buying unit and its ratio to the base unit: box of 24 pcs = `box` / `24`.
     * Both or neither; never equal to the base unit. A default only: invoice and delivery lines snapshot their own
     * factor. Written by `setItemPurchaseUnit` alone; `createItem` does not take it.
     */
    purchaseUnit: text('purchase_unit', { enum: PURCHASE_UNITS }),
    purchaseFactor: numeric('purchase_factor', { precision: 14, scale: 6 }),
    /**
     * T-401 S6 (migration 0198). A per-item override of the org's usage tolerance band, a fraction (0.0500 = 5%); NULL = use
     * `organizations.usage_tolerance`. Written by `setItemUsageTolerance` alone (admin).
     */
    usageTolerance: numeric('usage_tolerance', { precision: 5, scale: 4 }),
    /**
     * T-502 S1 (migration 0224). The default expense category of what this item is bought for, so cost drivers read Group -> Category -> Item.
     * NULL for items made before T-502; required when a request is approved (domain). Same-org composite FK only (no single-column FK).
     */
    expenseCategoryId: uuid('expense_category_id'),
    /** T-502 section 11 (0224). Optional middle level under the category; REQUIRED at approval when the category has an active one. Trigger `items_subcategory_matches_category`. */
    expenseSubcategoryId: uuid('expense_subcategory_id'),
    /**
     * T-728 S2 (migration 0325). The MAKER's barcode (EAN/UPC or any printed code a supplier uses): optional, one per item, unique per org
     * ignoring case. Not our own item code (that is what our QR labels encode). Written by `setItemBarcode` alone.
     * The partial unique index `items_org_barcode_key` below is WHERE barcode IS NOT NULL: a plain one would refuse two items that both have none.
     */
    barcode: text('barcode'),
    notes: text('notes'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    // NOTE: the index is on upper(code) since migration 0189 (T-386), under the same name.
    uniqueIndex('items_org_code_key').on(t.orgId, sql`upper(${t.code})`),
    /** ⛔ "Pork Belly" and "pork belly" are ONE thing — case-insensitive, because 187
     *  duplicate names across v1's stores is exactly how a price chart stops summing. */
    uniqueIndex('items_org_name_key').on(t.orgId, sql`lower(${t.name})`),
    // T-728 S2 (0325): one barcode names one item per org, ignoring case.
    uniqueIndex('items_org_barcode_key').on(t.orgId, sql`upper(${t.barcode})`).where(sql`${t.barcode} IS NOT NULL`),
    index('items_org_status_idx').on(t.orgId, t.status),
    // T-443 R1 (0210): partial in the SQL (WHERE variant_of_item_id IS NOT NULL); the FK check and "list its variations" use it.
    index('items_variant_of_idx').on(t.variantOfItemId),
    check('items_variant_not_self_check', sql`${t.variantOfItemId} IS NULL OR ${t.variantOfItemId} <> ${t.id}`),
    check('items_code_not_blank_check', sql`length(trim(${t.code})) > 0`),
    // T-386 S6 (migration 0192): 4 letters/digits, a dash, 3 digits, never 000. Added NOT VALID then validated.
    check('items_code_shape_check', sql`${t.code} ~ '^[A-Z0-9]{4}-[0-9]{3}$' and right(${t.code}, 3) <> '000'`),
    check('items_name_not_blank_check', sql`length(trim(${t.name})) > 0`),
    // T-728 S2 (0325): 4-64 letters, digits, dots or dashes; NULL is fine.
    check('items_barcode_shape_check', sql`${t.barcode} IS NULL OR ${t.barcode} ~ '^[0-9A-Za-z.-]{4,64}$'`),
    // T-502 S1 (0224): the service shape (R6). items_kind_check itself is hand-written SQL (a text enum has no CHECK in the builder).
    // NOTE: trigger items_name_alias_guard hand-added in migration 0224 (an item cannot take a name an alias holds, R5); the
    // service_item_never_stocked triggers live on the stock tables.
    check('items_service_unit_check', sql`${t.kind} <> 'service' OR ${t.baseUnit} = 'pcs'`),
    check('items_service_never_sold_check', sql`${t.kind} <> 'service' OR (NOT ${t.sellableRetail} AND NOT ${t.sellableWholesale})`),
    check('items_service_purchasable_check', sql`${t.kind} <> 'service' OR ${t.isPurchasable}`),
    check('items_service_not_variation_check', sql`${t.kind} <> 'service' OR ${t.variantOfItemId} IS NULL`),
    // T-502 S1 (0224): partial in the SQL (WHERE expense_category_id IS NOT NULL).
    index('items_expense_category_idx').on(t.orgId, t.expenseCategoryId),
    // T-391 S1 (0193). The unit list is PURCHASE_UNITS; a test reads it back from pg_constraint.
    check('items_purchase_pair_check', sql`(${t.purchaseUnit} IS NULL) = (${t.purchaseFactor} IS NULL)`),
    check(
      'items_purchase_unit_check',
      sql`${t.purchaseUnit} IS NULL OR (${t.purchaseUnit} in ('pcs','kg','g','ltr','ml','roll','box','pack','case','sack','tray','dozen') AND ${t.purchaseUnit} <> ${t.baseUnit})`,
    ),
    check('items_usage_tolerance_check', sql`${t.usageTolerance} IS NULL OR (${t.usageTolerance} >= 0 AND ${t.usageTolerance} <= 1)`),
    check('items_usage_tolerance_finite_check', sql`${t.usageTolerance} > '-Infinity'::numeric and ${t.usageTolerance} < 'Infinity'::numeric`),
    check('items_purchase_factor_finite_check', sql`${t.purchaseFactor} > '-Infinity'::numeric and ${t.purchaseFactor} < 'Infinity'::numeric`),
    check(
      'items_purchase_factor_check',
      sql`${t.purchaseFactor} IS NULL OR (${t.purchaseFactor} > 0 AND ${t.purchaseFactor} < 'Infinity'::numeric)`,
    ),
    // T-398 S1 / DEF-491, migration 0194 - same-org twins of the single-column persons/stores FKs
    // above: RLS checks only this row's own org_id and the FK check runs as the table owner, so a
    // cross-org person/store was accepted. They reference `persons_org_id_id_unique` /
    // `stores_org_id_id_unique` (hand-added in migration 0194, see schema/persons.ts, schema/stores.ts).
    foreignKey({
      columns: [t.orgId, t.createdBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'items_created_by_same_org_fk',
    }).onDelete('restrict'),
    // T-443 R1 (0210): a variation's parent is an item of the SAME org. Targets `items_org_id_id_unique` (migration 0196).
    foreignKey({
      columns: [t.orgId, t.variantOfItemId],
      foreignColumns: [t.orgId, t.id],
      name: 'items_variant_of_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `cost_basis_item_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.costBasisItemId],
      foreignColumns: [t.orgId, t.id],
      name: 'items_cost_basis_item_id_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `merged_into_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.mergedIntoId],
      foreignColumns: [t.orgId, t.id],
      name: 'items_merged_into_id_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `parent_slab_item_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.parentSlabItemId],
      foreignColumns: [t.orgId, t.id],
      name: 'items_parent_slab_item_id_same_org_fk',
    }).onDelete('restrict'),
    // T-502 S1, migration 0224 - the category is a category of the SAME org; references `expense_categories_org_id_id_unique` (0213).
    foreignKey({
      columns: [t.orgId, t.expenseCategoryId],
      foreignColumns: [expenseCategories.orgId, expenseCategories.id],
      name: 'items_expense_category_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.expenseSubcategoryId],
      foreignColumns: [expenseSubcategories.orgId, expenseSubcategories.id],
      name: 'items_expense_subcategory_same_org_fk',
    }).onDelete('restrict'),
  ],
);

export const supplierInvoiceLines = pgTable(
  'supplier_invoice_lines',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    supplierInvoiceId: uuid('supplier_invoice_id')
      .notNull()
      // A line is genuinely part of its invoice, not a record that could outlive it.
      .references(() => supplierInvoices.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    /** What the supplier called it, verbatim. Kept because the paper says what the paper says,
     *  and renaming the item must not rewrite a past bill. */
    description: text('description'),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
    /** The unit the supplier actually billed in — may be a container. */
    purchaseUnit: text('purchase_unit', { enum: PURCHASE_UNITS }).notNull(),
    /**
     * ⭐ **Snapshotted, never looked up later.** See this file's header: correcting a pack size
     * next year must not rewrite what a past invoice says we paid.
     */
    conversionFactor: numeric('conversion_factor', { precision: 14, scale: 6 }).notNull(),
    /** Per PURCHASE unit, as billed. ₱ per base unit is derived, never typed. */
    unitPrice: numeric('unit_price', { precision: 14, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 14, scale: 2 }).notNull(),
  },
  (t) => [
    uniqueIndex('supplier_invoice_lines_invoice_line_key').on(t.supplierInvoiceId, t.lineNo),
    index('supplier_invoice_lines_item_idx').on(t.itemId),
    check('supplier_invoice_lines_quantity_finite_check', sql`${t.quantity} > '-Infinity'::numeric and ${t.quantity} < 'Infinity'::numeric`),
    check('supplier_invoice_lines_conversion_factor_finite_check', sql`${t.conversionFactor} > '-Infinity'::numeric and ${t.conversionFactor} < 'Infinity'::numeric`),
    check('supplier_invoice_lines_unit_price_finite_check', sql`${t.unitPrice} > '-Infinity'::numeric and ${t.unitPrice} < 'Infinity'::numeric`),
    check('supplier_invoice_lines_line_total_finite_check', sql`${t.lineTotal} > '-Infinity'::numeric and ${t.lineTotal} < 'Infinity'::numeric`),
  ],
);

export const ITEM_REQUEST_STATUSES = ['requested', 'approved', 'rejected'] as const;
export type ItemRequestStatus = (typeof ITEM_REQUEST_STATUSES)[number];

/**
 * ⭐ Everyone below super-admin ASKS for an item; a super-admin decides. Ian, 2026-08-28.
 *
 * Fuzzy matching degrades as a catalogue grows — a 0.5 similarity floor that separates 385 names
 * cleanly will produce noise at 3,000. A human reviewing every addition does not degrade, which is
 * why the approval is the strong control and the trigram check is only the assistant that makes
 * the human's job possible.
 */
export const itemRequests = pgTable(
  'item_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    kind: text('kind', { enum: ITEM_KINDS }).notNull(),
    baseUnit: text('base_unit', { enum: BASE_UNITS }).notNull(),
    /** T-378 R7: what the requester ticked; copied to the item at approval (the approver may override). */
    isPurchasable: boolean('is_purchasable').notNull().default(true),
    sellableRetail: boolean('sellable_retail').notNull().default(false),
    sellableWholesale: boolean('sellable_wholesale').notNull().default(false),
    reason: text('reason'),
    /** T-443 R1 (0210). The top-level item this request is a variation of; copied to the item at approval (the approver may change it). */
    variantOfItemId: uuid('variant_of_item_id'),
    /** T-502 S1 (0224). The requester's expense category; copied to the item at approval (the approver may change it). */
    expenseCategoryId: uuid('expense_category_id'),
    /** T-502 section 11 (0224). The requester's sub-category; copied to the item at approval. Trigger `item_requests_subcategory_matches_category`. */
    expenseSubcategoryId: uuid('expense_subcategory_id'),
    status: text('status', { enum: ITEM_REQUEST_STATUSES }).notNull().default('requested'),
    /** ⚠️ Frozen at request time. Recomputing at approval would answer a different question — the
     *  catalogue moves — and the approver needs to see what the requester was shown. */
    similarWarning: text('similar_warning'),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => persons.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    createdItemId: uuid('created_item_id').references(() => items.id, { onDelete: 'restrict' }),
  },
  (t) => [
    index('item_requests_org_status_idx').on(t.orgId, t.status),
    // T-443 R4 (0210): the database backstop of the request-time duplicate guard. Partial in the SQL: WHERE status = 'requested'.
    // Two identical OPEN requests cannot exist; a decided one never blocks a new ask.
    uniqueIndex('item_requests_open_name_key').on(t.orgId, sql`lower(${t.name})`).where(sql`${t.status} = 'requested'`),
    // T-502 S1 (0224): the service shape (R6), same as items.
    check('item_requests_service_unit_check', sql`${t.kind} <> 'service' OR ${t.baseUnit} = 'pcs'`),
    check('item_requests_service_never_sold_check', sql`${t.kind} <> 'service' OR (NOT ${t.sellableRetail} AND NOT ${t.sellableWholesale})`),
    check('item_requests_service_purchasable_check', sql`${t.kind} <> 'service' OR ${t.isPurchasable}`),
    check('item_requests_service_not_variation_check', sql`${t.kind} <> 'service' OR ${t.variantOfItemId} IS NULL`),
    foreignKey({
      columns: [t.orgId, t.expenseCategoryId],
      foreignColumns: [expenseCategories.orgId, expenseCategories.id],
      name: 'item_requests_expense_category_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.expenseSubcategoryId],
      foreignColumns: [expenseSubcategories.orgId, expenseSubcategories.id],
      name: 'item_requests_expense_subcategory_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S1 / DEF-491, migration 0194 - same-org twins of the single-column persons FKs above
    // (see the note in schema/persons.ts for the unique they reference).
    foreignKey({
      columns: [t.orgId, t.requestedBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'item_requests_requested_by_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.decidedBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'item_requests_decided_by_same_org_fk',
    }).onDelete('restrict'),
    // T-443 R1 (0210): same-org twin for the requested parent; targets `items_org_id_id_unique` (migration 0196).
    foreignKey({
      columns: [t.orgId, t.variantOfItemId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_requests_variant_of_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `created_item_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.createdItemId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_requests_created_item_id_same_org_fk',
    }).onDelete('restrict'),
  ],
);

/**
 * ⭐ T-502 S1 (migration 0224). Other names for an item: chili / sili / siling pula -> "Siling Labuyo". The picker matches them (S3);
 * the item keeps ONE official name. An alias is added or removed, never edited. Unique per org ignoring case and surrounding spaces.
 *
 * NOTE: hand-added in migration 0224 - ENABLE + FORCE RLS and the policy `item_aliases_org_isolation` (app_current_org()), the unique
 * EXPRESSION index `item_aliases_org_alias_key` on (org_id, lower(trim(alias))) (the builder cannot say it; do NOT restore a
 * uniqueIndex line here), the trigger `item_aliases_name_guard` (an alias may not equal an item NAME) and its mirror
 * `items_name_alias_guard` on items, and the grants (SELECT, INSERT, DELETE; no UPDATE).
 */
export const itemAliases = pgTable(
  'item_aliases',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id').notNull(),
    alias: text('alias').notNull(),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('item_aliases_item_idx').on(t.orgId, t.itemId),
    check('item_aliases_alias_not_blank_check', sql`length(trim(${t.alias})) > 0`),
    foreignKey({
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_aliases_item_id_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.createdBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'item_aliases_created_by_same_org_fk',
    }).onDelete('restrict'),
  ],
);

/**
 * ⭐ T-443 R2 (migration 0210). "These two look alike and are NOT the same item" (Samyang Cheese / Samyang 4 Cheese). A pair
 * is stored once, ordered (`item_a_id < item_b_id`), and `findDuplicateCandidates` skips it. Deleting the row (Undo) brings the
 * pair back. Org-scoped; a super-admin dismissed it.
 *
 * NOTE: hand-added in migration 0210 - ENABLE + FORCE RLS and the policy `item_duplicate_dismissals_org_isolation`
 * (app_current_org()), the CHECK `item_duplicate_dismissals_order_check` (a < b), and the grants (SELECT, INSERT, DELETE; no
 * UPDATE: a dismissal is made or undone, never edited).
 */
export const itemDuplicateDismissals = pgTable(
  'item_duplicate_dismissals',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    itemAId: uuid('item_a_id').notNull(),
    itemBId: uuid('item_b_id').notNull(),
    note: text('note'),
    dismissedBy: uuid('dismissed_by').notNull(),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('item_duplicate_dismissals_pair_key').on(t.orgId, t.itemAId, t.itemBId),
    check('item_duplicate_dismissals_order_check', sql`${t.itemAId} < ${t.itemBId}`),
    foreignKey({
      columns: [t.orgId, t.itemAId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_duplicate_dismissals_item_a_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.itemBId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_duplicate_dismissals_item_b_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.dismissedBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'item_duplicate_dismissals_dismissed_by_same_org_fk',
    }).onDelete('restrict'),
  ],
);

/**
 * ⭐ Where ONE store's answer differs from the org's. T-149, Ian 2026-08-28: *"it must be store
 * scoped coz the main branch shareat lipa might be making the bulgogi sauce but the franchisee is
 * purchasing it from shareat lipa."*
 *
 * ⛔ **This is not a per-store item master, and the difference is the whole point.** Bulgogi sauce
 * is ONE `items` row — one identity, one price history, org-wide. What varies by store is what
 * that store DOES with it. v1 stored the item itself per store and produced 842 records for 385
 * real products; the moment this table grows a name or a unit, it has become that.
 *
 * ⚠️ Every column is NULLABLE, meaning *"no opinion — use the org default"*. A store overriding
 * only `isPurchasable` must not be made to restate the other two, because restating them freezes
 * today's default into a copy that stops tracking it.
 */
export const storeItemSellability = pgTable(
  'store_item_sellability',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    isPurchasable: boolean('is_purchasable'),
    sellableRetail: boolean('sellable_retail'),
    sellableWholesale: boolean('sellable_wholesale'),
    note: text('note'),
    setBy: uuid('set_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('store_item_sellability_store_item_key').on(t.storeId, t.itemId),
    index('store_item_sellability_org_item_idx').on(t.orgId, t.itemId),
    // T-398 S1 / DEF-491, migration 0194 - same-org twins of the single-column persons/stores FKs
    // above: RLS checks only this row's own org_id and the FK check runs as the table owner, so a
    // cross-org person/store was accepted. They reference `persons_org_id_id_unique` /
    // `stores_org_id_id_unique` (hand-added in migration 0194, see schema/persons.ts, schema/stores.ts).
    foreignKey({
      columns: [t.orgId, t.setBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'store_item_sellability_set_by_same_org_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.storeId],
      foreignColumns: [stores.orgId, stores.id],
      name: 'store_item_sellability_store_id_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `item_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
      name: 'store_item_sellability_item_id_same_org_fk',
    }).onDelete('restrict'),
  ],
);

export const PRICING_MODES = ['fixed', 'fixed_markup', 'percent_markup'] as const;
export type PricingMode = (typeof PRICING_MODES)[number];

/**
 * ⭐ How an item's branch price is worked out. T-151, ported from v1's `computeBranchPrice`.
 *
 * | Mode | Price |
 * |---|---|
 * | `fixed` | a set peso amount |
 * | `fixed_markup` | basis + peso amount |
 * | `percent_markup` | basis × (1 + markup%) |
 *
 * ⛔ **There is no cost column here, deliberately.** v1 stores a rolling `lastReceivedCost`, and
 * that is exactly what broke: a delivery line entered as qty 1 with the lot TOTAL in the unit-cost
 * field poisoned it, and because the basis rule is `max(prior, new)` the poison was STICKY —
 * every later, cheaper receive kept it, freezing a chopstick branch price at ₱1,458 instead of
 * ₱1.46. Correcting the delivery did not fix it either: the refresh skips recompute when the
 * stored value already equals the new max, so it could not self-heal.
 *
 * ⭐ v2 derives the basis from invoice history on every read. Fix the bad line, and the price is
 * right the next time anyone asks for it.
 */
export const itemPricing = pgTable(
  'item_pricing',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    pricingMode: text('pricing_mode', { enum: PRICING_MODES }).notNull(),
    fixedAmount: numeric('fixed_amount', { precision: 14, scale: 2 }),
    markupPercent: numeric('markup_percent', { precision: 8, scale: 4 }),
    fixedMarkupAmount: numeric('fixed_markup_amount', { precision: 14, scale: 2 }),
    /** ⚠️ Advisory. It warns; it never blocks an order. */
    marginAlertThresholdPct: numeric('margin_alert_threshold_pct', { precision: 8, scale: 4 }),
    setBy: uuid('set_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('item_pricing_item_key').on(t.itemId),
    index('item_pricing_org_idx').on(t.orgId),
    check('item_pricing_fixed_amount_finite_check', sql`${t.fixedAmount} > '-Infinity'::numeric and ${t.fixedAmount} < 'Infinity'::numeric`),
    check('item_pricing_markup_percent_finite_check', sql`${t.markupPercent} > '-Infinity'::numeric and ${t.markupPercent} < 'Infinity'::numeric`),
    check('item_pricing_fixed_markup_amount_finite_check', sql`${t.fixedMarkupAmount} > '-Infinity'::numeric and ${t.fixedMarkupAmount} < 'Infinity'::numeric`),
    check('item_pricing_margin_alert_threshold_pct_finite_check', sql`${t.marginAlertThresholdPct} > '-Infinity'::numeric and ${t.marginAlertThresholdPct} < 'Infinity'::numeric`),
    // T-398 S1 / DEF-491, migration 0194 - same-org twins of the single-column persons/stores FKs
    // above: RLS checks only this row's own org_id and the FK check runs as the table owner, so a
    // cross-org person/store was accepted. They reference `persons_org_id_id_unique` /
    // `stores_org_id_id_unique` (hand-added in migration 0194, see schema/persons.ts, schema/stores.ts).
    foreignKey({
      columns: [t.orgId, t.setBy],
      foreignColumns: [persons.orgId, persons.id],
      name: 'item_pricing_set_by_same_org_fk',
    }).onDelete('restrict'),
    // T-398 S3 / DEF-491, migration 0213 - same-org twin of the single-column `item_id` FK (RLS checks only this row's org_id); references `items_org_id_id_unique`.
    foreignKey({
      columns: [t.orgId, t.itemId],
      foreignColumns: [items.orgId, items.id],
      name: 'item_pricing_item_id_same_org_fk',
    }).onDelete('restrict'),
  ],
);

/**
 * ⭐ T-386 R4. The highest number ever issued per 4-character stem, per org: why a code, once printed on a count sheet or a PO,
 * is never given to another item. A table and not `max()` over current codes: codes change (rename, recode, override), and only a
 * record of what was ISSUED keeps "never reused" true.
 *
 * NOTE: hand-added in migration 0189 - the RLS policy `item_code_counters_org_isolation`, the grants (SELECT, INSERT, UPDATE; no
 * DELETE), the `items_code_never_reused` trigger on `items` that raises the mark, and the ENABLE ALWAYS trigger
 * `item_code_counters_forward_only` (the mark only rises, the key never changes).
 */
export const itemCodeCounters = pgTable(
  'item_code_counters',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    stem: text('stem').notNull(),
    lastSeq: integer('last_seq').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'item_code_counters_pkey', columns: [t.orgId, t.stem] }),
    check('item_code_counters_stem_check', sql`${t.stem} ~ '^[A-Z0-9]{4}$'`),
    check('item_code_counters_last_seq_check', sql`${t.lastSeq} BETWEEN 0 AND 999`),
  ],
);
