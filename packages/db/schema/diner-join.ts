/**
 * T-721 (migration 0323) - the diner app's table join: the live code of an open dine-in table and the phones that joined it.
 * docs/tasks/721-diner-table-join.md.
 *
 * `diner_join_codes`: one row per issued code. A code is LIVE while `ended_at` is null; the database holds "one live code per session" and "one live
 * (org, code)". `version` counts the session's re-issues (1, 2, ...): the QR carries it, so an old slip stops working the moment a newer one is issued.
 * `diner_participants`: one row per DEVICE that joined (an HMAC of the device cookie, never the cookie). A diner has no person row. `join_version` is
 * the code version the device joined under; a re-issue revokes every participant of an older version. `device_hash` and `ip_hash` are nulled 24 h after
 * the table closes (privacy); the row stays for counts.
 *
 * Same-org twins from birth (T-398): the store and the persons by (org_id, x); the session and the pairing by the store-scoped (store_id, id) composite.
 *
 * NOTE: hand-added in migration 0323 - ENABLE + FORCE RLS and the org policies, the partial unique indexes diner_join_codes_live_code_key (org_id, code) and
 * diner_join_codes_live_session_key (session_id) WHERE ended_at IS NULL, diner_participants_live_device_key (session_id, device_hash) WHERE revoked_at IS NULL,
 * the shape CHECKs, the grants and the NOLOGIN role shareat_diner with ITS grants (pinned by packages/db/tests/integration/t721-diner-role.test.ts).
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations';
import { persons } from './persons';
import { posTabletPairings } from './pos-tablet-pairings';
import { tableSessions } from './pos-v2';
import { stores } from './stores';

export const DINER_CODE_END_REASONS = ['reissued', 'session_closed', 'expired', 'cleared'] as const;
export type DinerCodeEndReason = (typeof DINER_CODE_END_REASONS)[number];

export const dinerJoinCodes = pgTable(
  'diner_join_codes',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    /** Six characters from the code alphabet (domain: DINER_CODE_ALPHABET). */
    code: text('code').notNull(),
    version: integer('version').notNull(),
    issuedBy: uuid('issued_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    /** Composite FK (store_id, issued_on_pairing_id) -> pos_tablet_pairings; null when issued from a phone browser or by the lobby hand-off. */
    issuedOnPairingId: uuid('issued_on_pairing_id'),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason', { enum: DINER_CODE_END_REASONS }),
  },
  (t) => [
    // NOTE: hand-added in migration 0323 - the same two as the builder says here, kept in the SQL as the source of truth.
    uniqueIndex('diner_join_codes_live_code_key').on(t.orgId, t.code).where(sql`${t.endedAt} is null`),
    uniqueIndex('diner_join_codes_live_session_key').on(t.sessionId).where(sql`${t.endedAt} is null`),
    uniqueIndex('diner_join_codes_session_version_key').on(t.sessionId, t.version),
    index('diner_join_codes_store_live_idx').on(t.storeId, t.expiresAt).where(sql`${t.endedAt} is null`),
    check('diner_join_codes_code_check', sql`${t.code} ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'`),
    check('diner_join_codes_version_check', sql`${t.version} >= 1`),
    check('diner_join_codes_expiry_check', sql`${t.expiresAt} > ${t.issuedAt}`),
    check('diner_join_codes_end_shape_check', sql`(${t.endedAt} is null) = (${t.endReason} is null)`),
    check('diner_join_codes_end_reason_check', sql`${t.endReason} is null or ${t.endReason} in ('reissued','session_closed','expired','cleared')`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_join_codes_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'diner_join_codes_session_same_store_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.issuedBy], foreignColumns: [persons.orgId, persons.id], name: 'diner_join_codes_issued_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.issuedOnPairingId], foreignColumns: [posTabletPairings.storeId, posTabletPairings.id], name: 'diner_join_codes_pairing_same_store_fk' }).onDelete('restrict'),
  ],
);

export const dinerParticipants = pgTable(
  'diner_participants',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    /** Composite FK (store_id, session_id) -> table_sessions, below. */
    sessionId: uuid('session_id').notNull(),
    joinVersion: integer('join_version').notNull(),
    /** HMAC of the device cookie; null once purged. */
    deviceHash: text('device_hash'),
    ipHash: text('ip_hash'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    purgedAt: timestamp('purged_at', { withTimezone: true }),
  },
  (t) => [
    unique('diner_participants_org_id_id_unique').on(t.orgId, t.id),
    uniqueIndex('diner_participants_live_device_key').on(t.sessionId, t.deviceHash).where(sql`${t.revokedAt} is null`),
    index('diner_participants_session_idx').on(t.sessionId),
    // T-731 (migration 0331): lets diner_feedback carry a same-session composite FK to the participant.
    unique('diner_participants_session_id_id_unique').on(t.sessionId, t.id),
    check('diner_participants_version_check', sql`${t.joinVersion} >= 1`),
    check('diner_participants_purge_shape_check', sql`${t.purgedAt} is null or (${t.deviceHash} is null and ${t.ipHash} is null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'diner_participants_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.storeId, t.sessionId], foreignColumns: [tableSessions.storeId, tableSessions.id], name: 'diner_participants_session_same_store_fk' }).onDelete('restrict'),
  ],
);

export type DinerJoinCodeRow = typeof dinerJoinCodes.$inferSelect;
export type DinerParticipantRow = typeof dinerParticipants.$inferSelect;
