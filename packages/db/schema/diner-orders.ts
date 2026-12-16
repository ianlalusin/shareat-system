/**
 * T-723 (migration 0330) - the diner app's order REQUESTS: what a phone asks for, before staff confirm it on the POS. docs/tasks/723-diner-orders.md.
 *
 * A diner never writes a bill line. A phone inserts ONE row here (kind addon|refill, `lines` = [{ variantId, optionValueIds, qty }] and, for the staff screen, the item id and names
 * as the server read them); a server or cashier confirms it (the confirm calls addLines / requestRefill, billed at confirm) or declines it. `id` is the phone's clientRequestId.
 * `expires_at` is set at insert from the business rule `customer.request_expiry_minutes`; a pending row past it, or whose table is no longer open, is EXPIRED by the next read.
 *
 * NOTE: hand-added in migration 0330 - ENABLE + FORCE RLS, the org policy and the two RESTRICTIVE diner policies (own participant only; insert as pending only), the shape CHECKs
 * (kind, status, lines, expiry, and the decision shape: who decided and why must match the status), the partial index of pending rows and the grants.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { dinerParticipants } from './diner-join';
import { organizations } from './organizations';
import { persons } from './persons';
import { tableSessions } from './pos-v2';
import { stores } from './stores';

export const DINER_REQUEST_KINDS = ['addon', 'refill'] as const;
export type DinerRequestKind = (typeof DINER_REQUEST_KINDS)[number];
export const DINER_REQUEST_STATUSES = ['pending', 'confirmed', 'declined', 'expired'] as const;
export type DinerRequestStatus = (typeof DINER_REQUEST_STATUSES)[number];

/** One line of a request, as stored. `itemId` and the names are what the SERVER read from its menu at request time (the staff queue shows them); a price is never stored here: the confirm prices from the menu. */
export interface DinerRequestLine {
  readonly itemId: string;
  readonly variantId: string;
  readonly optionValueIds: readonly string[];
  readonly qty: number;
  readonly name: string;
  readonly variantLabel: string | null;
  readonly optionNames: readonly string[];
}

export const dinerOrderRequests = pgTable(
  'diner_order_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    participantId: uuid('participant_id').notNull().references(() => dinerParticipants.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: DINER_REQUEST_KINDS }).notNull(),
    status: text('status', { enum: DINER_REQUEST_STATUSES }).notNull().default('pending'),
    lines: jsonb('lines').$type<DinerRequestLine[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    confirmedLineIds: uuid('confirmed_line_ids').array(),
  },
  (t) => [
    index('diner_order_requests_session_idx').on(t.sessionId, t.createdAt),
    index('diner_order_requests_store_pending_idx').on(t.storeId, t.createdAt).where(sql`${t.status} = 'pending'`),
    index('diner_order_requests_participant_idx').on(t.participantId, t.createdAt),
    check('diner_order_requests_kind_check', sql`${t.kind} in ('addon','refill')`),
    check('diner_order_requests_status_check', sql`${t.status} in ('pending','confirmed','declined','expired')`),
    check('diner_order_requests_lines_check', sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) between 1 and 100`),
    check('diner_order_requests_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
    // NOTE: the decision shape check is written out in migration 0330 (status decides which of decided_by / decided_at / decline_reason / confirmed_line_ids must be set).
    foreignKey({ columns: [t.orgId, t.participantId], foreignColumns: [dinerParticipants.orgId, dinerParticipants.id], name: 'diner_order_requests_participant_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_order_requests_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'diner_order_requests_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.decidedBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_order_requests_decided_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type DinerOrderRequestRow = typeof dinerOrderRequests.$inferSelect;
