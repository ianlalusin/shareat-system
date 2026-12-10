-- 0314 - T-659 S4: the single-use ledger of server-issued face challenge nonces (BOSS ruling H2, 6 Dec 2026).
-- Spec: C:\shareat\659-spec.md ("BOSS rulings, 6 Dec ... fix pass S4"); hand-authored per ADR-012 s5. Journal idx 314: 0313's 1813116707084 + 86400000 = 1813203107084.
--
-- WHY. A face punch may be 'matched' only when it carries a nonce this server issued (signed over terminal, person and passcode), still fresh, and CLAIMED FOR THE FIRST TIME. Claiming is
-- one INSERT against the unique index below: a replayed payload hits the index and the punch is flagged for a manager instead. Only a SHA-256 digest of the nonce is stored (the nonce is a bearer
-- token). Server-only: nothing in the publisher reads this table. The nightly purge deletes rows past a few days (an older nonce can never verify: it is not fresh).
-- The other S4 rulings need no schema: the consent and notice-version tables are S1's (0299), the pending-delete is "delete the object first, the row stays until it is gone" (no table), and the
-- throttle buckets are existing rows of pin_attempt_throttle.
-- GRANTS (ADR-012 s5 4a): SELECT + INSERT (born) and DELETE (the purge). No UPDATE: a claim is never edited.
-- ALSO: UPDATE ("purge_after") on attendance_punch_faces (M5): the nightly purge brings a row's purge_after FORWARD when the retention rule has been shortened. One column, nothing else widened.
-- RLS ENABLE + FORCE and one org_isolation policy through app_current_org().
-- LOCK BUDGET: lock_timeout 5s first; one new table, no existing table touched.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "attendance_face_nonces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"nonce_digest" text NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_face_nonces_digest_check" CHECK ("nonce_digest" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "attendance_face_nonces" ADD CONSTRAINT "attendance_face_nonces_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_face_nonces_org_digest_unique" ON "attendance_face_nonces" ("org_id", "nonce_digest");
--> statement-breakpoint
CREATE INDEX "attendance_face_nonces_claimed_idx" ON "attendance_face_nonces" ("claimed_at");
--> statement-breakpoint
ALTER TABLE "attendance_face_nonces" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "attendance_face_nonces" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "attendance_face_nonces_org_isolation" ON "attendance_face_nonces" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT DELETE ON "attendance_face_nonces" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("purge_after") ON "attendance_punch_faces" TO "shareat_app";
