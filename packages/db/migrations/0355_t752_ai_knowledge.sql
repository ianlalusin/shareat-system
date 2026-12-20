-- 0355 - T-752: company manuals as a private source for Ask ERP. ADR-014 s4.4 ("the brain = ai_knowledge"); hand-authored per ADR-012 s5.
-- Journal idx 355 (origin/main's head is 0354_t766_s1_tablet_link); "when" = 0354's + 86400000 x 1 (one day per index). Renumbered from 0354 at the merge over main.
--
-- WHAT IT ADDS
--   ai_knowledge   one row per private document the owner pastes in (a manual). title (1..120), audience (everyone | manager | owner), body (1..100,000 characters, text IN POSTGRES: it is never in git
--                  and never in file storage), status draft -> approved -> retired, who and when for each step, and replaces_id (the document a new draft replaces, same table, same organisation). KEEP.
--   Rules the database enforces itself:
--     * approved needs an approver and a time; retired needs both too; a draft carries none of them (CHECKs);
--     * an approved or retired row's title, audience, body (and who wrote it, and what it replaces) NEVER change (trigger ai_knowledge_guard), and the status only moves forward:
--       draft -> approved -> retired. A correction is a NEW row that retires the old one (ADR-014 s4.4).
-- GRANTS (ADR-012 s5 4a): SELECT + INSERT by default; UPDATE on the columns a draft edit and an approve or retire touch, no DELETE (a document is retired, never deleted). RLS ENABLE + FORCE and one org_isolation policy
-- through app_current_org(). LOCK BUDGET: lock_timeout 5s first; one new table, nothing existing is altered.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "ai_knowledge" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"audience" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"retired_by" uuid,
	"retired_at" timestamp with time zone,
	"replaces_id" uuid,
	CONSTRAINT "ai_knowledge_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "ai_knowledge_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
	CONSTRAINT "ai_knowledge_body_check" CHECK (char_length("body") BETWEEN 1 AND 100000),
	CONSTRAINT "ai_knowledge_audience_check" CHECK ("audience" IN ('everyone', 'manager', 'owner')),
	CONSTRAINT "ai_knowledge_status_check" CHECK ("status" IN ('draft', 'approved', 'retired')),
	CONSTRAINT "ai_knowledge_approved_needs_approver_check" CHECK ("status" = 'draft' OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL)),
	CONSTRAINT "ai_knowledge_retired_needs_retirer_check" CHECK ("status" <> 'retired' OR ("retired_by" IS NOT NULL AND "retired_at" IS NOT NULL)),
	CONSTRAINT "ai_knowledge_draft_is_clean_check" CHECK ("status" <> 'draft' OR ("approved_by" IS NULL AND "approved_at" IS NULL AND "retired_by" IS NULL AND "retired_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_approved_by_persons_id_fk" FOREIGN KEY ("approved_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_retired_by_persons_id_fk" FOREIGN KEY ("retired_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_approved_by_same_org_fk" FOREIGN KEY ("org_id", "approved_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_retired_by_same_org_fk" FOREIGN KEY ("org_id", "retired_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ADD CONSTRAINT "ai_knowledge_replaces_same_org_fk" FOREIGN KEY ("org_id", "replaces_id") REFERENCES "ai_knowledge" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "ai_knowledge_org_status_idx" ON "ai_knowledge" ("org_id", "status");
--> statement-breakpoint
ALTER TABLE "ai_knowledge" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_knowledge" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "ai_knowledge_org_isolation" ON "ai_knowledge" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT UPDATE ("title", "audience", "body", "status", "approved_by", "approved_at", "retired_by", "retired_at") ON "ai_knowledge" TO "shareat_app";
--> statement-breakpoint
-- The immutability rule (ADR-014 s4.4): once a row is approved (or retired) its words and its audience never change, and the status only moves forward. Fires for every role, not only the app's.
CREATE OR REPLACE FUNCTION "ai_knowledge_guard"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF OLD."status" <> 'draft' THEN
		IF NEW."title" IS DISTINCT FROM OLD."title" OR NEW."audience" IS DISTINCT FROM OLD."audience" OR NEW."body" IS DISTINCT FROM OLD."body"
			OR NEW."org_id" IS DISTINCT FROM OLD."org_id" OR NEW."created_by" IS DISTINCT FROM OLD."created_by" OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
			OR NEW."replaces_id" IS DISTINCT FROM OLD."replaces_id" THEN
			RAISE EXCEPTION 'ai_knowledge: an approved document is never edited; replace it with a new one' USING ERRCODE = '23514';
		END IF;
	END IF;
	IF OLD."status" = 'retired' THEN
		RAISE EXCEPTION 'ai_knowledge: a retired document is final' USING ERRCODE = '23514';
	END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT ((OLD."status" = 'draft' AND NEW."status" = 'approved') OR (OLD."status" = 'approved' AND NEW."status" = 'retired')) THEN
		RAISE EXCEPTION 'ai_knowledge: a document goes draft, approved, retired and no other way (% to %)', OLD."status", NEW."status" USING ERRCODE = '23514';
	END IF;
	IF OLD."status" = 'approved' AND (NEW."approved_by" IS DISTINCT FROM OLD."approved_by" OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at") THEN
		RAISE EXCEPTION 'ai_knowledge: who approved a document and when never change' USING ERRCODE = '23514';
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ai_knowledge_guard" BEFORE UPDATE ON "ai_knowledge" FOR EACH ROW EXECUTE FUNCTION "ai_knowledge_guard"();
--> statement-breakpoint
-- A history guard (T-354 registry): it must keep firing under session_replication_role = replica, so it is ENABLE ALWAYS.
ALTER TABLE "ai_knowledge" ENABLE ALWAYS TRIGGER "ai_knowledge_guard";
