/**
 * T-785 S2 (WO-23, migration 0364) — every try at counting waiting goods into a room, and what a manager decided about a difference.
 *
 * `counted` and `waiting` are base units; `unit`/`unit_factor` are what the person was asked to count in. Add-only: the app role may
 * write only the four decision columns afterwards.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { deliveries } from './deliveries';
import { items } from './items';
import { organizations } from './organizations';
import { persons } from './persons';
import { stockLocations } from './stock-locations';
import { stockTransfers } from './stock-transfers';
import { stores } from './stores';

export const PUTAWAY_RESULTS = ['moved', 'fewer', 'more', 'short_moved', 'more_to_come', 'extra_moved', 'not_waiting'] as const;
export type PutawayResult = (typeof PUTAWAY_RESULTS)[number];

export const PUTAWAY_DECISIONS = ['supplier_owes', 'missing', 'wrong_entry', 'extra_entered', 'ignored'] as const;
export type PutawayDecision = (typeof PUTAWAY_DECISIONS)[number];

export const stockPutawayCounts = pgTable(
  'stock_putaway_counts',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    requestId: uuid('request_id').notNull(),
    personId: uuid('person_id').notNull(),
    roomId: uuid('room_id').notNull(),
    itemId: uuid('item_id').notNull(),
    counted: numeric('counted', { precision: 14, scale: 3 }).notNull(),
    waiting: numeric('waiting', { precision: 14, scale: 3 }).notNull(),
    unit: text('unit').notNull(),
    unitFactor: numeric('unit_factor', { precision: 14, scale: 6 }).notNull(),
    tryNo: integer('try_no').notNull(),
    result: text('result', { enum: PUTAWAY_RESULTS }).notNull(),
    transferId: uuid('transfer_id'),
    /** The newest delivery whose goods were waiting at the time: what "Supplier owes" and "Wrong entry" act on. */
    deliveryId: uuid('delivery_id'),
    countedAt: timestamp('counted_at', { withTimezone: true }).notNull().defaultNow(),
    decision: text('decision', { enum: PUTAWAY_DECISIONS }),
    decisionNote: text('decision_note'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    unique('stock_putaway_counts_org_id_id_unique').on(t.orgId, t.id),
    uniqueIndex('stock_putaway_counts_request_item_key').on(t.orgId, t.requestId, t.itemId),
    index('stock_putaway_counts_store_item_idx').on(t.orgId, t.storeId, t.itemId, t.countedAt),
    check('stock_putaway_counts_counted_positive_check', sql`${t.counted} > 0`),
    check('stock_putaway_counts_counted_finite_check', sql`${t.counted} > '-Infinity'::numeric and ${t.counted} < 'Infinity'::numeric`),
    check('stock_putaway_counts_waiting_check', sql`${t.waiting} >= 0`),
    check('stock_putaway_counts_waiting_finite_check', sql`${t.waiting} > '-Infinity'::numeric and ${t.waiting} < 'Infinity'::numeric`),
    check('stock_putaway_counts_unit_factor_check', sql`${t.unitFactor} > 0`),
    check('stock_putaway_counts_unit_factor_finite_check', sql`${t.unitFactor} > '-Infinity'::numeric and ${t.unitFactor} < 'Infinity'::numeric`),
    check('stock_putaway_counts_try_no_check', sql`${t.tryNo} >= 1`),
    check('stock_putaway_counts_result_check', sql`${t.result} in ('moved','fewer','more','short_moved','more_to_come','extra_moved','not_waiting')`),
    check('stock_putaway_counts_decision_check', sql`${t.decision} is null or ${t.decision} in ('supplier_owes','missing','wrong_entry','extra_entered','ignored')`),
    check('stock_putaway_counts_decision_stamps_check', sql`(${t.decision} is null) = (${t.decidedBy} is null) and (${t.decision} is null) = (${t.decidedAt} is null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'stock_putaway_counts_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'stock_putaway_counts_person_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.roomId], foreignColumns: [stockLocations.orgId, stockLocations.id], name: 'stock_putaway_counts_room_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.itemId], foreignColumns: [items.orgId, items.id], name: 'stock_putaway_counts_item_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.transferId], foreignColumns: [stockTransfers.orgId, stockTransfers.id], name: 'stock_putaway_counts_transfer_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.deliveryId], foreignColumns: [deliveries.orgId, deliveries.id], name: 'stock_putaway_counts_delivery_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'stock_putaway_counts_decided_by_same_org_fk' }).onDelete('restrict'),
  ],
);
