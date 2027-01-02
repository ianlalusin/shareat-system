/**
 * T-523 (migration 0238) - POS v2 schema: the per-store switch, stands, terminals, table sessions, session lines, sales receipts
 * (+ lines, payments, senior/PWD discounts), the day close (the Z), and the event inbox.
 * docs/tasks/523-pos-v2-schema.md R1-R12; bible rows 430, 431, 435, 436, 437.
 *
 * Postgres owns these records (ADR-015 Amendment 2): the tablet's Firestore is gone, the outbox lands in `pos_events`, and the
 * floor state is a set of ordinary rows. NOTHING reads or writes these tables until a store's `pos_stores.mode` is turned on
 * (row 435), so the migration is inert on its own.
 *
 * Words (docs/GLOSSARY.md): a `table_session` is a seated party or a take-out order, never an auth session. A
 * `pos_sales_receipt` is the sales receipt, never bare "receipt" and never `pos_bridge_receipts` (the read-only v1 copy).
 *
 * R13 (planner ruling, 6 Nov): an itemised bill with a discount per item line, as v1 has (a discount covers N units of one line):
 * `pos_discount_presets` (keep), `table_session_line_discounts` (purge), `pos_sales_receipt_line_discounts` (purge, append-only). A senior's own
 * head is 1 unit of the package line; a dish ordered only for them is units of that dish's line.
 *
 * What the DATABASE keeps (see the migration header): one open session per stand; forward-only session status; a line never lands
 * in a paid or voided session; a sales receipt is frozen at insert (only `day_close_id` may be set, once); `(terminal_id, receipt_seq)`
 * and `(pairing_id, seq)` are unique; a Z, a receipt line and a senior/PWD discount row are append-only. What it does NOT keep (T-524):
 * that `discount_total` equals the sum of the discount rows, that a payment's tender is of the receipt's store, that change is given
 * from cash only, that a tablet total equals the server's.
 *
 * Same-org twins from birth (T-398 / DEF-491): every person, store, menu, tender, statutory and parent-table reference has
 * the single-column FK and its `(org_id, x)` twin. References to a STORE-SCOPED parent (a stand, a session, a terminal, a kitchen
 * station, a paired tablet, a day close) use the `(store_id, x)` composite instead, which carries the store and, through `(org_id, store_id)`, the org.
 *
 * What Drizzle cannot express is hand-added in migration 0238 (NOTE comments below): the partial unique / partial indexes, the
 * ENABLE ALWAYS history_guard triggers and their functions, RLS + policies, the column-level grants, and three parent uniques on
 * EXISTING tables so the twins and composites have a target:
 *   // NOTE: pos_tablet_pairings_store_id_id_unique UNIQUE (store_id, id) - hand-added in migration 0238 (T-523); the target of every (store_id, pairing_id) composite here.
 *   // NOTE: kitchen_stations_store_id_id_unique UNIQUE (store_id, id) - hand-added in migration 0238 (T-523); the target of table_session_lines' station composite.
 *   // NOTE: statutory_discount_records_org_id_id_unique UNIQUE (org_id, id) - hand-added in migration 0238 (T-523); the twin target of pos_sales_receipt_line_discounts.statutory_record_id.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { kitchenStations } from './kitchen';
import { menuDaypartVersions, menuItems, menuItemVariants } from './menu';
import { organizations } from './organizations';
import { persons } from './persons';
import { posTabletPairings } from './pos-tablet-pairings';
import { tenders } from './pos-v1';
import { statutoryDiscountRecords } from './statutory-discounts';
import { stores } from './stores';

export const POS_STORE_MODES = ['off', 'test', 'live'] as const;
export type PosStoreMode = (typeof POS_STORE_MODES)[number];
export const POS_STAND_STATUSES = ['active', 'retired'] as const;
export const TABLE_SESSION_MODES = ['dine_in', 'take_out'] as const;
export const TABLE_SESSION_PRICE_CHANNELS = ['store', 'online'] as const;
export type TableSessionPriceChannel = (typeof TABLE_SESSION_PRICE_CHANNELS)[number];
export const TABLE_SESSION_STATUSES = ['open', 'paid', 'voided'] as const;
export type TableSessionStatus = (typeof TABLE_SESSION_STATUSES)[number];
export const SESSION_LINE_KINDS = ['package', 'item', 'refill'] as const;
export const KITCHEN_LINE_STATUSES = ['queued', 'served', 'cancelled'] as const;
export type KitchenLineStatus = (typeof KITCHEN_LINE_STATUSES)[number];
export const POS_EVENT_STATUSES = ['applied', 'quarantined'] as const;
export type PosEventStatus = (typeof POS_EVENT_STATUSES)[number];
export const POS_EVENT_RESOLUTIONS = ['replayed', 'discarded'] as const;
export const LINE_DISCOUNT_KINDS = ['senior', 'pwd', 'preset', 'custom'] as const;
export const DISCOUNT_VALUE_TYPES = ['percent', 'fixed'] as const;
export const POS_PRESET_STATUSES = ['active', 'retired'] as const;
export const LINE_DISCOUNT_STATUSES = ['active', 'removed'] as const;
export const SESSION_CHARGE_STATUSES = ['active', 'removed'] as const;
/** T-628 (0276): a reservation's life, and the five kinds of event on the money held for it. */
export const POS_RESERVATION_STATUSES = ['booked', 'seated', 'cancelled', 'no_show', 'closed'] as const;
export const POS_DEPOSIT_KINDS = ['taken', 'voided', 'applied', 'refunded', 'kept'] as const;

/** Same-org twin: `(org_id, col)` -> `parent (org_id, id)`. Defined once so the 40-odd twins below cannot drift in shape. */
const twin = (name: string, orgId: AnyPgColumn, col: AnyPgColumn, parentOrgId: AnyPgColumn, parentId: AnyPgColumn) =>
  foreignKey({ columns: [orgId, col], foreignColumns: [parentOrgId, parentId], name }).onDelete('restrict');

const orgIdCol = () =>
  uuid('org_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'restrict' });
const storeIdCol = () =>
  uuid('store_id')
    .notNull()
    .references(() => stores.id, { onDelete: 'restrict' });
const personCol = (name: string) => uuid(name).references(() => persons.id, { onDelete: 'restrict' });

// ---------------------------------------------------------------------------------------------------------------------
// R1 pos_stores - the per-store switch and the polling counter. keep.
// ---------------------------------------------------------------------------------------------------------------------
export const posStores = pgTable(
  'pos_stores',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Row 435: every store is `off` until its go-live; `test` is for the soak and emulator stores. Changes are audited by the domain (T-524). */
    mode: text('mode', { enum: POS_STORE_MODES }).notNull().default('off'),
    /** NULL unless live (CHECK). */
    liveFrom: date('live_from'),
    /** Bumped by the domain in the same transaction as any change a screen polls for; the poll route answers 304 while it is unchanged. */
    stateVersion: bigint('state_version', { mode: 'number' }).notNull().default(0),
    /** T-669 (migration 0304), STORE-SCOPED refill pacing: seconds a table waits after its last SERVED refill (0 = none), minutes a refill may sit in the kitchen, minutes a first serving may stay pending. The POS warns on them (T-670). */
    refillCooldownSeconds: integer('refill_cooldown_seconds').notNull().default(60),
    refillKitchenMinutes: integer('refill_kitchen_minutes').notNull().default(10),
    refillFirstServingMinutes: integer('refill_first_serving_minutes').notNull().default(20),
    /** True once a manager saved or copied them; the store-menu checklist reads it (defaults alone count as not yet set up). */
    refillTimingsSet: boolean('refill_timings_set').notNull().default(false),
    /** T-676 (migration 0310): how many cashier tablets of the store may be signed in at once (default 1). A new cashier sign-in over the limit signs out the OLDEST. */
    maxCashierSessions: integer('max_cashier_sessions').notNull().default(1),
    /** T-727 (migration 0324): the STORE's switch for the diner app. It works at a store only when the org switch (customer.app_enabled) AND this are on AND `mode` is test or live. */
    dinerAppEnabled: boolean('diner_app_enabled').notNull().default(false),
    /** T-731 (migration 0331): the STORE's Google review link a happy diner is offered after feedback (https only, at most 500 characters); null = none offered. */
    googleReviewUrl: text('google_review_url'),
    changedBy: personCol('changed_by').notNull(),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('pos_stores_store_id_unique').on(t.storeId),
    check('pos_stores_mode_check', sql`${t.mode} in ('off','test','live')`),
    check('pos_stores_live_from_check', sql`(${t.mode} = 'live') = (${t.liveFrom} is not null)`),
    check('pos_stores_state_version_check', sql`${t.stateVersion} >= 0`),
    check('pos_stores_refill_cooldown_check', sql`${t.refillCooldownSeconds} between 0 and 600`),
    check('pos_stores_refill_kitchen_check', sql`${t.refillKitchenMinutes} between 1 and 120`),
    check('pos_stores_refill_first_serving_check', sql`${t.refillFirstServingMinutes} between 1 and 120`),
    check('pos_stores_max_cashier_sessions_check', sql`${t.maxCashierSessions} between 1 and 10`),
    check('pos_stores_google_review_url_check', sql`${t.googleReviewUrl} is null or (${t.googleReviewUrl} ~ '^https://[^[:space:]]+$' and char_length(${t.googleReviewUrl}) <= 500)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_stores_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.changedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_stores_changed_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R2 pos_stands - the store's fixed stand set (row 371). keep.
// ---------------------------------------------------------------------------------------------------------------------
export const posStands = pgTable(
  'pos_stands',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    number: smallint('number').notNull(),
    /** T-655 (migration 0295): the optional table name ("Garden 1"), 1 to 20 characters, unique among a store's ACTIVE tables. Shown instead of the number on the tablet, slips and receipts. */
    name: text('name'),
    status: text('status', { enum: POS_STAND_STATUSES }).notNull().default('active'),
    createdBy: personCol('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    // Retired numbers are never reused, so no partial index.
    unique('pos_stands_store_number_unique').on(t.storeId, t.number),
    unique('pos_stands_store_id_id_unique').on(t.storeId, t.id),
    check('pos_stands_number_check', sql`${t.number} between 1 and 999`),
    check('pos_stands_status_check', sql`${t.status} in ('active','retired')`),
    check('pos_stands_name_check', sql`${t.name} is null or length(btrim(${t.name})) between 1 and 20`),
    // NOTE: the expression index below is hand-added in migration 0295 (lower(btrim(name)) is an expression Drizzle cannot diff reliably).
    // T-655: an ACTIVE table's name is unique within its store, case-insensitively (a retired table's name is free again). Hand-authored in 0295.
    uniqueIndex('pos_stands_store_active_name_key').on(t.storeId, sql`lower(btrim(${t.name}))`).where(sql`${t.name} is not null and ${t.status} = 'active'`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_stands_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_stands_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R3 pos_terminals - the stable receipt-number identity. keep.
// ---------------------------------------------------------------------------------------------------------------------
export const posTerminals = pgTable(
  'pos_terminals',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    terminalNo: smallint('terminal_no').notNull(),
    /** The tablet currently acting as this terminal. Receipts key on the TERMINAL, events on the PAIRING: a replaced tablet keeps the receipt series (DEF-587). */
    /** Composite FK (store_id, pairing_id) -> pos_tablet_pairings, hand-added in migration 0238 (no single-column FK). */
    pairingId: uuid('pairing_id'),
    /** T-546 (0246): customer copies per receipt, 1 to 3. */
    receiptCopies: smallint('receipt_copies').notNull().default(1),
    /** T-671 S3 (0307): print the receipt automatically at payment. Default false, like v1 (Ian, 2 Dec 2026); when off the receipt screen shows a Print receipt button. */
    autoPrintReceipt: boolean('auto_print_receipt').notNull().default(false),
    /** T-805 (migration 0378): print the table's QR slip by itself when a table starts; on by default, as v1 always does. */
    autoPrintTableCode: boolean('auto_print_table_code').notNull().default(true),
    createdBy: personCol('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_terminals_store_terminal_no_unique').on(t.storeId, t.terminalNo),
    unique('pos_terminals_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: pos_terminals_pairing_key, a partial UNIQUE (pairing_id) WHERE pairing_id IS NOT NULL - hand-added in migration 0238.
    uniqueIndex('pos_terminals_pairing_key').on(t.pairingId).where(sql`${t.pairingId} is not null`),
    check('pos_terminals_terminal_no_check', sql`${t.terminalNo} between 1 and 99`),
    check('pos_terminals_receipt_copies_check', sql`${t.receiptCopies} between 1 and 3`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_terminals_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_terminals_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.pairingId], foreignColumns: [posTabletPairings.storeId, posTabletPairings.id], name: 'pos_terminals_pairing_same_store_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R4 table_sessions - a seated party or a take-out order. purge.
// ---------------------------------------------------------------------------------------------------------------------
export const tableSessions = pgTable(
  'table_sessions',
  {
    /** May be supplied by the device (uuidv7 made offline); the default still applies when the server creates the row. */
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** NULL for take-out (CHECK: dine_in iff a stand). Composite FK (store_id, stand_id) -> pos_stands, hand-added in migration 0238 (no single-column FK). */
    standId: uuid('stand_id'),
    mode: text('mode', { enum: TABLE_SESSION_MODES }).notNull(),
    /** Heads the cashier entered; 0 only for take-out. The billed head count is greatest(heads_cashier, coalesce(heads_server, 0)), computed by T-524, never stored. */
    headsCashier: integer('heads_cashier').notNull(),
    headsServer: integer('heads_server'),
    status: text('status', { enum: TABLE_SESSION_STATUSES }).notNull().default('open'),
    openedBy: personCol('opened_by').notNull(),
    openedAtDevice: timestamp('opened_at_device', { withTimezone: true }).notNull(),
    /** Composite FK (store_id, opened_on_pairing_id) -> pos_tablet_pairings, hand-added in migration 0238. */
    openedOnPairingId: uuid('opened_on_pairing_id').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    voidedBy: personCol('voided_by'),
    voidedAtDevice: timestamp('voided_at_device', { withTimezone: true }),
    voidReason: text('void_reason'),
    voidedOffline: boolean('voided_offline').notNull().default(false),
    /** T-775 (migration 0358). The counts are written once, at seating; the other four may be edited while the table is open. */
    seatingNote: text('seating_note'),
    seatingCounts: jsonb('seating_counts').$type<{ label: string; qty: number }[]>(),
    customerName: text('customer_name'),
    customerTin: text('customer_tin'),
    customerAddress: text('customer_address'),
    /** T-778 WO-1 (migration 0360): price channel for this session (`store` default; `online` allowed only when mode = `take_out`). Frozen from insert by table_sessions_forward_only. */
    priceChannel: text('price_channel', { enum: TABLE_SESSION_PRICE_CHANNELS }).notNull().default('store'),
    /** Migration 0370 (POS Service Speed Scorecard): first server guest-count confirmation timestamp & actor; frozen once set. */
    headsConfirmedAt: timestamp('heads_confirmed_at', { withTimezone: true }),
    headsConfirmedBy: personCol('heads_confirmed_by'),
  },
  (t) => [
    // NOTE: the CHECKs table_sessions_seating_note_check, _seating_counts_check and _customer_{name,tin,address}_check are hand-added in migration 0358.
    unique('table_sessions_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: table_sessions_one_open_per_stand_key, a partial UNIQUE (stand_id) WHERE status = 'open' AND stand_id IS NOT NULL - hand-added in migration 0238 (row 371).
    uniqueIndex('table_sessions_one_open_per_stand_key')
      .on(t.standId)
      .where(sql`${t.status} = 'open' and ${t.standId} is not null`),
    // NOTE: table_sessions_store_open_idx, a partial index (store_id, opened_at) WHERE status = 'open' - hand-added in migration 0238.
    index('table_sessions_store_open_idx')
      .on(t.storeId, t.openedAt)
      .where(sql`${t.status} = 'open'`),
    index('table_sessions_dine_in_opened_idx')
      .on(t.orgId, t.storeId, t.openedAtDevice)
      .where(sql`${t.mode} = 'dine_in'`),
    // NOTE: the forward-only trigger table_sessions_forward_only (open -> paid | voided, 23514; opened_* and price_channel frozen always, heads_confirmed_* frozen once set, and heads / void columns frozen once not open, 23001) is hand-added in migration 0238, ENABLE ALWAYS, updated in 0358, 0360 and 0370.
    check('table_sessions_heads_confirmed_pair_check', sql`(${t.headsConfirmedAt} is null) = (${t.headsConfirmedBy} is null)`),
    check('table_sessions_mode_check', sql`${t.mode} in ('dine_in','take_out')`),
    check('table_sessions_price_channel_check', sql`${t.priceChannel} in ('store','online')`),
    check('table_sessions_online_take_out_check', sql`${t.priceChannel} = 'store' or ${t.mode} = 'take_out'`),
    check('table_sessions_stand_mode_check', sql`(${t.mode} = 'dine_in') = (${t.standId} is not null)`),
    check('table_sessions_heads_cashier_check', sql`${t.headsCashier} between 0 and 200`),
    check('table_sessions_dine_in_heads_check', sql`${t.mode} = 'take_out' or ${t.headsCashier} >= 1`),
    check('table_sessions_heads_server_check', sql`${t.headsServer} between 1 and 200`),
    check('table_sessions_status_check', sql`${t.status} in ('open','paid','voided')`),
    check(
      'table_sessions_void_shape_check',
      sql`(${t.status} = 'voided') = (${t.voidedBy} is not null and ${t.voidReason} is not null and length(trim(${t.voidReason})) > 0)`,
    ),
    check('table_sessions_voided_offline_check', sql`${t.voidedOffline} = false or ${t.status} = 'voided'`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'table_sessions_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.standId], foreignColumns: [posStands.storeId, posStands.id], name: 'table_sessions_stand_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.openedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_sessions_opened_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.voidedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_sessions_voided_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.headsConfirmedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_sessions_heads_confirmed_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.openedOnPairingId], foreignColumns: [posTabletPairings.storeId, posTabletPairings.id], name: 'table_sessions_opened_on_pairing_same_store_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R5 table_session_lines - what was ordered, with kitchen state and refills. purge.
// ---------------------------------------------------------------------------------------------------------------------
export const tableSessionLines = pgTable(
  'table_session_lines',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, session_id) -> table_sessions, hand-added in migration 0238 (no single-column FK). */
    sessionId: uuid('session_id').notNull(),
    kind: text('kind', { enum: SESSION_LINE_KINDS }).notNull(),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    menuItemVariantId: uuid('menu_item_variant_id').references(() => menuItemVariants.id, { onDelete: 'restrict' }),
    /** The name as sold, for the ticket and the slip. */
    name: text('name').notNull(),
    /** A `package` line's qty is the billed head count at payment: T-524 replaces the line (cancelled + new), never edits it. */
    qty: integer('qty').notNull(),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    /** The heads a "(up to N)" bundle line covers (N > 1), written from the menu at order time; NULL for every other line. Added in migration 0240 (T-524 audit F1); frozen by the line guard like every non-kitchen column. */
    bundleHeads: smallint('bundle_heads'),
    /** Composite FK (store_id, kitchen_station_id) -> kitchen_stations (store_id, id), hand-added in migration 0238 (no single-column FK). */
    kitchenStationId: uuid('kitchen_station_id'),
    /** T-565 (migration 0253): the daypart window version a dayparted offer was judged by when the line was written; NULL for an all-day offer and for lines older than 0253. Composite FK (store_id, daypart_version_id) -> menu_daypart_versions, hand-added in migration 0253 (no single-column FK). */
    daypartVersionId: uuid('daypart_version_id'),
    kitchenStatus: text('kitchen_status', { enum: KITCHEN_LINE_STATUSES }).notNull().default('queued'),
    servedAtDevice: timestamp('served_at_device', { withTimezone: true }),
    servedBy: personCol('served_by'),
    note: text('note'),
    addedBy: personCol('added_by').notNull(),
    /** NULL when added from a phone browser. */
    /** Composite FK (store_id, added_on_pairing_id) -> pos_tablet_pairings (nullable), hand-added in migration 0238. */
    addedOnPairingId: uuid('added_on_pairing_id'),
    addedAtDevice: timestamp('added_at_device', { withTimezone: true }).notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
    /** The option value ids chosen on this line, sorted and distinct ({} = none); NULL = written before migration 0249 (T-557), options only in `name`. Set at insert, never updated. Declared last because migration 0249 added it last: the T-569 export prints columns in this order and the test compares it to the database's. */
    optionValueIds: uuid('option_value_ids').array(),
    /** T-668 (migration 0302): how many of `qty` the kitchen has served, and how many were cancelled. Both only go up; the line is charged `qty - cancelled_qty`; kitchen_status is derived from them (queued while served + cancelled < qty). Declared last because migration 0302 added them last. */
    servedQty: integer('served_qty').notNull().default(0),
    cancelledQty: integer('cancelled_qty').notNull().default(0),
    /** T-671 S4 (migration 0308): the part of served_qty that a PAYMENT marked served (not the kitchen). Never above served_qty, only goes up. The refill report leaves it out. */
    paidClearedQty: integer('paid_cleared_qty').notNull().default(0),
    /** T-729 (migration 0327): the voucher a free (zero-price) line was redeemed with; NULL for every other line. Set at insert and frozen after. The FK to vouchers(id) and its index are hand-added in migration 0327. Declared last because 0327 added it last. */
    voucherId: uuid('voucher_id'),
    /** Migration 0370 (POS Service Speed Scorecard): timestamp of the first non-payment serve; frozen once set. Declared last because 0370 added it last. */
    firstServedAtDevice: timestamp('first_served_at_device', { withTimezone: true }),
    /** T-800 (migration 0373): how much of `served_qty` a manager took off the bill; only goes up, package lines only. */
    takenOffQty: integer('taken_off_qty').notNull().default(0),
  },
  (t) => [
    check('table_session_lines_unit_price_finite_check', sql`${t.unitPrice} > '-Infinity'::numeric and ${t.unitPrice} < 'Infinity'::numeric`),
    unique('table_session_lines_org_id_id_unique').on(t.orgId, t.id),
    unique('table_session_lines_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: table_session_lines_session_idx (store_id, session_id) - hand-added in migration 0238.
    index('table_session_lines_session_idx').on(t.storeId, t.sessionId),
    // NOTE: the trigger table_session_lines_guard (no INSERT into a paid / voided session, 23001; kitchen_status forward-only, 23514; 'cancelled' refused once the session is closed, 23001; other columns frozen) is hand-added in migration 0238, ENABLE ALWAYS.
    check('table_session_lines_kind_check', sql`${t.kind} in ('package','item','refill')`),
    check('table_session_lines_qty_check', sql`${t.qty} > 0`),
    check('table_session_lines_unit_price_check', sql`${t.unitPrice} >= 0`),
    check('table_session_lines_unit_price_finite_check', sql`${t.unitPrice} > '-Infinity'::numeric and ${t.unitPrice} < 'Infinity'::numeric`),
    check('table_session_lines_refill_free_check', sql`${t.kind} <> 'refill' or ${t.unitPrice} = 0`),
    check('table_session_lines_kitchen_status_check', sql`${t.kitchenStatus} in ('queued','served','cancelled')`),
    check('table_session_lines_served_shape_check', sql`(${t.servedQty} > 0) = (${t.servedAtDevice} is not null)`),
    // NOTE: table_session_lines_qty_split_check and table_session_lines_status_from_qty_check are added in migration 0302 (T-668); the guard trigger is replaced there (served_qty / cancelled_qty only increase).
    check('table_session_lines_qty_split_check', sql`${t.servedQty} >= 0 and ${t.cancelledQty} >= 0 and ${t.servedQty} + ${t.cancelledQty} <= ${t.qty}`),
    check('table_session_lines_status_from_qty_check', sql`(${t.kitchenStatus} = 'cancelled') = (${t.cancelledQty} = ${t.qty}) and (${t.kitchenStatus} = 'served') = (${t.servedQty} > 0 and ${t.servedQty} + ${t.cancelledQty} = ${t.qty})`),
    // NOTE: paid_cleared_qty (and its guard rules) is hand-added in migration 0308 (T-671 S4).
    check('table_session_lines_paid_cleared_check', sql`${t.paidClearedQty} >= 0 and ${t.paidClearedQty} <= ${t.servedQty}`),
    // NOTE: the guard rules of taken_off_qty (only up, never on a paid or voided session) are hand-added in migration 0373.
    check('table_session_lines_taken_off_check', sql`${t.takenOffQty} >= 0 and ${t.takenOffQty} <= ${t.servedQty} and (${t.takenOffQty} = 0 or ${t.kind} = 'package')`),
    check('table_session_lines_note_check', sql`length(${t.note}) <= 200`),
    // NOTE: table_session_lines_bundle_heads_check is added in migration 0240 (T-524 F1).
    check('table_session_lines_bundle_heads_check', sql`${t.bundleHeads} between 1 and 200`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'table_session_lines_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'table_session_lines_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.kitchenStationId], foreignColumns: [kitchenStations.storeId, kitchenStations.id], name: 'table_session_lines_kitchen_station_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.daypartVersionId], foreignColumns: [menuDaypartVersions.storeId, menuDaypartVersions.id], name: 'table_session_lines_daypart_version_same_store_fk' }).onDelete('restrict'),
    twin('table_session_lines_menu_item_id_same_org_fk', t.orgId, t.menuItemId, menuItems.orgId, menuItems.id),
    twin('table_session_lines_menu_item_variant_id_same_org_fk', t.orgId, t.menuItemVariantId, menuItemVariants.orgId, menuItemVariants.id),
    foreignKey({ columns: [t.orgId, t.servedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_lines_served_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.addedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_lines_added_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.addedOnPairingId], foreignColumns: [posTabletPairings.storeId, posTabletPairings.id], name: 'table_session_lines_added_on_pairing_same_store_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R13 pos_discount_presets - a store's named discounts (master data). keep.
// ---------------------------------------------------------------------------------------------------------------------
export const posDiscountPresets = pgTable(
  'pos_discount_presets',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    name: text('name').notNull(),
    valueType: text('value_type', { enum: DISCOUNT_VALUE_TYPES }).notNull(),
    /** A percent (1-100) or a fixed peso amount per unit. */
    value: numeric('value', { precision: 14, scale: 2 }).notNull(),
    status: text('status', { enum: POS_PRESET_STATUSES }).notNull().default('active'),
    createdBy: personCol('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_discount_presets_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_discount_presets_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: pos_discount_presets_store_active_name_key, UNIQUE (store_id, lower(name)) WHERE status = 'active' - hand-added in migration 0238.
    uniqueIndex('pos_discount_presets_store_active_name_key')
      .on(t.storeId, sql`lower(${t.name})`)
      .where(sql`${t.status} = 'active'`),
    check('pos_discount_presets_name_check', sql`length(trim(${t.name})) between 1 and 40`),
    check('pos_discount_presets_value_type_check', sql`${t.valueType} in ('percent','fixed')`),
    check('pos_discount_presets_value_check', sql`${t.value} > 0`),
    check('pos_discount_presets_percent_max_check', sql`${t.valueType} <> 'percent' or ${t.value} <= 100`),
    check('pos_discount_presets_status_check', sql`${t.status} in ('active','retired')`),
    check('pos_discount_presets_value_finite_check', sql`${t.value} > '-Infinity'::numeric and ${t.value} < 'Infinity'::numeric`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_discount_presets_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_discount_presets_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R13 table_session_line_discounts - a discount on one session line, covering `qty` units of it. purge.
// ---------------------------------------------------------------------------------------------------------------------
export const tableSessionLineDiscounts = pgTable(
  'table_session_line_discounts',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, session_line_id) -> table_session_lines, hand-added in migration 0238 (no single-column FK). */
    sessionLineId: uuid('session_line_id').notNull(),
    kind: text('kind', { enum: LINE_DISCOUNT_KINDS }).notNull(),
    /** Composite FK (store_id, preset_id) -> pos_discount_presets, hand-added in migration 0238. Non-null iff kind = 'preset'. */
    presetId: uuid('preset_id'),
    valueType: text('value_type', { enum: DISCOUNT_VALUE_TYPES }).notNull(),
    value: numeric('value', { precision: 14, scale: 2 }).notNull(),
    /** How many units of the line the discount covers. That it does not exceed the line's qty is a T-524 rule. */
    qty: integer('qty').notNull(),
    /** Senior/PWD only (CHECK): which diner's card this is (row 437: their own package head = 1 unit of the package line). */
    dinerNo: smallint('diner_no'),
    appliedBy: personCol('applied_by').notNull(),
    appliedAtDevice: timestamp('applied_at_device', { withTimezone: true }).notNull(),
    approvedBy: personCol('approved_by'),
    status: text('status', { enum: LINE_DISCOUNT_STATUSES }).notNull().default('active'),
    removedBy: personCol('removed_by'),
    removedAtDevice: timestamp('removed_at_device', { withTimezone: true }),
  },
  (t) => [
    // NOTE: table_session_line_discounts_line_idx (store_id, session_line_id) - hand-added in migration 0238.
    index('table_session_line_discounts_line_idx').on(t.storeId, t.sessionLineId),
    // NOTE: the trigger table_session_line_discounts_guard (INSERT on a paid / voided session's line refused, 23001; active -> removed only, 23514, and refused once the session is closed, 23001; other columns frozen, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('table_session_line_discounts_kind_check', sql`${t.kind} in ('senior','pwd','preset','custom')`),
    check('table_session_line_discounts_preset_kind_check', sql`(${t.kind} = 'preset') = (${t.presetId} is not null)`),
    check('table_session_line_discounts_value_type_check', sql`${t.valueType} in ('percent','fixed')`),
    check('table_session_line_discounts_value_check', sql`${t.value} > 0`),
    check('table_session_line_discounts_percent_max_check', sql`${t.valueType} <> 'percent' or ${t.value} <= 100`),
    check('table_session_line_discounts_qty_check', sql`${t.qty} > 0`),
    check('table_session_line_discounts_diner_no_check', sql`${t.dinerNo} between 1 and 200`),
    check('table_session_line_discounts_statutory_diner_check', sql`(${t.kind} in ('senior','pwd')) = (${t.dinerNo} is not null)`),
    check('table_session_line_discounts_status_check', sql`${t.status} in ('active','removed')`),
    check('table_session_line_discounts_removed_shape_check', sql`(${t.status} = 'removed') = (${t.removedBy} is not null)`),
    check('table_session_line_discounts_value_finite_check', sql`${t.value} > '-Infinity'::numeric and ${t.value} < 'Infinity'::numeric`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'table_session_line_discounts_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionLineId], foreignColumns: [tableSessionLines.storeId, tableSessionLines.id], name: 'table_session_line_discounts_session_line_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.presetId], foreignColumns: [posDiscountPresets.storeId, posDiscountPresets.id], name: 'table_session_line_discounts_preset_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.appliedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_line_discounts_applied_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.approvedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_line_discounts_approved_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.removedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_line_discounts_removed_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-634 (migration 0287) charge_options - the ORG's one master list of charges (leftover, an extra griller...). keep.
// ---------------------------------------------------------------------------------------------------------------------
export const CHARGE_OPTION_STATUSES = ['active', 'retired'] as const;
/** T-776 (0359): pesos, or a percent of the goods after discounts. A percent row holds amount 0. */
export const CHARGE_VALUE_TYPES = ['amount', 'percent'] as const;
export type ChargeValueType = (typeof CHARGE_VALUE_TYPES)[number];
export type ChargeOptionStatus = (typeof CHARGE_OPTION_STATUSES)[number];

/**
 * T-634 (0287): one brand-wide name, amount and per-unit per charge. A store switches a charge on by holding an ACTIVE `pos_charge_presets` row for it; the
 * option owns the name, amount and per_unit (the preset's own columns are a mirror the `pos_charge_presets_mirror_option` trigger keeps equal).
 * `docs/tasks/634-central-charges.md`.
 */
export const chargeOptions = pgTable(
  'charge_options',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    /** Pesos, for one unit (or once per bill when per_unit is false). */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    perUnit: boolean('per_unit').notNull().default(false),
    valueType: text('value_type', { enum: CHARGE_VALUE_TYPES }).notNull().default('amount'),
    percent: numeric('percent', { precision: 5, scale: 2 }),
    sortOrder: integer('sort_order').notNull().default(0),
    status: text('status', { enum: CHARGE_OPTION_STATUSES }).notNull().default('active'),
    /** T-727 (migration 0324): this is THE griller charge: staff confirm a griller is free and set up before it is added, and the diner app's Add griller uses its price. One ACTIVE one per org. */
    isGriller: boolean('is_griller').notNull().default(false),
    /** DEF-1085 (migration 0368): true = RA 11360 service charge held for staff (2160 float), not other income (4500). Default false (row 612). */
    isServiceCharge: boolean('is_service_charge').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    // NOTE: charge_options_one_griller_key UNIQUE (org_id) WHERE is_griller AND status = 'active' is hand-added in migration 0324.
    // The target of pos_charge_presets' same-org composite FK.
    unique('charge_options_org_id_id_unique').on(t.orgId, t.id),
    check('charge_options_status_check', sql`${t.status} in ('active','retired')`),
    check('charge_options_name_check', sql`char_length(btrim(${t.name})) between 1 and 40`),
    check('charge_options_value_type_check', sql`${t.valueType} in ('amount','percent')`),
    check('charge_options_amount_check', sql`(${t.valueType} = 'amount' and ${t.percent} is null and ${t.amount} > 0 and ${t.amount} <= 100000) or (${t.valueType} = 'percent' and ${t.percent} is not null and ${t.percent} > 0 and ${t.percent} <= 100 and ${t.amount} = 0 and not ${t.perUnit})`),
    check('charge_options_percent_finite_check', sql`${t.percent} > '-Infinity'::numeric and ${t.percent} < 'Infinity'::numeric`),
    check('charge_options_griller_amount_check', sql`not (${t.isGriller} and ${t.valueType} = 'percent')`),
    check('charge_options_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    // NOTE: charge_options_org_name_unique UNIQUE (org_id, the a-z0-9 key of name) (expression index, as payment_options) is hand-added in migration 0287.
    // NOTE: the charge_options_guard (org and name frozen; retire refused while any store has it on) and charge_options_mirror_presets triggers are hand-added in 0287.
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-627 (migration 0275) pos_charge_presets - a store's named charges (leftover, an extra griller...). keep.
// T-634 (0287): the store's SWITCH for a charge option (status active = on); name, amount and per_unit mirror the option.
// ---------------------------------------------------------------------------------------------------------------------
export const posChargePresets = pgTable(
  'pos_charge_presets',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** T-634 (0287): the master charge this row switches on at the store. NOT NULL, same org by the composite FK, one ACTIVE row per (store, option). */
    chargeOptionId: uuid('charge_option_id').notNull(),
    /** A MIRROR of the option's name (the `pos_charge_presets_mirror_option` trigger, 0287): the option is the one source, readers keep reading this. */
    name: text('name').notNull(),
    /** Pesos, for one unit (or once per bill when per_unit is false). A mirror of the option's amount. */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** True: the cashier enters a quantity (leftover per 100 g, per tray). False: once per bill. A mirror of the option's. */
    perUnit: boolean('per_unit').notNull().default(false),
    /** T-776: mirrors of the option's, as amount is. */
    valueType: text('value_type', { enum: CHARGE_VALUE_TYPES }).notNull().default('amount'),
    percent: numeric('percent', { precision: 5, scale: 2 }),
    /** DEF-1085 (0368): mirror of charge_options.is_service_charge. */
    isServiceCharge: boolean('is_service_charge').notNull().default(false),
    /** T-634: active = switched on at this store. */
    status: text('status', { enum: POS_PRESET_STATUSES }).notNull().default('active'),
    createdBy: personCol('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_charge_presets_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_charge_presets_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: pos_charge_presets_store_active_name_key, UNIQUE (store_id, lower(name)) WHERE status = 'active' - hand-added in migration 0275.
    uniqueIndex('pos_charge_presets_store_active_name_key')
      .on(t.storeId, sql`lower(${t.name})`)
      .where(sql`${t.status} = 'active'`),
    check('pos_charge_presets_name_check', sql`length(trim(${t.name})) between 1 and 40`),
    check('pos_charge_presets_value_type_check', sql`${t.valueType} in ('amount','percent')`),
    check('pos_charge_presets_amount_check', sql`(${t.valueType} = 'amount' and ${t.percent} is null and ${t.amount} > 0 and ${t.amount} <= 100000) or (${t.valueType} = 'percent' and ${t.percent} is not null and ${t.percent} > 0 and ${t.percent} <= 100 and ${t.amount} = 0 and not ${t.perUnit})`),
    check('pos_charge_presets_percent_finite_check', sql`${t.percent} > '-Infinity'::numeric and ${t.percent} < 'Infinity'::numeric`),
    check('pos_charge_presets_status_check', sql`${t.status} in ('active','retired')`),
    check('pos_charge_presets_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_charge_presets_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_charge_presets_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.chargeOptionId], foreignColumns: [chargeOptions.orgId, chargeOptions.id], name: 'pos_charge_presets_charge_option_same_org_fk' }).onDelete('restrict'),
    // T-634 (0287): one ACTIVE row per (store, option); older retired rows of the same option are history past bills point at (not a full UNIQUE on purpose).
    uniqueIndex('pos_charge_presets_store_option_active_key')
      .on(t.storeId, t.chargeOptionId)
      .where(sql`${t.status} = 'active'`),
    index('pos_charge_presets_option_idx').on(t.chargeOptionId),
    // NOTE: the pos_charge_presets_mirror_option trigger (name, amount, per_unit come from the option; the option cannot change; a retired option cannot be switched on) is hand-added in 0287.
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-627 table_session_charges - a charge on an open table session (added / removed by the till). purge.
// ---------------------------------------------------------------------------------------------------------------------
export const tableSessionCharges = pgTable(
  'table_session_charges',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, session_id) -> table_sessions, hand-added in migration 0275 (no single-column FK). */
    sessionId: uuid('session_id').notNull(),
    /** Composite FK (store_id, preset_id) -> pos_charge_presets, hand-added in migration 0275. NULL = a custom charge typed at the till. */
    presetId: uuid('preset_id'),
    /** The name as it was when added (a preset may be retired or renamed later). */
    name: text('name').notNull(),
    unitAmount: numeric('unit_amount', { precision: 14, scale: 2 }).notNull(),
    qty: integer('qty').notNull(),
    /** T-776: copied from the preset when added. A percent row has unit_amount 0; its pesos are worked out when the bill is priced. */
    valueType: text('value_type', { enum: CHARGE_VALUE_TYPES }).notNull().default('amount'),
    percent: numeric('percent', { precision: 5, scale: 2 }),
    /** DEF-1085 (0368): snapshotted from the preset when added (custom charges = false), so a later setting change never alters an old bill. */
    isServiceCharge: boolean('is_service_charge').notNull().default(false),
    addedBy: personCol('added_by').notNull(),
    addedAtDevice: timestamp('added_at_device', { withTimezone: true }).notNull(),
    status: text('status', { enum: SESSION_CHARGE_STATUSES }).notNull().default('active'),
    removedBy: personCol('removed_by'),
    removedAtDevice: timestamp('removed_at_device', { withTimezone: true }),
  },
  (t) => [
    unique('table_session_charges_org_id_id_unique').on(t.orgId, t.id),
    // NOTE: table_session_charges_session_idx (store_id, session_id) - hand-added in migration 0275.
    index('table_session_charges_session_idx').on(t.storeId, t.sessionId),
    // NOTE: the trigger table_session_charges_guard (INSERT on a paid / voided session refused, 23001; active -> removed only, 23514, and refused once the session is closed, 23001; other columns frozen, 23001) is hand-added in migration 0275, ENABLE ALWAYS.
    check('table_session_charges_name_check', sql`length(trim(${t.name})) between 1 and 40`),
    check('table_session_charges_value_type_check', sql`${t.valueType} in ('amount','percent')`),
    check('table_session_charges_unit_amount_check', sql`(${t.valueType} = 'amount' and ${t.percent} is null and ${t.unitAmount} > 0 and ${t.unitAmount} <= 100000) or (${t.valueType} = 'percent' and ${t.percent} is not null and ${t.percent} > 0 and ${t.percent} <= 100 and ${t.unitAmount} = 0 and ${t.qty} = 1)`),
    check('table_session_charges_percent_finite_check', sql`${t.percent} > '-Infinity'::numeric and ${t.percent} < 'Infinity'::numeric`),
    check('table_session_charges_qty_check', sql`${t.qty} between 1 and 1000`),
    check('table_session_charges_status_check', sql`${t.status} in ('active','removed')`),
    check('table_session_charges_removed_shape_check', sql`(${t.status} = 'removed') = (${t.removedBy} is not null)`),
    check('table_session_charges_unit_amount_finite_check', sql`${t.unitAmount} > '-Infinity'::numeric and ${t.unitAmount} < 'Infinity'::numeric`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'table_session_charges_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'table_session_charges_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.presetId], foreignColumns: [posChargePresets.storeId, posChargePresets.id], name: 'table_session_charges_preset_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.addedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_charges_added_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.removedBy], foreignColumns: [persons.orgId, persons.id], name: 'table_session_charges_removed_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R9 pos_day_closes + pos_day_close_tenders - the Z (row 390). Append-only. purge. (Declared before the sales receipt, which points at it.)
// ---------------------------------------------------------------------------------------------------------------------
export const posDayCloses = pgTable(
  'pos_day_closes',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, terminal_id) -> pos_terminals, hand-added in migration 0238. */
    terminalId: uuid('terminal_id').notNull(),
    zNo: integer('z_no').notNull(),
    /** The date the window opened, Manila (rows 348, 390). Never from a device clock. */
    businessDate: date('business_date').notNull(),
    windowStart: timestamp('window_start', { withTimezone: true }).notNull(),
    windowEnd: timestamp('window_end', { withTimezone: true }).notNull(),
    receiptCount: integer('receipt_count').notNull(),
    grossTotal: numeric('gross_total', { precision: 14, scale: 2 }).notNull(),
    closedBy: personCol('closed_by').notNull(),
    /** A manager (row 390). */
    approvedBy: personCol('approved_by').notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }).notNull().defaultNow(),
    /** T-734 (migration 0337): the loyalty rewards this Z's receipts took off (the sum of their loyalty_discount); the sales day's loyalty_discount. 0 on every earlier Z. Declared LAST: ALTER TABLE ADD COLUMN appends, and the POS export's header follows declaration order. */
    loyaltyDiscount: numeric('loyalty_discount', { precision: 14, scale: 2 }).notNull().default('0'),
    /** T-801 (migration 0375): the money vouchers this Z's receipts took off. */
    voucherDiscount: numeric('voucher_discount', { precision: 14, scale: 2 }).notNull().default('0'),
  },
  (t) => [
    check('pos_day_closes_voucher_discount_check', sql`${t.voucherDiscount} >= 0`),
    check('pos_day_closes_voucher_discount_finite_check', sql`${t.voucherDiscount} > '-Infinity'::numeric and ${t.voucherDiscount} < 'Infinity'::numeric`),
    check('pos_day_closes_loyalty_discount_check', sql`${t.loyaltyDiscount} >= 0`),
    check('pos_day_closes_loyalty_discount_finite_check', sql`${t.loyaltyDiscount} > '-Infinity'::numeric and ${t.loyaltyDiscount} < 'Infinity'::numeric`),
    check('pos_day_closes_gross_total_finite_check', sql`${t.grossTotal} > '-Infinity'::numeric and ${t.grossTotal} < 'Infinity'::numeric`),
    unique('pos_day_closes_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_day_closes_store_id_id_unique').on(t.storeId, t.id),
    unique('pos_day_closes_terminal_z_no_unique').on(t.terminalId, t.zNo),
    unique('pos_day_closes_store_date_terminal_unique').on(t.storeId, t.businessDate, t.terminalId),
    // NOTE: the trigger pos_day_closes_append_only (UPDATE / DELETE refused, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_day_closes_z_no_check', sql`${t.zNo} > 0`),
    check('pos_day_closes_window_check', sql`${t.windowEnd} > ${t.windowStart}`),
    check('pos_day_closes_receipt_count_check', sql`${t.receiptCount} >= 0`),
    check('pos_day_closes_gross_total_check', sql`${t.grossTotal} >= 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_day_closes_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.terminalId], foreignColumns: [posTerminals.storeId, posTerminals.id], name: 'pos_day_closes_terminal_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.closedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_day_closes_closed_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.approvedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_day_closes_approved_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const posDayCloseTenders = pgTable(
  'pos_day_close_tenders',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    dayCloseId: uuid('day_close_id')
      .notNull()
      .references(() => posDayCloses.id, { onDelete: 'restrict' }),
    tenderId: uuid('tender_id')
      .notNull()
      .references(() => tenders.id, { onDelete: 'restrict' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  },
  (t) => [
    check('pos_day_close_tenders_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    unique('pos_day_close_tenders_day_close_tender_unique').on(t.dayCloseId, t.tenderId),
    // NOTE: the trigger pos_day_close_tenders_append_only (UPDATE / DELETE refused, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    twin('pos_day_close_tenders_day_close_id_same_org_fk', t.orgId, t.dayCloseId, posDayCloses.orgId, posDayCloses.id),
    twin('pos_day_close_tenders_tender_id_same_org_fk', t.orgId, t.tenderId, tenders.orgId, tenders.id),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R6 pos_sales_receipts - the sales receipt. Immutable after insert except day_close_id (NULL -> value once). purge.
// ---------------------------------------------------------------------------------------------------------------------
export const posSalesReceipts = pgTable(
  'pos_sales_receipts',
  {
    /** May be supplied by the device (uuidv7 made offline). */
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, terminal_id) -> pos_terminals, hand-added in migration 0238. */
    terminalId: uuid('terminal_id').notNull(),
    /** Continuous per terminal, never reset (DEF-001/002/587). The printed number is <store code>-<terminal_no 2 digits>-<receipt_seq 6 digits>, formatted by the app, never stored. */
    terminalSeq: integer('receipt_seq').notNull(),
    /** Composite FK (store_id, table_session_id) -> table_sessions, hand-added in migration 0238. One sales receipt per session. */
    tableSessionId: uuid('table_session_id').notNull(),
    cashierId: personCol('cashier_id').notNull(),
    issuedAtDevice: timestamp('issued_at_device', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    subtotal: numeric('subtotal', { precision: 14, scale: 2 }).notNull(),
    /** In release 1 only senior/PWD (R12). That it equals the sum of the discount rows is a T-524 rule and test: a CHECK cannot sum child rows. */
    discountTotal: numeric('discount_total', { precision: 14, scale: 2 }).notNull().default('0'),
    total: numeric('total', { precision: 14, scale: 2 }).notNull(),
    /** As the tablet computed it: the GOODS total, beside `total` (store charges are outside both; T-627). A mismatch with `total` is not a constraint: T-524 records the server's figure and raises a finding (row 276). */
    deviceTotal: numeric('device_total', { precision: 14, scale: 2 }).notNull(),
    offline: boolean('offline').notNull(),
    /** Composite FK (store_id, day_close_id) -> pos_day_closes, hand-added in migration 0238 (no single-column FK). */
    dayCloseId: uuid('day_close_id'),
    /** T-627 (migration 0275): the store charges on the bill (leftover, extra griller...). Added AFTER discounts and VAT, outside the VAT base; the amount due is total + charge_total, and `total` keeps total = subtotal - discount_total. */
    chargeTotal: numeric('charge_total', { precision: 14, scale: 2 }).notNull().default('0'),
    /** T-628 (migration 0276): the part of the amount due paid from a held reservation deposit (the applied deposit event names this receipt). */
    depositApplied: numeric('deposit_applied', { precision: 14, scale: 2 }).notNull().default('0'),
    /** T-734 (migration 0337): the loyalty rewards taken off the bill AFTER the line discounts (bill-level; posts to 4910 through the sales day). total = subtotal - discount_total - loyalty_discount. */
    loyaltyDiscount: numeric('loyalty_discount', { precision: 14, scale: 2 }).notNull().default('0'),
    /** T-775 (migration 0358): copied from the table at payment, so a reprint never changes. Frozen from insert by the existing receipt trigger. */
    customerName: text('customer_name'),
    customerTin: text('customer_tin'),
    customerAddress: text('customer_address'),
    /** T-801 (migration 0375): the money voucher taken off after the line discounts, before the loyalty rewards (posts to 4920 through the sales day). total = subtotal - discount_total - voucher_discount - loyalty_discount. */
    voucherDiscount: numeric('voucher_discount', { precision: 14, scale: 2 }).notNull().default('0'),
  },
  (t) => [
    check('pos_sales_receipts_voucher_discount_check', sql`${t.voucherDiscount} >= 0`),
    check('pos_sales_receipts_voucher_discount_finite_check', sql`${t.voucherDiscount} > '-Infinity'::numeric and ${t.voucherDiscount} < 'Infinity'::numeric`),
    // NOTE: pos_sales_receipts_customer_{name,tin,address}_check are hand-added in migration 0358.
    check('pos_sales_receipts_subtotal_finite_check', sql`${t.subtotal} > '-Infinity'::numeric and ${t.subtotal} < 'Infinity'::numeric`),
    check('pos_sales_receipts_discount_total_finite_check', sql`${t.discountTotal} > '-Infinity'::numeric and ${t.discountTotal} < 'Infinity'::numeric`),
    check('pos_sales_receipts_total_finite_check', sql`${t.total} > '-Infinity'::numeric and ${t.total} < 'Infinity'::numeric`),
    check('pos_sales_receipts_device_total_finite_check', sql`${t.deviceTotal} > '-Infinity'::numeric and ${t.deviceTotal} < 'Infinity'::numeric`),
    unique('pos_sales_receipts_org_id_id_unique').on(t.orgId, t.id),
    // NOTE: pos_sales_receipts_store_id_id_unique UNIQUE (store_id, id) - hand-added in migration 0265 (T-534); the target of the (store_id, receipt_id) composites on the correction and refund tables, so they cannot name another store's receipt.
    unique('pos_sales_receipts_store_id_id_unique').on(t.storeId, t.id),
    unique('pos_sales_receipts_terminal_seq_unique').on(t.terminalId, t.terminalSeq),
    // NOTE: hand-added in migration 0272 (T-602): the receipt list indexes. Column order follows the ORDER BY of the query each one serves (see the migration header).
    index('pos_sales_receipts_store_issued_idx').on(t.storeId, t.issuedAtDevice.desc(), t.id.desc()),
    // NOTE: hand-added in migration 0343 (T-737 S3): the back-office receipts list over several stores (org + date range, newest first).
    index('pos_sales_receipts_org_issued_idx').on(t.orgId, t.issuedAtDevice.desc(), t.id.desc()),
    // NOTE: hand-added in migration 0272 (T-602): one close is one store, so no store_id; partial on closed receipts.
    index('pos_sales_receipts_day_close_idx')
      .on(t.dayCloseId, t.issuedAtDevice, t.id)
      .where(sql`${t.dayCloseId} is not null`),
    // NOTE: hand-added in migration 0272 (T-602): partial on the unclosed day only, so it stays tiny forever.
    index('pos_sales_receipts_open_idx')
      .on(t.terminalId, t.issuedAtDevice, t.id)
      .where(sql`${t.dayCloseId} is null`),
    unique('pos_sales_receipts_table_session_unique').on(t.tableSessionId),
    // NOTE: the trigger pos_sales_receipts_session_guard (INSERT for a voided session refused, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    // NOTE: the trigger pos_sales_receipts_frozen (every column frozen, day_close_id set once; DELETE refused; 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_sales_receipts_receipt_seq_check', sql`${t.terminalSeq} > 0`),
    check('pos_sales_receipts_discount_total_check', sql`${t.discountTotal} >= 0`),
    check('pos_sales_receipts_total_check', sql`${t.total} >= 0`),
    check('pos_sales_receipts_total_identity_check', sql`${t.total} = ${t.subtotal} - ${t.discountTotal} - ${t.voucherDiscount} - ${t.loyaltyDiscount}`),
    check('pos_sales_receipts_loyalty_discount_check', sql`${t.loyaltyDiscount} >= 0`),
    check('pos_sales_receipts_loyalty_discount_finite_check', sql`${t.loyaltyDiscount} > '-Infinity'::numeric and ${t.loyaltyDiscount} < 'Infinity'::numeric`),
    // NOTE: pos_sales_receipts_charge_total_check / _finite_check - hand-added in migration 0275 (T-627).
    check('pos_sales_receipts_charge_total_check', sql`${t.chargeTotal} >= 0`),
    check('pos_sales_receipts_charge_total_finite_check', sql`${t.chargeTotal} > '-Infinity'::numeric and ${t.chargeTotal} < 'Infinity'::numeric`),
    // NOTE: pos_sales_receipts_deposit_applied_check / _finite_check - hand-added in migration 0276 (T-628).
    check('pos_sales_receipts_deposit_applied_check', sql`${t.depositApplied} >= 0`),
    check('pos_sales_receipts_deposit_applied_finite_check', sql`${t.depositApplied} > '-Infinity'::numeric and ${t.depositApplied} < 'Infinity'::numeric`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_sales_receipts_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.terminalId], foreignColumns: [posTerminals.storeId, posTerminals.id], name: 'pos_sales_receipts_terminal_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.tableSessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'pos_sales_receipts_table_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.cashierId], foreignColumns: [persons.orgId, persons.id], name: 'pos_sales_receipts_cashier_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.dayCloseId], foreignColumns: [posDayCloses.storeId, posDayCloses.id], name: 'pos_sales_receipts_day_close_same_store_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R7 pos_sales_receipt_lines - the frozen copy of what was billed. Append-only. purge.
// ---------------------------------------------------------------------------------------------------------------------
export const posSalesReceiptLines = pgTable(
  'pos_sales_receipt_lines',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => posSalesReceipts.id, { onDelete: 'restrict' }),
    lineNo: smallint('line_no').notNull(),
    sessionLineId: uuid('session_line_id').references(() => tableSessionLines.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: SESSION_LINE_KINDS }).notNull(),
    name: text('name').notNull(),
    qty: integer('qty').notNull(),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    /** qty * unit_price (CHECK). Refills appear at 0. */
    gross: numeric('gross', { precision: 14, scale: 2 }).notNull(),
    /** The sum of this line's discounts (T-524 keeps that equal to pos_sales_receipt_line_discounts; a CHECK cannot sum child rows). */
    discountTotal: numeric('discount_total', { precision: 14, scale: 2 }).notNull().default('0'),
    /** gross - discount_total (CHECK). */
    net: numeric('net', { precision: 14, scale: 2 }).notNull(),
    /** Copied from the session line (T-557): sorted, distinct option value ids; NULL = a line written before migration 0249. Declared last because 0249 added it last (see table_session_lines). */
    optionValueIds: uuid('option_value_ids').array(),
  },
  (t) => [
    check('pos_sales_receipt_lines_unit_price_finite_check', sql`${t.unitPrice} > '-Infinity'::numeric and ${t.unitPrice} < 'Infinity'::numeric`),
    check('pos_sales_receipt_lines_gross_finite_check', sql`${t.gross} > '-Infinity'::numeric and ${t.gross} < 'Infinity'::numeric`),
    check('pos_sales_receipt_lines_discount_total_finite_check', sql`${t.discountTotal} > '-Infinity'::numeric and ${t.discountTotal} < 'Infinity'::numeric`),
    check('pos_sales_receipt_lines_net_finite_check', sql`${t.net} > '-Infinity'::numeric and ${t.net} < 'Infinity'::numeric`),
    unique('pos_sales_receipt_lines_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_sales_receipt_lines_receipt_line_no_unique').on(t.receiptId, t.lineNo),
    // NOTE: pos_sales_receipt_lines_receipt_id_id_unique UNIQUE (receipt_id, id) - hand-added in migration 0265 (T-534); the target of pos_refund_lines' (receipt_id, receipt_line_id) composite.
    unique('pos_sales_receipt_lines_receipt_id_id_unique').on(t.receiptId, t.id),
    // NOTE: the trigger pos_sales_receipt_lines_append_only (UPDATE / DELETE refused, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_sales_receipt_lines_kind_check', sql`${t.kind} in ('package','item','refill')`),
    check('pos_sales_receipt_lines_qty_check', sql`${t.qty} > 0`),
    check('pos_sales_receipt_lines_unit_price_check', sql`${t.unitPrice} >= 0`),
    check('pos_sales_receipt_lines_gross_check', sql`${t.gross} = ${t.qty} * ${t.unitPrice}`),
    check('pos_sales_receipt_lines_discount_total_check', sql`${t.discountTotal} >= 0`),
    check('pos_sales_receipt_lines_discount_within_gross_check', sql`${t.discountTotal} <= ${t.gross}`),
    check('pos_sales_receipt_lines_net_check', sql`${t.net} = ${t.gross} - ${t.discountTotal}`),
    twin('pos_sales_receipt_lines_receipt_id_same_org_fk', t.orgId, t.receiptId, posSalesReceipts.orgId, posSalesReceipts.id),
    twin('pos_sales_receipt_lines_session_line_id_same_org_fk', t.orgId, t.sessionLineId, tableSessionLines.orgId, tableSessionLines.id),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-627 pos_sales_receipt_charges - the frozen copy of the charges on a receipt. Append-only. purge.
// ---------------------------------------------------------------------------------------------------------------------
export const posSalesReceiptCharges = pgTable(
  'pos_sales_receipt_charges',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => posSalesReceipts.id, { onDelete: 'restrict' }),
    chargeNo: smallint('charge_no').notNull(),
    sessionChargeId: uuid('session_charge_id').references(() => tableSessionCharges.id, { onDelete: 'restrict' }),
    presetId: uuid('preset_id').references(() => posChargePresets.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    unitAmount: numeric('unit_amount', { precision: 14, scale: 2 }).notNull(),
    qty: integer('qty').notNull(),
    /** qty * unit_amount (CHECK). */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** T-776: set on a percent charge, which is frozen as qty 1 with unit_amount = the final pesos. */
    percent: numeric('percent', { precision: 5, scale: 2 }),
    /** DEF-1085 (0368): snapshotted from table_session_charges when the receipt is frozen; append-only. */
    isServiceCharge: boolean('is_service_charge').notNull().default(false),
  },
  (t) => [
    unique('pos_sales_receipt_charges_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_sales_receipt_charges_receipt_charge_no_unique').on(t.receiptId, t.chargeNo),
    // NOTE: pos_sales_receipt_charges_receipt_idx (receipt_id) - hand-added in migration 0275.
    index('pos_sales_receipt_charges_receipt_idx').on(t.receiptId),
    // NOTE: the triggers pos_sales_receipt_charges_append_only (UPDATE / DELETE refused, 23001) and pos_sales_receipt_charges_append_guard (INSERT under an earlier transaction's receipt refused, 23001) are hand-added in migration 0275, ENABLE ALWAYS.
    check('pos_sales_receipt_charges_name_check', sql`length(trim(${t.name})) between 1 and 40`),
    check('pos_sales_receipt_charges_unit_amount_check', sql`(${t.percent} is null and ${t.unitAmount} > 0 and ${t.unitAmount} <= 100000) or (${t.percent} is not null and ${t.percent} > 0 and ${t.percent} <= 100 and ${t.unitAmount} >= 0 and ${t.qty} = 1)`),
    check('pos_sales_receipt_charges_percent_finite_check', sql`${t.percent} > '-Infinity'::numeric and ${t.percent} < 'Infinity'::numeric`),
    check('pos_sales_receipt_charges_qty_check', sql`${t.qty} > 0`),
    check('pos_sales_receipt_charges_amount_check', sql`${t.amount} = ${t.qty} * ${t.unitAmount}`),
    check('pos_sales_receipt_charges_unit_amount_finite_check', sql`${t.unitAmount} > '-Infinity'::numeric and ${t.unitAmount} < 'Infinity'::numeric`),
    check('pos_sales_receipt_charges_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    twin('pos_sales_receipt_charges_receipt_id_same_org_fk', t.orgId, t.receiptId, posSalesReceipts.orgId, posSalesReceipts.id),
    twin('pos_sales_receipt_charges_session_charge_id_same_org_fk', t.orgId, t.sessionChargeId, tableSessionCharges.orgId, tableSessionCharges.id),
    twin('pos_sales_receipt_charges_preset_id_same_org_fk', t.orgId, t.presetId, posChargePresets.orgId, posChargePresets.id),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R8 pos_sales_receipt_payments. Frozen except checked_by / checked_at (NULL -> value once). purge.
// ---------------------------------------------------------------------------------------------------------------------
export const posSalesReceiptPayments = pgTable(
  'pos_sales_receipt_payments',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    receiptId: uuid('receipt_id')
      .notNull()
      .references(() => posSalesReceipts.id, { onDelete: 'restrict' }),
    /** The tender's store equals the sales receipt's store: checked by T-524 (`tenders` has no (store_id, id) unique). */
    tenderId: uuid('tender_id')
      .notNull()
      .references(() => tenders.id, { onDelete: 'restrict' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** Given from cash only: enforced by T-524 against tenders.kind. */
    changeGiven: numeric('change_given', { precision: 14, scale: 2 }).notNull().default('0'),
    referenceNo: text('reference_no'),
    /** An e-wallet taken offline, to be matched against the statement (A3): needs its reference. */
    toCheck: boolean('to_check').notNull().default(false),
    checkedBy: personCol('checked_by'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
  },
  (t) => [
    check('pos_sales_receipt_payments_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    check('pos_sales_receipt_payments_change_given_finite_check', sql`${t.changeGiven} > '-Infinity'::numeric and ${t.changeGiven} < 'Infinity'::numeric`),
    // NOTE: the two uniques below are hand-added in migration 0265 (T-534): (receipt_id, id) is the target of the correction and refund-payment composites, (id, tender_id) of the ones that carry the payment's tender.
    unique('pos_sales_receipt_payments_receipt_id_id_unique').on(t.receiptId, t.id),
    unique('pos_sales_receipt_payments_id_tender_id_unique').on(t.id, t.tenderId),
    // NOTE: pos_sales_receipt_payments_receipt_idx (receipt_id) - hand-added in migration 0238.
    index('pos_sales_receipt_payments_receipt_idx').on(t.receiptId),
    // NOTE: the trigger pos_sales_receipt_payments_frozen (frozen except checked_by / checked_at, once; DELETE refused; 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_sales_receipt_payments_amount_check', sql`${t.amount} > 0`),
    check('pos_sales_receipt_payments_change_given_check', sql`${t.changeGiven} >= 0`),
    check('pos_sales_receipt_payments_reference_no_check', sql`length(${t.referenceNo}) between 4 and 40`),
    check('pos_sales_receipt_payments_to_check_reference_check', sql`not ${t.toCheck} or ${t.referenceNo} is not null`),
    check('pos_sales_receipt_payments_checked_pair_check', sql`(${t.checkedAt} is null) = (${t.checkedBy} is null)`),
    check('pos_sales_receipt_payments_checked_needs_to_check_check', sql`${t.checkedAt} is null or ${t.toCheck}`),
    twin('pos_sales_receipt_payments_receipt_id_same_org_fk', t.orgId, t.receiptId, posSalesReceipts.orgId, posSalesReceipts.id),
    twin('pos_sales_receipt_payments_tender_id_same_org_fk', t.orgId, t.tenderId, tenders.orgId, tenders.id),
    foreignKey({ columns: [t.orgId, t.checkedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_sales_receipt_payments_checked_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R10 pos_events - the outbox inbox (bible 5.1 Lane B, row 430). Frozen except the three resolution columns. purge (row 436).
// ---------------------------------------------------------------------------------------------------------------------
export const posEvents = pgTable(
  'pos_events',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, pairing_id) -> pos_tablet_pairings, hand-added in migration 0238 (no single-column FK). */
    pairingId: uuid('pairing_id').notNull(),
    /** UNIQUE (pairing_id, seq): a replay is a silent no-op (5.4 rule 4); the domain reads the 23505 as "already applied". */
    seq: bigint('seq', { mode: 'number' }).notNull(),
    /** e.g. stand.opened, lines.added, sale.completed. The closed list lives in T-525's code, so a new kind needs no migration. */
    kind: text('kind').notNull(),
    /** Raw facts only (5.1): no computed business outcome is trusted from a payload; T-524 recomputes. May carry a senior/PWD holder's name and ID: never logged. */
    payload: jsonb('payload').notNull(),
    personId: personCol('person_id'),
    occurredAtDevice: timestamp('occurred_at_device', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    status: text('status', { enum: POS_EVENT_STATUSES }).notNull(),
    error: text('error'),
    resolvedBy: personCol('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolution: text('resolution', { enum: POS_EVENT_RESOLUTIONS }),
  },
  (t) => [
    unique('pos_events_pairing_seq_unique').on(t.pairingId, t.seq),
    // NOTE: pos_events_quarantined_idx, a partial index (store_id, status) WHERE status = 'quarantined' (the manager's list) - hand-added in migration 0238.
    index('pos_events_quarantined_idx')
      .on(t.storeId, t.status)
      .where(sql`${t.status} = 'quarantined'`),
    // NOTE: the trigger pos_events_frozen (frozen except the resolution columns, once; DELETE refused; 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_events_seq_check', sql`${t.seq} > 0`),
    check('pos_events_kind_check', sql`${t.kind} ~ '^[a-z]+(\\.[a-z_]+)+$'`),
    check('pos_events_payload_check', sql`jsonb_typeof(${t.payload}) = 'object'`),
    check('pos_events_status_check', sql`${t.status} in ('applied','quarantined')`),
    check('pos_events_error_check', sql`(${t.status} = 'quarantined') = (${t.error} is not null)`),
    check('pos_events_resolution_check', sql`${t.resolution} in ('replayed','discarded')`),
    check(
      'pos_events_resolved_shape_check',
      sql`(${t.resolvedAt} is null) = (${t.resolvedBy} is null) and (${t.resolvedAt} is null) = (${t.resolution} is null)`,
    ),
    check('pos_events_resolved_needs_quarantine_check', sql`${t.resolvedAt} is null or ${t.status} = 'quarantined'`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_events_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.pairingId], foreignColumns: [posTabletPairings.storeId, posTabletPairings.id], name: 'pos_events_pairing_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'pos_events_person_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.resolvedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_events_resolved_by_same_org_fk' }).onDelete('restrict'),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// R13 pos_sales_receipt_line_discounts - a discount on one frozen receipt line (replaces the first draft's per-diner R12 table). Append-only. purge.
// ⛔ The holder's name and ID number are NOT stored here (row 353): they live only in statutory_discount_records (T-137).
// No UNIQUE on statutory_record_id: one statutory row per diner per receipt is pointed to by several line discounts.
// ---------------------------------------------------------------------------------------------------------------------
export const posSalesReceiptLineDiscounts = pgTable(
  'pos_sales_receipt_line_discounts',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    receiptLineId: uuid('receipt_line_id')
      .notNull()
      .references(() => posSalesReceiptLines.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: LINE_DISCOUNT_KINDS }).notNull(),
    presetId: uuid('preset_id').references(() => posDiscountPresets.id, { onDelete: 'restrict' }),
    /** The name as printed on the bill. */
    label: text('label').notNull(),
    valueType: text('value_type', { enum: DISCOUNT_VALUE_TYPES }).notNull(),
    value: numeric('value', { precision: 14, scale: 2 }).notNull(),
    qty: integer('qty').notNull(),
    dinerNo: smallint('diner_no'),
    /** Senior/PWD only (CHECK). */
    vatRemoved: numeric('vat_removed', { precision: 14, scale: 2 }).notNull().default('0'),
    discountAmount: numeric('discount_amount', { precision: 14, scale: 2 }).notNull(),
    /** Non-null iff kind is senior/pwd (CHECK). */
    statutoryRecordId: uuid('statutory_record_id').references(() => statutoryDiscountRecords.id, { onDelete: 'restrict' }),
  },
  (t) => [
    // NOTE: pos_sales_receipt_line_discounts_line_idx (receipt_line_id) - hand-added in migration 0238.
    index('pos_sales_receipt_line_discounts_line_idx').on(t.receiptLineId),
    // NOTE: the trigger pos_sales_receipt_line_discounts_append_only (UPDATE / DELETE refused, 23001) is hand-added in migration 0238, ENABLE ALWAYS.
    check('pos_sales_receipt_line_discounts_kind_check', sql`${t.kind} in ('senior','pwd','preset','custom')`),
    check('pos_sales_receipt_line_discounts_preset_kind_check', sql`(${t.kind} = 'preset') = (${t.presetId} is not null)`),
    check('pos_sales_receipt_line_discounts_value_type_check', sql`${t.valueType} in ('percent','fixed')`),
    check('pos_sales_receipt_line_discounts_value_check', sql`${t.value} > 0`),
    check('pos_sales_receipt_line_discounts_percent_max_check', sql`${t.valueType} <> 'percent' or ${t.value} <= 100`),
    check('pos_sales_receipt_line_discounts_qty_check', sql`${t.qty} > 0`),
    check('pos_sales_receipt_line_discounts_diner_no_check', sql`${t.dinerNo} between 1 and 200`),
    check('pos_sales_receipt_line_discounts_vat_removed_check', sql`${t.vatRemoved} >= 0`),
    check('pos_sales_receipt_line_discounts_vat_statutory_only_check', sql`${t.kind} in ('senior','pwd') or ${t.vatRemoved} = 0`),
    check('pos_sales_receipt_line_discounts_discount_amount_check', sql`${t.discountAmount} > 0`),
    check('pos_sales_receipt_line_discounts_statutory_record_check', sql`(${t.kind} in ('senior','pwd')) = (${t.statutoryRecordId} is not null)`),
    check('pos_sales_receipt_line_discounts_value_finite_check', sql`${t.value} > '-Infinity'::numeric and ${t.value} < 'Infinity'::numeric`),
    check('pos_sales_receipt_line_discounts_vat_removed_finite_check', sql`${t.vatRemoved} > '-Infinity'::numeric and ${t.vatRemoved} < 'Infinity'::numeric`),
    check('pos_sales_receipt_line_discounts_discount_amount_finite_check', sql`${t.discountAmount} > '-Infinity'::numeric and ${t.discountAmount} < 'Infinity'::numeric`),
    twin('pos_sales_receipt_line_discounts_receipt_line_id_same_org_fk', t.orgId, t.receiptLineId, posSalesReceiptLines.orgId, posSalesReceiptLines.id),
    twin('pos_sales_receipt_line_discounts_preset_id_same_org_fk', t.orgId, t.presetId, posDiscountPresets.orgId, posDiscountPresets.id),
    twin('pos_sales_receipt_line_discounts_statutory_same_org_fk', t.orgId, t.statutoryRecordId, statutoryDiscountRecords.orgId, statutoryDiscountRecords.id),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-534 S1 (migration 0265) - the three post-sale documents. A sales receipt is frozen (0238, 0240), so Convert, a wrong-payment-method fix and a refund
// are each a NEW row, dated when it happens, collected into the next Z through `day_close_id` (set once), idempotent on `request_id` (unique per org).
// docs/tasks/534-pos-convert-correction-refund.md. purge (pilot data, like the receipts they point at). NOTHING writes them until S2-S4.
// What the DATABASE keeps: the shapes and signs below, the freeze (only `day_close_id` once; a conversion's void triple once and only before the Z; no DELETE),
// the refund's lines and payments written only in the transaction that wrote the refund, and that every receipt / line / payment named here belongs to the
// refund's or correction's own receipt and store. What it does NOT keep (S2-S4, under a row lock on the parent receipt): quantity and money caps, that a tender is
// of the store, the closed-day refusal, the approval.
// ---------------------------------------------------------------------------------------------------------------------
export const posPaymentConversions = pgTable(
  'pos_payment_conversions',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, terminal_id) -> pos_terminals, hand-added in migration 0265. */
    terminalId: uuid('terminal_id').notNull(),
    /** The money that leaves the till (cash out of the drawer, or the wallet that sent). */
    fromTenderId: uuid('from_tender_id')
      .notNull()
      .references(() => tenders.id, { onDelete: 'restrict' }),
    /** The money that comes in. Never the same tender as `from_tender_id` (CHECK). */
    toTenderId: uuid('to_tender_id')
      .notNull()
      .references(() => tenders.id, { onDelete: 'restrict' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    note: text('note'),
    recordedBy: personCol('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    /** The idempotency key: unique per org, so a retried POST is one row. */
    requestId: uuid('request_id').notNull(),
    voidedBy: personCol('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
    /** Composite FK (store_id, day_close_id) -> pos_day_closes, hand-added in migration 0265 (no single-column FK). Set once, by the Z. */
    dayCloseId: uuid('day_close_id'),
  },
  (t) => [
    check('pos_payment_conversions_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    unique('pos_payment_conversions_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_payment_conversions_org_request_unique').on(t.orgId, t.requestId),
    // NOTE: pos_payment_conversions_open_idx, a partial index (store_id) WHERE day_close_id IS NULL (the Z's and the Till list's read) - hand-added in migration 0265.
    index('pos_payment_conversions_open_idx')
      .on(t.storeId)
      .where(sql`${t.dayCloseId} is null`),
    // NOTE: the trigger pos_payment_conversions_frozen (frozen except day_close_id and the void triple, each once; DELETE refused; 23001) and
    // pos_payment_conversions_void_before_close (a void after the row has a Z, or in the same write as one, refused; 23001) are hand-added in migration 0265, ENABLE ALWAYS.
    check('pos_payment_conversions_amount_check', sql`${t.amount} > 0`),
    check('pos_payment_conversions_tenders_differ_check', sql`${t.fromTenderId} <> ${t.toTenderId}`),
    check('pos_payment_conversions_note_check', sql`${t.note} is null or length(btrim(${t.note})) > 0`),
    check(
      'pos_payment_conversions_void_shape_check',
      sql`(${t.voidedAt} is null) = (${t.voidedBy} is null) and (${t.voidedAt} is null) = (${t.voidReason} is null)`,
    ),
    check('pos_payment_conversions_void_reason_check', sql`${t.voidReason} is null or length(btrim(${t.voidReason})) > 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_payment_conversions_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.terminalId], foreignColumns: [posTerminals.storeId, posTerminals.id], name: 'pos_payment_conversions_terminal_same_store_fk' }).onDelete('restrict'),
    twin('pos_payment_conversions_from_tender_id_same_org_fk', t.orgId, t.fromTenderId, tenders.orgId, tenders.id),
    twin('pos_payment_conversions_to_tender_id_same_org_fk', t.orgId, t.toTenderId, tenders.orgId, tenders.id),
    twin('pos_payment_conversions_recorded_by_same_org_fk', t.orgId, t.recordedBy, persons.orgId, persons.id),
    twin('pos_payment_conversions_voided_by_same_org_fk', t.orgId, t.voidedBy, persons.orgId, persons.id),
    foreignKey({ columns: [t.storeId, t.dayCloseId], foreignColumns: [posDayCloses.storeId, posDayCloses.id], name: 'pos_payment_conversions_day_close_same_store_fk' }).onDelete('restrict'),
  ],
);

export const posTenderCorrections = pgTable(
  'pos_tender_corrections',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, receipt_id) -> pos_sales_receipts: the receipt is of this store. */
    receiptId: uuid('receipt_id').notNull(),
    /** Composite FK (receipt_id, payment_id) -> pos_sales_receipt_payments: the paid row being moved belongs to that receipt. */
    paymentId: uuid('payment_id').notNull(),
    /** The payment's own tender, carried so "to is not from" is a CHECK. Composite FK (payment_id, from_tender_id) -> pos_sales_receipt_payments(id, tender_id). */
    fromTenderId: uuid('from_tender_id').notNull(),
    toTenderId: uuid('to_tender_id')
      .notNull()
      .references(() => tenders.id, { onDelete: 'restrict' }),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** Required by S3 when the new method is a wallet, as at payment. */
    referenceNo: text('reference_no'),
    reason: text('reason').notNull(),
    approvedBy: personCol('approved_by').notNull(),
    recordedBy: personCol('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    requestId: uuid('request_id').notNull(),
    /** Composite FK (store_id, day_close_id) -> pos_day_closes, hand-added in migration 0265 (no single-column FK). Set once, by the Z. */
    dayCloseId: uuid('day_close_id'),
  },
  (t) => [
    check('pos_tender_corrections_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    unique('pos_tender_corrections_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_tender_corrections_org_request_unique').on(t.orgId, t.requestId),
    // NOTE: pos_tender_corrections_payment_idx (payment_id) and pos_tender_corrections_open_idx (store_id) WHERE day_close_id IS NULL - hand-added in migration 0265.
    index('pos_tender_corrections_payment_idx').on(t.paymentId),
    index('pos_tender_corrections_open_idx')
      .on(t.storeId)
      .where(sql`${t.dayCloseId} is null`),
    // NOTE: the trigger pos_tender_corrections_frozen (frozen except day_close_id, once; DELETE refused; 23001) is hand-added in migration 0265, ENABLE ALWAYS.
    check('pos_tender_corrections_amount_check', sql`${t.amount} > 0`),
    check('pos_tender_corrections_tenders_differ_check', sql`${t.fromTenderId} <> ${t.toTenderId}`),
    check('pos_tender_corrections_reference_no_check', sql`length(${t.referenceNo}) between 4 and 40`),
    check('pos_tender_corrections_reason_check', sql`length(btrim(${t.reason})) > 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_tender_corrections_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.receiptId], foreignColumns: [posSalesReceipts.storeId, posSalesReceipts.id], name: 'pos_tender_corrections_receipt_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.receiptId, t.paymentId], foreignColumns: [posSalesReceiptPayments.receiptId, posSalesReceiptPayments.id], name: 'pos_tender_corrections_payment_of_receipt_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.paymentId, t.fromTenderId], foreignColumns: [posSalesReceiptPayments.id, posSalesReceiptPayments.tenderId], name: 'pos_tender_corrections_from_tender_of_payment_fk' }).onDelete('restrict'),
    twin('pos_tender_corrections_to_tender_id_same_org_fk', t.orgId, t.toTenderId, tenders.orgId, tenders.id),
    twin('pos_tender_corrections_approved_by_same_org_fk', t.orgId, t.approvedBy, persons.orgId, persons.id),
    twin('pos_tender_corrections_recorded_by_same_org_fk', t.orgId, t.recordedBy, persons.orgId, persons.id),
    foreignKey({ columns: [t.storeId, t.dayCloseId], foreignColumns: [posDayCloses.storeId, posDayCloses.id], name: 'pos_tender_corrections_day_close_same_store_fk' }).onDelete('restrict'),
  ],
);

export const posRefunds = pgTable(
  'pos_refunds',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, terminal_id) -> pos_terminals, hand-added in migration 0265. */
    terminalId: uuid('terminal_id').notNull(),
    /** Composite FK (store_id, parent_receipt_id) -> pos_sales_receipts: a refund is at the receipt's own store (row 402). */
    parentReceiptId: uuid('parent_receipt_id').notNull(),
    /** Per store, from 1, never reset. The printed refund no is <store code>-R-<refund_seq 6 digits>, formatted by the app, never stored (as the receipt number). */
    refundSeq: integer('refund_seq').notNull(),
    total: numeric('total', { precision: 14, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    approvedBy: personCol('approved_by').notNull(),
    recordedBy: personCol('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    requestId: uuid('request_id').notNull(),
    /** Composite FK (store_id, day_close_id) -> pos_day_closes, hand-added in migration 0265 (no single-column FK). Set once, by the Z. */
    dayCloseId: uuid('day_close_id'),
    /** T-627 (migration 0275): the part of `total` that gives the receipt's store charges back (the cashier ticks it; default none). 0 <= charges_amount <= total. */
    chargesAmount: numeric('charges_amount', { precision: 14, scale: 2 }).notNull().default('0'),
    /** DEF-1085 (migration 0368): the part of `charges_amount` that refunds charges marked is_service_charge (posts as Dr 2160, not Dr 4950). */
    serviceChargeRefunded: numeric('service_charge_refunded', { precision: 14, scale: 2 }).notNull().default('0'),
  },
  (t) => [
    check('pos_refunds_total_finite_check', sql`${t.total} > '-Infinity'::numeric and ${t.total} < 'Infinity'::numeric`),
    unique('pos_refunds_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_refunds_org_request_unique').on(t.orgId, t.requestId),
    unique('pos_refunds_store_refund_seq_unique').on(t.storeId, t.refundSeq),
    // NOTE: pos_refunds_id_parent_receipt_unique UNIQUE (id, parent_receipt_id) - the target of the (refund_id, receipt_id) composites on the refund lines and payments (trivially true, id is unique).
    unique('pos_refunds_id_parent_receipt_unique').on(t.id, t.parentReceiptId),
    // NOTE: pos_refunds_parent_receipt_idx (parent_receipt_id) and pos_refunds_open_idx (store_id) WHERE day_close_id IS NULL - hand-added in migration 0265.
    index('pos_refunds_parent_receipt_idx').on(t.parentReceiptId),
    index('pos_refunds_open_idx')
      .on(t.storeId)
      .where(sql`${t.dayCloseId} is null`),
    // NOTE: the trigger pos_refunds_frozen (frozen except day_close_id, once; DELETE refused; 23001) is hand-added in migration 0265, ENABLE ALWAYS.
    check('pos_refunds_refund_seq_check', sql`${t.refundSeq} > 0`),
    check('pos_refunds_total_check', sql`${t.total} > 0`),
    // NOTE: pos_refunds_charges_amount_check / _finite_check - hand-added in migration 0275 (T-627).
    check('pos_refunds_charges_amount_check', sql`${t.chargesAmount} >= 0 and ${t.chargesAmount} <= ${t.total}`),
    check('pos_refunds_charges_amount_finite_check', sql`${t.chargesAmount} > '-Infinity'::numeric and ${t.chargesAmount} < 'Infinity'::numeric`),
    // NOTE: pos_refunds_service_charge_refunded_check / _finite_check - hand-added in migration 0368 (DEF-1085).
    check('pos_refunds_service_charge_refunded_check', sql`${t.serviceChargeRefunded} >= 0 and ${t.serviceChargeRefunded} <= ${t.chargesAmount}`),
    check('pos_refunds_service_charge_refunded_finite_check', sql`${t.serviceChargeRefunded} > '-Infinity'::numeric and ${t.serviceChargeRefunded} < 'Infinity'::numeric`),
    check('pos_refunds_reason_check', sql`length(btrim(${t.reason})) > 0`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_refunds_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.terminalId], foreignColumns: [posTerminals.storeId, posTerminals.id], name: 'pos_refunds_terminal_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.parentReceiptId], foreignColumns: [posSalesReceipts.storeId, posSalesReceipts.id], name: 'pos_refunds_parent_receipt_same_store_fk' }).onDelete('restrict'),
    twin('pos_refunds_approved_by_same_org_fk', t.orgId, t.approvedBy, persons.orgId, persons.id),
    twin('pos_refunds_recorded_by_same_org_fk', t.orgId, t.recordedBy, persons.orgId, persons.id),
    foreignKey({ columns: [t.storeId, t.dayCloseId], foreignColumns: [posDayCloses.storeId, posDayCloses.id], name: 'pos_refunds_day_close_same_store_fk' }).onDelete('restrict'),
  ],
);

export const posRefundLines = pgTable(
  'pos_refund_lines',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    refundId: uuid('refund_id')
      .notNull()
      .references(() => posRefunds.id, { onDelete: 'restrict' }),
    /** The refund's parent receipt, carried so the next two composites can prove the line is of THAT receipt. Composite FK (refund_id, receipt_id) -> pos_refunds(id, parent_receipt_id). */
    receiptId: uuid('receipt_id').notNull(),
    /** Composite FK (receipt_id, receipt_line_id) -> pos_sales_receipt_lines(receipt_id, id). */
    receiptLineId: uuid('receipt_line_id').notNull(),
    qty: integer('qty').notNull(),
    /** This line's share of what the customer actually paid (S4 computes it, after discounts). */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  },
  (t) => [
    check('pos_refund_lines_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    unique('pos_refund_lines_refund_line_unique').on(t.refundId, t.receiptLineId),
    // NOTE: pos_refund_lines_receipt_line_idx (receipt_line_id) - hand-added in migration 0265 (the cap read: refunded qty per sold line).
    index('pos_refund_lines_receipt_line_idx').on(t.receiptLineId),
    // NOTE: the triggers pos_refund_lines_append_only (UPDATE / DELETE refused, 23001) and pos_refund_lines_append_guard (a line is inserted only in the transaction that wrote its refund, 23001) are hand-added in migration 0265, ENABLE ALWAYS.
    check('pos_refund_lines_qty_check', sql`${t.qty} > 0`),
    check('pos_refund_lines_amount_check', sql`${t.amount} > 0`),
    twin('pos_refund_lines_refund_id_same_org_fk', t.orgId, t.refundId, posRefunds.orgId, posRefunds.id),
    foreignKey({ columns: [t.refundId, t.receiptId], foreignColumns: [posRefunds.id, posRefunds.parentReceiptId], name: 'pos_refund_lines_refund_receipt_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.receiptId, t.receiptLineId], foreignColumns: [posSalesReceiptLines.receiptId, posSalesReceiptLines.id], name: 'pos_refund_lines_line_of_receipt_fk' }).onDelete('restrict'),
  ],
);

export const posRefundPayments = pgTable(
  'pos_refund_payments',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    refundId: uuid('refund_id')
      .notNull()
      .references(() => posRefunds.id, { onDelete: 'restrict' }),
    /** The refund's parent receipt (see pos_refund_lines.receipt_id). */
    receiptId: uuid('receipt_id').notNull(),
    /** The original paid row the money goes back to. Composite FK (receipt_id, payment_id) -> pos_sales_receipt_payments(receipt_id, id). */
    paymentId: uuid('payment_id').notNull(),
    /** That payment's own tender, OR (T-613 D1) the tender a wrong-payment-method correction of that same paid row moved money to: a refund goes back the way the money really was paid (ruling 2A). Trigger pos_refund_payment_tender_guard, migration 0269. */
    tenderId: uuid('tender_id').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** For a wallet, the reference of the money sent back. */
    referenceNo: text('reference_no'),
  },
  (t) => [
    check('pos_refund_payments_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    unique('pos_refund_payments_refund_payment_tender_unique').on(t.refundId, t.paymentId, t.tenderId),
    // NOTE: pos_refund_payments_payment_idx (payment_id) - hand-added in migration 0265 (the cap read: refunded money per original payment).
    index('pos_refund_payments_payment_idx').on(t.paymentId),
    // NOTE: the triggers pos_refund_payments_append_only (UPDATE / DELETE refused, 23001) and pos_refund_payments_append_guard (a payment is inserted only in the transaction that wrote its refund, 23001) are hand-added in migration 0265, ENABLE ALWAYS.
    check('pos_refund_payments_amount_check', sql`${t.amount} > 0`),
    check('pos_refund_payments_reference_no_check', sql`length(${t.referenceNo}) between 4 and 40`),
    twin('pos_refund_payments_refund_id_same_org_fk', t.orgId, t.refundId, posRefunds.orgId, posRefunds.id),
    foreignKey({ columns: [t.refundId, t.receiptId], foreignColumns: [posRefunds.id, posRefunds.parentReceiptId], name: 'pos_refund_payments_refund_receipt_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.receiptId, t.paymentId], foreignColumns: [posSalesReceiptPayments.receiptId, posSalesReceiptPayments.id], name: 'pos_refund_payments_payment_of_receipt_fk' }).onDelete('restrict'),
    // NOTE: the old (payment_id, tender_id) FK was replaced in migration 0269 by this same-org tenders FK plus the BEFORE INSERT trigger pos_refund_payment_tender_guard (own tender, or the target of a correction of that paid row).
    twin('pos_refund_payments_tender_id_same_org_fk', t.orgId, t.tenderId, tenders.orgId, tenders.id),
  ],
);

// ---------------------------------------------------------------------------------------------------------------------
// T-628 (migration 0276) pos_reservations / pos_reservation_deposits - a held table and the money held for it. purge.
// docs/tasks/628-pos-reservations-deposits.md. The balance of a reservation is derived from its deposit events (taken - voided - applied - refunded - kept), never stored.
// ---------------------------------------------------------------------------------------------------------------------
export const posReservations = pgTable(
  'pos_reservations',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    customerName: text('customer_name').notNull(),
    phone: text('phone'),
    partySize: integer('party_size').notNull(),
    reservedFor: timestamp('reserved_for', { withTimezone: true }).notNull(),
    /** Composite FK (store_id, stand_id) -> pos_stands, hand-added in migration 0276. */
    standId: uuid('stand_id'),
    note: text('note'),
    status: text('status', { enum: POS_RESERVATION_STATUSES }).notNull().default('booked'),
    /** Composite FK (store_id, session_id) -> table_sessions, hand-added in migration 0276. Set once, when the party is seated. */
    sessionId: uuid('session_id'),
    createdBy: personCol('created_by').notNull(),
    createdAtDevice: timestamp('created_at_device', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_reservations_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_reservations_store_id_id_unique').on(t.storeId, t.id),
    // NOTE: the trigger pos_reservations_guard (written as booked; only status / stand / table move, the table once; forward-only statuses; CLOSING needs a zero held balance; no DELETE; 23001 / 23514) is hand-added in migration 0276, ENABLE ALWAYS.
    // NOTE: pos_reservations_store_time_idx (store_id, reserved_for) WHERE status IN ('booked','seated') and pos_reservations_session_key UNIQUE (session_id) WHERE session_id IS NOT NULL - hand-added in migration 0276.
    index('pos_reservations_store_time_idx')
      .on(t.storeId, t.reservedFor)
      .where(sql`${t.status} in ('booked','seated')`),
    uniqueIndex('pos_reservations_session_key')
      .on(t.sessionId)
      .where(sql`${t.sessionId} is not null`),
    check('pos_reservations_name_check', sql`length(btrim(${t.customerName})) between 1 and 60`),
    check('pos_reservations_phone_check', sql`${t.phone} is null or length(btrim(${t.phone})) between 3 and 30`),
    check('pos_reservations_party_size_check', sql`${t.partySize} between 1 and 500`),
    check('pos_reservations_note_check', sql`${t.note} is null or length(btrim(${t.note})) between 1 and 200`),
    check('pos_reservations_status_check', sql`${t.status} in ('booked','seated','cancelled','no_show','closed')`),
    check('pos_reservations_closed_shape_check', sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    check('pos_reservations_seated_session_check', sql`${t.status} <> 'seated' or ${t.sessionId} is not null`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_reservations_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.standId], foreignColumns: [posStands.storeId, posStands.id], name: 'pos_reservations_stand_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'pos_reservations_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_reservations_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const posReservationDeposits = pgTable(
  'pos_reservation_deposits',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: orgIdCol(),
    storeId: storeIdCol(),
    /** Composite FK (store_id, reservation_id) -> pos_reservations, hand-added in migration 0276. */
    reservationId: uuid('reservation_id').notNull(),
    kind: text('kind', { enum: POS_DEPOSIT_KINDS }).notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** The method the money moved by (taken / voided / refunded). NULL on applied and kept (no cash moves). */
    tenderId: uuid('tender_id').references(() => tenders.id, { onDelete: 'restrict' }),
    referenceNo: text('reference_no'),
    /** Composite FK (store_id, terminal_id) -> pos_terminals: the till whose Z collects the event. NULL on applied. */
    terminalId: uuid('terminal_id'),
    /** Composite FK (store_id, receipt_id) -> pos_sales_receipts: the bill an applied deposit paid. */
    receiptId: uuid('receipt_id'),
    /** A void names the taken deposit it voids (FK (reservation_id, voids_deposit_id) -> this table). */
    voidsDepositId: uuid('voids_deposit_id'),
    reason: text('reason'),
    recordedBy: personCol('recorded_by').notNull(),
    approvedBy: personCol('approved_by'),
    occurredAtDevice: timestamp('occurred_at_device', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    /** Composite FK (store_id, day_close_id) -> pos_day_closes. Set once, by the Z, on the cash-moving kinds (never on applied). */
    dayCloseId: uuid('day_close_id'),
  },
  (t) => [
    unique('pos_reservation_deposits_org_id_id_unique').on(t.orgId, t.id),
    unique('pos_reservation_deposits_reservation_id_id_unique').on(t.reservationId, t.id),
    // NOTE: the triggers pos_reservation_deposits_frozen (frozen except day_close_id, once) and pos_reservation_deposits_guard (BEFORE INSERT under a row lock on the reservation: balance, void-after-apply, apply needs seated) are hand-added in migration 0276, ENABLE ALWAYS.
    // NOTE: pos_reservation_deposits_applied_once_key (reservation_id) / _receipt_once_key (receipt_id) WHERE kind = 'applied', _void_once_key (voids_deposit_id) WHERE kind = 'voided', and _open_idx - hand-added in migration 0276.
    index('pos_reservation_deposits_reservation_idx').on(t.reservationId),
    index('pos_reservation_deposits_open_idx')
      .on(t.storeId)
      .where(sql`${t.dayCloseId} is null and ${t.kind} <> 'applied'`),
    uniqueIndex('pos_reservation_deposits_applied_once_key')
      .on(t.reservationId)
      .where(sql`${t.kind} = 'applied'`),
    uniqueIndex('pos_reservation_deposits_receipt_once_key')
      .on(t.receiptId)
      .where(sql`${t.kind} = 'applied'`),
    uniqueIndex('pos_reservation_deposits_void_once_key')
      .on(t.voidsDepositId)
      .where(sql`${t.kind} = 'voided'`),
    check('pos_reservation_deposits_kind_check', sql`${t.kind} in ('taken','voided','applied','refunded','kept')`),
    check('pos_reservation_deposits_amount_check', sql`${t.amount} > 0`),
    check('pos_reservation_deposits_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    check('pos_reservation_deposits_reference_no_check', sql`${t.referenceNo} is null or length(${t.referenceNo}) between 4 and 40`),
    check('pos_reservation_deposits_reason_check', sql`${t.reason} is null or length(btrim(${t.reason})) between 1 and 200`),
    check(
      'pos_reservation_deposits_kind_shape_check',
      sql`(${t.kind} = 'taken' and ${t.tenderId} is not null and ${t.terminalId} is not null and ${t.receiptId} is null and ${t.voidsDepositId} is null and ${t.reason} is null and ${t.approvedBy} is null)
        or (${t.kind} = 'voided' and ${t.tenderId} is not null and ${t.terminalId} is not null and ${t.receiptId} is null and ${t.voidsDepositId} is not null and ${t.reason} is not null and ${t.approvedBy} is not null)
        or (${t.kind} = 'applied' and ${t.tenderId} is null and ${t.terminalId} is null and ${t.receiptId} is not null and ${t.voidsDepositId} is null and ${t.reason} is null and ${t.approvedBy} is null and ${t.referenceNo} is null and ${t.dayCloseId} is null)
        or (${t.kind} = 'refunded' and ${t.tenderId} is not null and ${t.terminalId} is not null and ${t.receiptId} is null and ${t.voidsDepositId} is null and ${t.reason} is not null and ${t.approvedBy} is not null)
        or (${t.kind} = 'kept' and ${t.tenderId} is null and ${t.terminalId} is not null and ${t.receiptId} is null and ${t.voidsDepositId} is null and ${t.reason} is not null and ${t.approvedBy} is not null and ${t.referenceNo} is null)`,
    ),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_reservation_deposits_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.reservationId], foreignColumns: [posReservations.storeId, posReservations.id], name: 'pos_reservation_deposits_reservation_same_store_fk' }).onDelete('restrict'),
    twin('pos_reservation_deposits_tender_id_same_org_fk', t.orgId, t.tenderId, tenders.orgId, tenders.id),
    foreignKey({ columns: [t.storeId, t.terminalId], foreignColumns: [posTerminals.storeId, posTerminals.id], name: 'pos_reservation_deposits_terminal_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.receiptId], foreignColumns: [posSalesReceipts.storeId, posSalesReceipts.id], name: 'pos_reservation_deposits_receipt_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.reservationId, t.voidsDepositId], foreignColumns: [t.reservationId, t.id], name: 'pos_reservation_deposits_voids_same_reservation_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.dayCloseId], foreignColumns: [posDayCloses.storeId, posDayCloses.id], name: 'pos_reservation_deposits_day_close_same_store_fk' }).onDelete('restrict'),
    twin('pos_reservation_deposits_recorded_by_same_org_fk', t.orgId, t.recordedBy, persons.orgId, persons.id),
    twin('pos_reservation_deposits_approved_by_same_org_fk', t.orgId, t.approvedBy, persons.orgId, persons.id),
  ],
);

export type PosPaymentConversionRow = typeof posPaymentConversions.$inferSelect;
export type PosTenderCorrectionRow = typeof posTenderCorrections.$inferSelect;
export type PosRefundRow = typeof posRefunds.$inferSelect;
export type PosRefundLineRow = typeof posRefundLines.$inferSelect;
export type PosRefundPaymentRow = typeof posRefundPayments.$inferSelect;
export type PosStoreRow = typeof posStores.$inferSelect;
export type PosStandRow = typeof posStands.$inferSelect;
export type PosTerminalRow = typeof posTerminals.$inferSelect;
export type TableSessionRow = typeof tableSessions.$inferSelect;
export type PosDiscountPresetRow = typeof posDiscountPresets.$inferSelect;
export type PosReservationRow = typeof posReservations.$inferSelect;
export type PosReservationDepositRow = typeof posReservationDeposits.$inferSelect;
export type PosChargePresetRow = typeof posChargePresets.$inferSelect;
export type ChargeOptionRow = typeof chargeOptions.$inferSelect;
export type TableSessionChargeRow = typeof tableSessionCharges.$inferSelect;
export type PosSalesReceiptChargeRow = typeof posSalesReceiptCharges.$inferSelect;
export type TableSessionLineDiscountRow = typeof tableSessionLineDiscounts.$inferSelect;
export type TableSessionLineRow = typeof tableSessionLines.$inferSelect;
export type PosSalesReceiptRow = typeof posSalesReceipts.$inferSelect;
export type PosDayCloseRow = typeof posDayCloses.$inferSelect;
export type PosEventRow = typeof posEvents.$inferSelect;
