/**
 * T-742 (migration 0352) - a cashier's request that a manager approve a post-sale refund or a deposit refund / keep REMOTELY from the ERP (W-01 S2).
 * docs/tasks/742-pos-remote-approval.md. Born in v2 (v1 approved only by PIN at the till), so nothing to migrate: class purge, like the till records it approves.
 * The row is the hand-off: pending -> approved | declined -> used (consumed once by the refund / the deposit close). `payload_hash` is sha256 of the canonical input the DOMAIN computed.
 *
 * Same-org twins from birth (T-398): store, requested_by and decided_by by (org_id, x).
 *
 * NOTE: hand-added in migration 0352 - the partial index `pos_approval_requests_store_pending_idx` (store_id, requested_at) WHERE status = 'pending' (the manager's list), ENABLE + FORCE RLS with the policy
 * `pos_approval_requests_org_isolation`, and the grants (SELECT, INSERT, UPDATE on status, decided_by, decided_at, decline_reason, used_at; no DELETE).
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const APPROVAL_KINDS = ['refund', 'deposit_refund', 'deposit_keep'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const APPROVAL_STATUSES = ['pending', 'approved', 'declined', 'used'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** What the approver sees: no person names, no card numbers (row 353). */
export interface ApprovalSummary {
  amount: string;
  /** A refund: the printed receipt number. */
  receiptNo?: string;
  /** A deposit: the reservation's booked-for time (ISO) and party size. Never the customer's name: this table is permanent. */
  reservedFor?: string;
  partySize?: number;
  lineCount: number;
  tenderNames: string[];
  reason: string;
}

export const posApprovalRequests = pgTable(
  'pos_approval_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: APPROVAL_KINDS }).notNull(),
    /** The POS document's own idempotency id (refund requestId / deposit eventId). */
    requestId: uuid('request_id').notNull(),
    /** The receipt id (refund) or the reservation id (deposit). */
    subjectId: uuid('subject_id').notNull(),
    payloadHash: text('payload_hash').notNull(),
    summary: jsonb('summary').$type<ApprovalSummary>().notNull(),
    status: text('status', { enum: APPROVAL_STATUSES }).notNull().default('pending'),
    requestedBy: uuid('requested_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => persons.id, { onDelete: 'restrict' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    unique('pos_approval_requests_org_id_unique').on(t.orgId, t.id),
    unique('pos_approval_requests_request_unique').on(t.orgId, t.kind, t.requestId),
    // NOTE: pos_approval_requests_store_pending_idx (store_id, requested_at) WHERE status = 'pending' - hand-added in migration 0352 (the manager's list).
    index('pos_approval_requests_store_pending_idx').on(t.storeId, t.requestedAt).where(sql`${t.status} = 'pending'`),
    check('pos_approval_requests_kind_check', sql`${t.kind} in ('refund','deposit_refund','deposit_keep')`),
    check('pos_approval_requests_status_check', sql`${t.status} in ('pending','approved','declined','used')`),
    check('pos_approval_requests_pending_shape_check', sql`${t.status} <> 'pending' or (${t.decidedBy} is null and ${t.decidedAt} is null and ${t.declineReason} is null and ${t.usedAt} is null)`),
    check('pos_approval_requests_approved_shape_check', sql`${t.status} not in ('approved','used') or (${t.decidedBy} is not null and ${t.decidedAt} is not null and ${t.declineReason} is null)`),
    check('pos_approval_requests_declined_shape_check', sql`${t.status} <> 'declined' or (${t.decidedBy} is not null and ${t.decidedAt} is not null and ${t.declineReason} is not null)`),
    check('pos_approval_requests_used_shape_check', sql`(${t.status} = 'used') = (${t.usedAt} is not null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'pos_approval_requests_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.requestedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_approval_requests_requested_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'pos_approval_requests_decided_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type PosApprovalRequestRow = typeof posApprovalRequests.$inferSelect;
