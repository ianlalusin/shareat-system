/**
 * T-733 (migration 0332) - what a table asks of STAFF that is not an order: "Call staff" and "Add griller". docs/tasks/733-diner-status-bill-requests.md.
 *
 * kind `call_staff` (optional reason: water | utensils | other): open -> acknowledged by a server or cashier. A table holds at most ONE open call (partial unique index).
 * kind `griller`: open -> confirmed (the POS GrillerConfirm added the griller charge; `charge_id` names it) or declined (with a reason the phone shows).
 * kind `bill_request` (T-738 S3, migration 0347): the table asks for its bill. open -> cancelled (the diner took it back), paid (the sale completed), or closed (staff closed it by hand with `closed_reason`,
 * or the table was voided). A table holds at most ONE open bill request (partial unique index).
 * `id` is the phone's clientRequestId. A diner reads its own table's rows and writes its own participant's, as open; it never writes a decision.
 *
 * NOTE: hand-added in migration 0332 - ENABLE + FORCE RLS, the org policy and the two RESTRICTIVE diner policies, the partial unique index diner_service_requests_one_open_call_key,
 * the shape CHECKs (kind, status, kind-with-status, reason, the decision shape), the SECURITY DEFINER state_version trigger, the six diner views and the grants.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { dinerParticipants } from './diner-join';
import { organizations } from './organizations';
import { persons } from './persons';
import { tableSessionCharges, tableSessions } from './pos-v2';
import { stores } from './stores';

export const DINER_SERVICE_KINDS = ['call_staff', 'griller', 'bill_request'] as const;
export type DinerServiceKind = (typeof DINER_SERVICE_KINDS)[number];
export const DINER_SERVICE_STATUSES = ['open', 'acknowledged', 'confirmed', 'declined', 'cancelled', 'paid', 'closed'] as const;
export type DinerServiceStatus = (typeof DINER_SERVICE_STATUSES)[number];
export const DINER_CALL_REASONS = ['water', 'utensils', 'other'] as const;
export type DinerCallReason = (typeof DINER_CALL_REASONS)[number];

export const dinerServiceRequests = pgTable(
  'diner_service_requests',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    participantId: uuid('participant_id').notNull().references(() => dinerParticipants.id, { onDelete: 'restrict' }),
    kind: text('kind', { enum: DINER_SERVICE_KINDS }).notNull(),
    reason: text('reason', { enum: DINER_CALL_REASONS }),
    status: text('status', { enum: DINER_SERVICE_STATUSES }).notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    handledBy: uuid('handled_by'),
    handledAt: timestamp('handled_at', { withTimezone: true }),
    declineReason: text('decline_reason'),
    /** A confirmed griller: the table_session_charges row the confirm wrote. */
    chargeId: uuid('charge_id'),
    /** T-738 S3: why staff closed a bill request by hand, or what closed it ('table voided'). Null otherwise. */
    closedReason: text('closed_reason'),
  },
  (t) => [
    uniqueIndex('diner_service_requests_one_open_call_key').on(t.sessionId).where(sql`${t.kind} = 'call_staff' and ${t.status} = 'open'`),
    // NOTE: diner_service_requests_one_open_bill_key, a partial UNIQUE (session_id) WHERE kind = 'bill_request' AND status = 'open' - hand-added in migration 0347.
    index('diner_service_requests_session_idx').on(t.sessionId, t.createdAt),
    index('diner_service_requests_store_open_idx').on(t.storeId, t.createdAt).where(sql`${t.status} = 'open'`),
    index('diner_service_requests_participant_idx').on(t.participantId, t.createdAt),
    check('diner_service_requests_kind_check', sql`${t.kind} in ('call_staff','griller','bill_request')`),
    check('diner_service_requests_status_check', sql`${t.status} in ('open','acknowledged','confirmed','declined','cancelled','paid','closed')`),
    // NOTE: the reason, kind-with-status and decision-shape CHECKs are written out in migration 0332 and rewritten in 0347.
    foreignKey({ columns: [t.orgId, t.participantId], foreignColumns: [dinerParticipants.orgId, dinerParticipants.id], name: 'diner_service_requests_participant_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_service_requests_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'diner_service_requests_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.handledBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_service_requests_handled_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.chargeId], foreignColumns: [tableSessionCharges.orgId, tableSessionCharges.id], name: 'diner_service_requests_charge_same_org_fk' }).onDelete('restrict'),
  ],
);

export type DinerServiceRequestRow = typeof dinerServiceRequests.$inferSelect;
