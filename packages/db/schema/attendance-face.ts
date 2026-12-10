/**
 * T-659 S1 (migration 0299) - face clock-in, server side. Spec: C:\shareat\659-spec.md.
 *
 * Four tables. ⛔ SERVER-ONLY: bible s5.3 says a face template is never mirrored to Firestore or cached on a device, so no publisher, mirror outbox or device
 * snapshot may read `attendance_face_templates` or `attendance_punch_faces` (a test scans `packages/domain/src/sync` for both names).
 * `attendance_credentials` is deliberately NOT the home for faces: its publisher can reach it.
 *
 * NOTE: hand-added in migration 0299 (Drizzle cannot say them): ENABLE + FORCE ROW LEVEL SECURITY and the org-isolation policy on each table; the embedding CHECKs
 * (`cardinality = 1024 and array_ndims = 1`: the on-device model's size, so a model change is a migration); the same-org composite FKs; the column-level UPDATE grants
 * (templates: embedding + revoked_*; punch_faces: review_*, photo_file_id, embedding) and DELETE on punch_faces (the S3 retention purge). Notices are immutable; consents are immutable except revoked_at.
 * A REVOKED template has no embedding (`attendance_face_templates_live_has_embedding_check`): revoking wipes the biometric and keeps only who/when/why.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, numeric, pgTable, real, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { attendancePunches } from './attendance-punches';
import { organizations } from './organizations';
import { persons } from './persons';
import { storedFiles } from './stored-files';
import { stores } from './stores';

/** The embedding length of the on-device model (`@vladmandic/human` description / faceres, S2). The DB CHECK says the same number. */
export const FACE_EMBEDDING_DIM = 1024;

export const FACE_TEMPLATE_SOURCES = ['enrolment', 'auto'] as const;
export type FaceTemplateSource = (typeof FACE_TEMPLATE_SOURCES)[number];
export const FACE_VERDICTS = ['matched', 'flagged', 'no_face', 'override'] as const;
export type FaceVerdict = (typeof FACE_VERDICTS)[number];
export const FACE_REVIEW_OUTCOMES = ['approved', 'rejected'] as const;
export type FaceReviewOutcome = (typeof FACE_REVIEW_OUTCOMES)[number];
export const FACE_CHALLENGE_KINDS = ['blink', 'turn_left', 'turn_right', 'smile'] as const;
export type FaceChallengeKind = (typeof FACE_CHALLENGE_KINDS)[number];
export const FACE_NONCE_SOURCES = ['server', 'terminal'] as const;
export type FaceNonceSource = (typeof FACE_NONCE_SOURCES)[number];
export const CLOCK_MODES = ['scanner', 'face'] as const;
export type ClockMode = (typeof CLOCK_MODES)[number];

/** The privacy notice, one immutable row per version. An admin writes a new version; nothing is edited. */
export const attendanceFaceNotices = pgTable(
  'attendance_face_notices',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    version: integer('version').notNull(),
    body: text('body').notNull(),
    /** NULL = the seeded placeholder (version 1). */
    createdBy: uuid('created_by').references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_face_notices_org_id_unique').on(t.orgId, t.id),
    unique('attendance_face_notices_org_version_unique').on(t.orgId, t.version),
    check('attendance_face_notices_version_check', sql`${t.version} >= 1`),
    check('attendance_face_notices_body_check', sql`length(btrim(${t.body})) between 1 and 8000`),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_notices_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/** This person read notice version N and acknowledged it with their OWN passcode; a manager recorded it at a store. */
export const attendanceFaceConsents = pgTable(
  'attendance_face_consents',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    personId: uuid('person_id').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    noticeId: uuid('notice_id').notNull().references(() => attendanceFaceNotices.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    ackMethod: text('ack_method').notNull(),
    recordedBy: uuid('recorded_by').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set when the person's face data is revoked: a NEW acknowledgement (their own passcode) is then needed before any re-enrolment. */
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    unique('attendance_face_consents_org_id_unique').on(t.orgId, t.id),
    uniqueIndex('attendance_face_consents_person_notice_live_unique').on(t.orgId, t.personId, t.noticeId).where(sql`${t.revokedAt} is null`),
    check('attendance_face_consents_ack_method_check', sql`${t.ackMethod} in ('passcode')`),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_consents_person_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.noticeId], foreignColumns: [attendanceFaceNotices.orgId, attendanceFaceNotices.id], name: 'attendance_face_consents_notice_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'attendance_face_consents_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.recordedBy], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_consents_recorded_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/** ⛔ SERVER-ONLY biometric. One person, store-agnostic. A revoked row carries no embedding. */
export const attendanceFaceTemplates = pgTable(
  'attendance_face_templates',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    personId: uuid('person_id').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    consentId: uuid('consent_id').notNull().references(() => attendanceFaceConsents.id, { onDelete: 'restrict' }),
    source: text('source', { enum: FACE_TEMPLATE_SOURCES }).notNull(),
    quality: numeric('quality', { precision: 5, scale: 4 }).notNull(),
    embedding: real('embedding').array(),
    /** NULL for an 'auto' row (written by the match, not by a person). */
    createdBy: uuid('created_by').references(() => persons.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedBy: uuid('revoked_by').references(() => persons.id, { onDelete: 'restrict' }),
    revokeReason: text('revoke_reason'),
  },
  (t) => [
    unique('attendance_face_templates_org_id_unique').on(t.orgId, t.id),
    // NOTE: attendance_face_templates_person_live_idx (person_id, source, created_at) WHERE revoked_at IS NULL, partial: hand-added in migration 0299.

    check('attendance_face_templates_source_check', sql`${t.source} in ('enrolment','auto')`),
    check('attendance_face_templates_quality_check', sql`${t.quality} >= 0 and ${t.quality} <= 1`),
    check('attendance_face_templates_quality_finite_check', sql`${t.quality} > '-Infinity'::numeric and ${t.quality} < 'Infinity'::numeric`),
    // NOTE: attendance_face_templates_embedding_dim_check, _live_has_embedding_check, _revoke_pair_check, _enrolment_has_author_check: array/boolean CHECKs, hand-added in migration 0299.
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_templates_person_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.consentId], foreignColumns: [attendanceFaceConsents.orgId, attendanceFaceConsents.id], name: 'attendance_face_templates_consent_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_templates_created_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.revokedBy], foreignColumns: [persons.orgId, persons.id], name: 'attendance_face_templates_revoked_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/** One row per face punch. The photo and embedding are deleted with the row at `purge_after` (S3). */
export const attendancePunchFaces = pgTable(
  'attendance_punch_faces',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull().references(() => stores.id, { onDelete: 'restrict' }),
    personId: uuid('person_id').notNull().references(() => persons.id, { onDelete: 'restrict' }),
    punchId: uuid('punch_id').notNull().references(() => attendancePunches.id, { onDelete: 'restrict' }),
    photoFileId: uuid('photo_file_id').references(() => storedFiles.id, { onDelete: 'restrict' }),
    embedding: real('embedding').array(),
    bestScore: numeric('best_score', { precision: 6, scale: 5 }),
    matchedTemplateId: uuid('matched_template_id').references(() => attendanceFaceTemplates.id, { onDelete: 'restrict' }),
    challengeKind: text('challenge_kind', { enum: FACE_CHALLENGE_KINDS }),
    challengeNonce: text('challenge_nonce'),
    nonceSource: text('nonce_source', { enum: FACE_NONCE_SOURCES }),
    challengeStartedAt: timestamp('challenge_started_at', { withTimezone: true }),
    challengeCompletedAt: timestamp('challenge_completed_at', { withTimezone: true }),
    verdict: text('verdict', { enum: FACE_VERDICTS }).notNull(),
    reviewedBy: uuid('reviewed_by').references(() => persons.id, { onDelete: 'restrict' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewOutcome: text('review_outcome', { enum: FACE_REVIEW_OUTCOMES }),
    purgeAfter: date('purge_after').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('attendance_punch_faces_org_id_unique').on(t.orgId, t.id),
    unique('attendance_punch_faces_punch_unique').on(t.orgId, t.punchId),
    index('attendance_punch_faces_store_verdict_idx').on(t.storeId, t.verdict, t.createdAt),
    index('attendance_punch_faces_purge_idx').on(t.purgeAfter),
    check('attendance_punch_faces_verdict_check', sql`${t.verdict} in ('matched','flagged','no_face','override')`),
    check('attendance_punch_faces_review_outcome_check', sql`${t.reviewOutcome} is null or ${t.reviewOutcome} in ('approved','rejected')`),
    check('attendance_punch_faces_challenge_kind_check', sql`${t.challengeKind} is null or ${t.challengeKind} in ('blink','turn_left','turn_right','smile')`),
    check('attendance_punch_faces_nonce_source_check', sql`${t.nonceSource} is null or ${t.nonceSource} in ('server','terminal')`),
    check('attendance_punch_faces_score_check', sql`${t.bestScore} is null or (${t.bestScore} >= -1 and ${t.bestScore} <= 1)`),
    check('attendance_punch_faces_best_score_finite_check', sql`${t.bestScore} > '-Infinity'::numeric and ${t.bestScore} < 'Infinity'::numeric`),
    // NOTE: attendance_punch_faces_embedding_dim_check, _review_trio_check, _matched_has_template_check, _override_has_approver_check: hand-added in migration 0299.
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'attendance_punch_faces_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'attendance_punch_faces_person_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.punchId], foreignColumns: [attendancePunches.orgId, attendancePunches.id], name: 'attendance_punch_faces_punch_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.photoFileId], foreignColumns: [storedFiles.orgId, storedFiles.id], name: 'attendance_punch_faces_photo_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.matchedTemplateId], foreignColumns: [attendanceFaceTemplates.orgId, attendanceFaceTemplates.id], name: 'attendance_punch_faces_template_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.reviewedBy], foreignColumns: [persons.orgId, persons.id], name: 'attendance_punch_faces_reviewed_by_same_org_fk' }).onDelete('restrict'),
  ],
);

/**
 * T-659 S4 (migration 0314, BOSS ruling H2) - the SINGLE-USE ledger of server-issued face challenge nonces. A face punch is 'matched' only when its nonce was signed by this
 * server for this terminal, person and passcode (credentials.ts), was fresh, AND is claimed here for the first time: the claim is one INSERT against the UNIQUE index
 * (org_id, nonce_digest), so a replayed payload cannot claim it a second time. Only a SHA-256 digest of the nonce is kept (the nonce itself is a bearer token); nothing about
 * the face. Rows are useless after a few days (a nonce older than the freshness window never verifies) and are deleted by the nightly purge. Server-only; no publisher reads it.
 * NOTE: ENABLE + FORCE ROW LEVEL SECURITY, the org-isolation policy and the DELETE grant (the purge) are hand-added in migration 0314.
 */
export const attendanceFaceNonces = pgTable(
  'attendance_face_nonces',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    terminalId: uuid('terminal_id').notNull(),
    nonceDigest: text('nonce_digest').notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('attendance_face_nonces_org_digest_unique').on(t.orgId, t.nonceDigest),
    index('attendance_face_nonces_claimed_idx').on(t.claimedAt),
    check('attendance_face_nonces_digest_check', sql`${t.nonceDigest} ~ '^[0-9a-f]{64}$'`),
  ],
);
