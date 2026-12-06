/**
 * T-681 S3+S4 (migration 0312) - a server's request to change a table's guest count or package; the cashier approves or rejects (v1's ApprovalQueue).
 * Spec: C:\shareat\681-spec.md R5-R7. Born in v2 (v1 kept "pending" on the session document), so nothing to migrate: class purge, like the sessions it hangs off.
 * Same-org twins from birth (T-398): stores, persons and menu_item_variants by (org_id, x); the session by the store-scoped (store_id, id) composite.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { menuItemVariants } from './menu';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';
import { tableSessions } from './pos-v2';

export const CHANGE_REQUEST_KINDS = ['heads', 'package'] as const;
/** v1's five fixed reasons (request-change-dialog.tsx:29-35). Constants, not settings: they carry no money or rule, only an audit note. */
export const CHANGE_REQUEST_REASONS = ['guest_request', 'guest_left', 'additional_guest', 'item_unavailable', 'other'] as const;
export const CHANGE_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'closed'] as const; // closed = the table was paid or voided while the request waited (L6)

export const posChangeRequests = pgTable(
  'pos_change_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    kind: text('kind', { enum: CHANGE_REQUEST_KINDS }).notNull(),
    requestedHeads: integer('requested_heads'),
    requestedVariantId: uuid('requested_variant_id').references(() => menuItemVariants.id, { onDelete: 'restrict' }),
    reasonKey: text('reason_key', { enum: CHANGE_REQUEST_REASONS }).notNull(),
    reasonNote: text('reason_note'),
    status: text('status', { enum: CHANGE_REQUEST_STATUSES }).notNull().default('pending'),
    requestedBy: uuid('requested_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    /** The billed heads when the request was made: an approval is refused if the table's billed heads moved since (M3). */
    headsAtRequest: integer('heads_at_request').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => persons.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_change_requests_org_id_unique').on(t.orgId, t.id),
    // NOTE: pos_change_requests_one_pending_unique, UNIQUE (session_id, kind) WHERE status = 'pending' - hand-added in migration 0312: ONE pending request per kind per table (v1's "already pending" rule, held by the database).
    uniqueIndex('pos_change_requests_one_pending_unique').on(t.sessionId, t.kind).where(sql`${t.status} = 'pending'`),
    // NOTE: pos_change_requests_store_pending_idx (store_id, requested_at) WHERE status = 'pending' - hand-added in migration 0312 (the cashier's list).
    index('pos_change_requests_store_pending_idx').on(t.storeId, t.requestedAt).where(sql`${t.status} = 'pending'`),
    check('pos_change_requests_kind_check', sql`${t.kind} in ('heads','package')`),
    check('pos_change_requests_kind_value_check', sql`(${t.kind} = 'heads' and ${t.requestedHeads} between 1 and 200 and ${t.requestedVariantId} is null) or (${t.kind} = 'package' and ${t.requestedVariantId} is not null and ${t.requestedHeads} is null)`),
    check('pos_change_requests_reason_key_check', sql`${t.reasonKey} in ('guest_request','guest_left','additional_guest','item_unavailable','other')`),
    check('pos_change_requests_reason_note_check', sql`(${t.reasonNote} is null or length(${t.reasonNote}) <= 200) and (${t.reasonKey} <> 'other' or length(btrim(coalesce(${t.reasonNote}, ''))) > 0)`),
    check('pos_change_requests_heads_at_request_check', sql`${t.headsAtRequest} between 0 and 200`),
    // NOTE: trigger pos_change_requests_status_guard (BEFORE UPDATE, ENABLE ALWAYS) - hand-added in migration 0312: pending -> approved | rejected | closed only, once.
    check('pos_change_requests_status_check', sql`${t.status} in ('pending','approved','rejected','closed')`),
    check('pos_change_requests_decided_shape_check', sql`(${t.status} = 'pending' and ${t.decidedBy} is null and ${t.decidedAt} is null) or (${t.status} <> 'pending' and ${t.decidedBy} is not null and ${t.decidedAt} is not null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_change_requests_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'pos_change_requests_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.requestedVariantId], foreignColumns: [menuItemVariants.orgId, menuItemVariants.id], name: 'pos_change_requests_requested_variant_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.requestedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_change_requests_requested_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_change_requests_decided_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type PosChangeRequestRow = typeof posChangeRequests.$inferSelect;
