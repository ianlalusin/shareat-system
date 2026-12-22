/**
 * T-741 S3 (migration 0349) - the company reason lists the POS offers: cancel a line, void a table, kitchen cancel, unlock heads, decline a birthday song, reject a discount claim.
 * docs/tasks/741 (spec S3). Per org. A reason is switched off (`active = false`), never deleted: shareat_app has no DELETE grant.
 * "Other" is not a row: it stays a UI constant, appended by the POS for the four typed kinds only.
 *
 * Same-org twins from birth (T-398): `created_by` / `updated_by` by (org_id, id) to persons. Both are NULL only on the rows migration 0349 seeded from the lists the code used to hold.
 *
 * NOTE: hand-added in migration 0349 - the unique EXPRESSION index `reason_options_org_kind_label_unique` on (org_id, kind, lower(btrim(label))) (Drizzle cannot say it, so do not "fix" it to a plain
 * column index), ENABLE + FORCE RLS with the policy `reason_options_org_isolation`, and the grants (SELECT, INSERT, and UPDATE on label, sort_order, active, updated_by, updated_at; no DELETE).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';

export const REASON_KINDS = ['line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock', 'birthday_decline', 'claim_reject', 'seating_count'] as const;
export type ReasonKind = (typeof REASON_KINDS)[number];

export const reasonOptions = pgTable(
  'reason_options',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: REASON_KINDS }).notNull(),
    label: text('label').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    /** Composite FK (org_id, created_by) -> persons, below. NULL only on seed rows. */
    createdBy: uuid('created_by').references(() => persons.id, { onDelete: 'restrict' }),
    updatedBy: uuid('updated_by').references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('reason_options_org_id_id_unique').on(t.orgId, t.id),
    index('reason_options_org_kind_order_idx').on(t.orgId, t.kind, t.sortOrder),
    check('reason_options_kind_check', sql`${t.kind} in ('line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock', 'birthday_decline', 'claim_reject', 'seating_count')`),
    check('reason_options_label_check', sql`btrim(${t.label}) <> '' and char_length(${t.label}) <= 80`),
    check('reason_options_sort_order_check', sql`${t.sortOrder} between 0 and 999`),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'reason_options_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'reason_options_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type ReasonOptionRow = typeof reasonOptions.$inferSelect;
