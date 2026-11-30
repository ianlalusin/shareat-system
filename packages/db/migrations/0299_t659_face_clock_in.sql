-- 0299 - T-659 S1: face clock-in, the server side (schema, notice + consent, templates, punch faces, clock mode, punch_photo purpose, four business rules).
-- Spec: C:\shareat\659-spec.md (S1); hand-authored per ADR-012 s5. Journal idx 299: 0297's 1811734307084 + 2 x 86400000 = 1811907107084 (0298 is T-660's, reserved).
--
-- WHY. Ian, 29 Nov 2026: staff log in with a 6-digit passcode, then take a selfie after a quick liveness test; goal is to retire the separate fingerprint and card scanner.
-- Bible s5.3 stands: a face template is NEVER mirrored to Firestore or cached on a device, so the MATCH runs on the server (S1). The tablet side is S2, the review list and purge are S3.
--
-- WHAT IT ADDS
--   attendance_face_notices   the privacy notice text, one immutable row per version per org (an admin writes a new version; nothing is edited). Version 1 is a placeholder marked for the privacy officer.
--   attendance_face_consents  one row = this person read notice version N and acknowledged it WITH THEIR OWN PASSCODE (ack_method), recorded at store S by manager M. Required before any template exists.
--   attendance_face_templates one row = one enrolled or auto-added embedding (real[1024], the on-device model's size) for ONE person. Store-agnostic. SERVER-ONLY: no publisher reads it.
--                             A REVOKED row has no embedding (CHECK): revoking wipes the biometric, the row stays as the audit of who revoked what and why. 'auto' rows roll off the same way.
--   attendance_punch_faces    one row per face punch: photo (stored_files), embedding, best score, matched template, challenge facts, verdict, review, purge_after. Deleted by S3's retention purge.
--   store_attendance_config.clock_mode   'scanner' (default) | 'face'. Lipa is switched on a screen, never by a migration. Rows are immutable and superseded; supersede spreads the row, so it carries forward.
--   stored_files purpose 'punch_photo'   widened CHECK (0236 pattern: DROP, ADD NOT VALID, VALIDATE).
--   business_rule_values seed             attendance.face_match_threshold (percent, 60), attendance.face_photo_retention_days (90), attendance.face_auto_templates (5), attendance.face_challenge_seconds (8).
-- GRANTS (ADR-012 s5 4a): notices and consents SELECT + INSERT only (immutable). templates UPDATE (embedding, revoked_*) - no DELETE. punch_faces UPDATE (review_*, photo_file_id, embedding) + DELETE (retention purge).
-- RLS ENABLE + FORCE and one org_isolation policy per table through app_current_org().
-- NO new capability: enrolling and revoking need manage_attendance at the store (the one that enrols cards and fingerprints today).
-- LOCK BUDGET: lock_timeout 5s first; four new tables; one ADD COLUMN with a constant default on a table of a few dozen rows; a CHECK swap on stored_files (NOT VALID, then VALIDATE).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- 1. notices
CREATE TABLE "attendance_face_notices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_face_notices_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "attendance_face_notices_org_version_unique" UNIQUE ("org_id", "version"),
	CONSTRAINT "attendance_face_notices_version_check" CHECK ("version" >= 1),
	CONSTRAINT "attendance_face_notices_body_check" CHECK (length(btrim("body")) BETWEEN 1 AND 8000)
);
--> statement-breakpoint
ALTER TABLE "attendance_face_notices" ADD CONSTRAINT "attendance_face_notices_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_notices" ADD CONSTRAINT "attendance_face_notices_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_notices" ADD CONSTRAINT "attendance_face_notices_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint

-- 2. consents
CREATE TABLE "attendance_face_consents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"notice_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"ack_method" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"acknowledged_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_face_consents_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "attendance_face_consents_person_notice_unique" UNIQUE ("org_id", "person_id", "notice_id"),
	CONSTRAINT "attendance_face_consents_ack_method_check" CHECK ("ack_method" IN ('passcode'))
);
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_notice_id_fk" FOREIGN KEY ("notice_id") REFERENCES "attendance_face_notices" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_recorded_by_persons_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_person_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_notice_same_org_fk" FOREIGN KEY ("org_id", "notice_id") REFERENCES "attendance_face_notices" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ADD CONSTRAINT "attendance_face_consents_recorded_by_same_org_fk" FOREIGN KEY ("org_id", "recorded_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint

-- 3. templates (server-only)
CREATE TABLE "attendance_face_templates" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"consent_id" uuid NOT NULL,
	"source" text NOT NULL,
	"quality" numeric(5, 4) NOT NULL,
	"embedding" real[],
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"revoke_reason" text,
	CONSTRAINT "attendance_face_templates_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "attendance_face_templates_source_check" CHECK ("source" IN ('enrolment', 'auto')),
	CONSTRAINT "attendance_face_templates_quality_check" CHECK ("quality" >= 0 AND "quality" <= 1),
	CONSTRAINT "attendance_face_templates_quality_finite_check" CHECK ("quality" > '-Infinity'::numeric AND "quality" < 'Infinity'::numeric),
	CONSTRAINT "attendance_face_templates_embedding_dim_check" CHECK ("embedding" IS NULL OR (cardinality("embedding") = 1024 AND array_ndims("embedding") = 1)),
	CONSTRAINT "attendance_face_templates_live_has_embedding_check" CHECK (("revoked_at" IS NULL) = ("embedding" IS NOT NULL)),
	CONSTRAINT "attendance_face_templates_revoke_pair_check" CHECK (("revoked_at" IS NULL) = ("revoke_reason" IS NULL) AND ("revoked_by" IS NULL OR "revoked_at" IS NOT NULL)),
	CONSTRAINT "attendance_face_templates_enrolment_has_author_check" CHECK ("source" <> 'enrolment' OR "created_by" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_consent_id_fk" FOREIGN KEY ("consent_id") REFERENCES "attendance_face_consents" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_revoked_by_persons_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_person_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_consent_same_org_fk" FOREIGN KEY ("org_id", "consent_id") REFERENCES "attendance_face_consents" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ADD CONSTRAINT "attendance_face_templates_revoked_by_same_org_fk" FOREIGN KEY ("org_id", "revoked_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "attendance_face_templates_person_live_idx" ON "attendance_face_templates" ("person_id", "source", "created_at") WHERE "revoked_at" IS NULL;
--> statement-breakpoint

-- 4. punch faces
CREATE TABLE "attendance_punch_faces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"punch_id" uuid NOT NULL,
	"photo_file_id" uuid,
	"embedding" real[],
	"best_score" numeric(6, 5),
	"matched_template_id" uuid,
	"challenge_kind" text,
	"challenge_nonce" text,
	"nonce_source" text,
	"challenge_started_at" timestamp with time zone,
	"challenge_completed_at" timestamp with time zone,
	"verdict" text NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_outcome" text,
	"purge_after" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_punch_faces_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "attendance_punch_faces_punch_unique" UNIQUE ("org_id", "punch_id"),
	CONSTRAINT "attendance_punch_faces_verdict_check" CHECK ("verdict" IN ('matched', 'flagged', 'no_face', 'override')),
	CONSTRAINT "attendance_punch_faces_review_outcome_check" CHECK ("review_outcome" IS NULL OR "review_outcome" IN ('approved', 'rejected')),
	CONSTRAINT "attendance_punch_faces_challenge_kind_check" CHECK ("challenge_kind" IS NULL OR "challenge_kind" IN ('blink', 'turn_left', 'turn_right', 'smile')),
	CONSTRAINT "attendance_punch_faces_nonce_source_check" CHECK ("nonce_source" IS NULL OR "nonce_source" IN ('server', 'terminal')),
	CONSTRAINT "attendance_punch_faces_embedding_dim_check" CHECK ("embedding" IS NULL OR (cardinality("embedding") = 1024 AND array_ndims("embedding") = 1)),
	CONSTRAINT "attendance_punch_faces_score_check" CHECK ("best_score" IS NULL OR ("best_score" >= -1 AND "best_score" <= 1)),
	CONSTRAINT "attendance_punch_faces_best_score_finite_check" CHECK ("best_score" > '-Infinity'::numeric AND "best_score" < 'Infinity'::numeric),
	CONSTRAINT "attendance_punch_faces_review_trio_check" CHECK (("reviewed_by" IS NULL) = ("reviewed_at" IS NULL) AND ("reviewed_at" IS NULL) = ("review_outcome" IS NULL)),
	CONSTRAINT "attendance_punch_faces_matched_has_template_check" CHECK ("verdict" <> 'matched' OR ("matched_template_id" IS NOT NULL AND "best_score" IS NOT NULL)),
	CONSTRAINT "attendance_punch_faces_override_has_approver_check" CHECK ("verdict" <> 'override' OR "reviewed_by" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_punch_id_attendance_punches_id_fk" FOREIGN KEY ("punch_id") REFERENCES "attendance_punches" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_photo_file_id_stored_files_id_fk" FOREIGN KEY ("photo_file_id") REFERENCES "stored_files" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_matched_template_id_fk" FOREIGN KEY ("matched_template_id") REFERENCES "attendance_face_templates" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_reviewed_by_persons_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_person_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_punch_same_org_fk" FOREIGN KEY ("org_id", "punch_id") REFERENCES "attendance_punches" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_photo_same_org_fk" FOREIGN KEY ("org_id", "photo_file_id") REFERENCES "stored_files" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_template_same_org_fk" FOREIGN KEY ("org_id", "matched_template_id") REFERENCES "attendance_face_templates" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ADD CONSTRAINT "attendance_punch_faces_reviewed_by_same_org_fk" FOREIGN KEY ("org_id", "reviewed_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "attendance_punch_faces_store_verdict_idx" ON "attendance_punch_faces" ("store_id", "verdict", "created_at");
--> statement-breakpoint
CREATE INDEX "attendance_punch_faces_purge_idx" ON "attendance_punch_faces" ("purge_after");
--> statement-breakpoint

-- 5. RLS on all four
ALTER TABLE "attendance_face_notices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attendance_face_notices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attendance_face_notices_org_isolation" ON "attendance_face_notices" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attendance_face_consents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attendance_face_consents_org_isolation" ON "attendance_face_consents" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attendance_face_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attendance_face_templates_org_isolation" ON "attendance_face_templates" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attendance_punch_faces" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attendance_punch_faces_org_isolation" ON "attendance_punch_faces" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

-- 6. grants
GRANT UPDATE ("embedding", "revoked_at", "revoked_by", "revoke_reason") ON "attendance_face_templates" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("reviewed_by", "reviewed_at", "review_outcome", "photo_file_id", "embedding") ON "attendance_punch_faces" TO "shareat_app";
--> statement-breakpoint
GRANT DELETE ON "attendance_punch_faces" TO "shareat_app";
--> statement-breakpoint

-- 7. clock mode
ALTER TABLE "store_attendance_config" ADD COLUMN "clock_mode" text DEFAULT 'scanner' NOT NULL;
--> statement-breakpoint
ALTER TABLE "store_attendance_config" ADD CONSTRAINT "store_attendance_config_clock_mode_check" CHECK ("clock_mode" IN ('scanner', 'face'));
--> statement-breakpoint

-- 8. the punch photo purpose (10 current values from 0236 + 'punch_photo')
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_purpose_check" CHECK ("purpose" IN ('receipt_photo', 'ar_collection_proof', 'memo_document', 'wastage_dispute', 'onboarding_document', 'staff_photo', 'staff_signature', 'leave_document', 'channel_settlement_file', 'staff_deduction_agreement', 'punch_photo')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stored_files" VALIDATE CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint

-- 9. seeds. Data only: row_security off for the statements (business_rule_values is FORCEd), back on after.
SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'attendance.face_match_threshold', 60::numeric, DATE '2000-01-01', NULL, 'Starting value' FROM "organizations" o;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'attendance.face_photo_retention_days', 90::numeric, DATE '2000-01-01', NULL, 'Starting value' FROM "organizations" o;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'attendance.face_auto_templates', 5::numeric, DATE '2000-01-01', NULL, 'Starting value' FROM "organizations" o;
--> statement-breakpoint
INSERT INTO "business_rule_values" ("org_id", "key", "value", "effective_from", "set_by", "reason")
SELECT o."id", 'attendance.face_challenge_seconds', 8::numeric, DATE '2000-01-01', NULL, 'Starting value' FROM "organizations" o;
--> statement-breakpoint
INSERT INTO "attendance_face_notices" ("org_id", "version", "body", "created_by")
SELECT o."id", 1, 'DRAFT - TO BE REVIEWED BY YOUR PRIVACY OFFICER BEFORE USE. To record your time at work we take a photo of your face each time you clock in, and we keep a small numeric description of your face (not a picture) to check that the person clocking in is you. Photos are kept for a limited number of days and are seen only by managers who review attendance; every time a photo is opened it is recorded. You may refuse. If you do, your manager will approve your clock-in by hand, and nothing is held against you. You can ask at any time for your face data to be deleted.', NULL
FROM "organizations" o;
--> statement-breakpoint
SET LOCAL row_security = on;
