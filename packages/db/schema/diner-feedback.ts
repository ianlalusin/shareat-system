/**
 * T-731 (migration 0327) - what a diner told us about a table visit: one row per DEVICE per visit. docs/tasks/731-diner-feedback.md.
 *
 * One feedback per device per table visit: the partial unique index `diner_feedback_one_per_device_key` (session_id, participant_id) WHERE participant_id IS NOT NULL. Another phone at the same table
 * has its own participant row and may send its own. The diner's device hash is never stored here, only the participant id; the lobby purge job NULLs `participant_id` when it purges that participant.
 * `alert` is decided at insert time by the business rule `customer.feedback_alert_max_stars` (a low rating a manager should hear about); `alert_acknowledged_by/at` close it. `manila_day` is the Manila business
 * day the feedback was filed on (v1 filed by day).
 *
 * Same-org twins from birth (T-398): the store and persons by (org_id, x); the session by the store-scoped (store_id, id); the participant by (session_id, id).
 *
 * NOTE: hand-added in migration 0327 - ENABLE + FORCE RLS and the org policy, the RESTRICTIVE insert policy for shareat_diner, the partial unique index and the alert index below, the shape CHECKs, the
 * grants (pinned by packages/db/tests/integration/t721-diner-role.test.ts and t731-diner-feedback-db.test.ts).
 */
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { dinerParticipants } from './diner-join';
import { organizations } from './organizations';
import { persons } from './persons';
import { tableSessions } from './pos-v2';
import { stores } from './stores';

export const dinerFeedback = pgTable(
  'diner_feedback',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    /** Composite FK (session_id, participant_id) -> diner_participants (hand-added in 0327); NULL once the participant is purged. */
    participantId: uuid('participant_id'),
    rating: integer('rating').notNull(),
    suggestion: text('suggestion'),
    name: text('name'),
    /** True when the rating was at or under the alert rule at the time: the manager is told on the POS until it is acknowledged. */
    alert: boolean('alert').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The Manila business day it was filed on (database default). */
    manilaDay: date('manila_day').notNull().default(sql`((now() at time zone 'Asia/Manila')::date)`),
    alertAcknowledgedBy: uuid('alert_acknowledged_by'),
    alertAcknowledgedAt: timestamp('alert_acknowledged_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('diner_feedback_one_per_device_key').on(t.sessionId, t.participantId).where(sql`${t.participantId} is not null`),
    index('diner_feedback_store_day_idx').on(t.storeId, t.manilaDay),
    index('diner_feedback_open_alert_idx').on(t.storeId, t.createdAt).where(sql`${t.alert} and ${t.alertAcknowledgedAt} is null`),
    check('diner_feedback_rating_check', sql`${t.rating} between 1 and 5`),
    check('diner_feedback_suggestion_check', sql`${t.suggestion} is null or (char_length(${t.suggestion}) between 1 and 1000)`),
    check('diner_feedback_name_check', sql`${t.name} is null or (char_length(${t.name}) between 1 and 80)`),
    check('diner_feedback_ack_shape_check', sql`(${t.alertAcknowledgedAt} is null) = (${t.alertAcknowledgedBy} is null)`),
    check('diner_feedback_ack_alert_check', sql`${t.alertAcknowledgedAt} is null or ${t.alert}`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_feedback_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'diner_feedback_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.sessionId, t.participantId], foreignColumns: [dinerParticipants.sessionId, dinerParticipants.id], name: 'diner_feedback_participant_same_session_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.alertAcknowledgedBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_feedback_ack_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type DinerFeedbackRow = typeof dinerFeedback.$inferSelect;
