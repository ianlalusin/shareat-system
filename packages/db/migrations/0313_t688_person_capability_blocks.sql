-- 0313 - T-688: block ONE permission for ONE person (wins over their position / role / grants). Spec: C:\shareat\688-spec.md; hand-authored per ADR-012 s5.
-- Journal idx 315 (0311-0314 are reserved: T-678, T-679, T-681 S3, T-659 S3): "when" = 0310's 1812857507084 + 5 * 86400000 = 1813289507084 (the grid).
--
-- WHY. Ian, 5 Dec 2026: "say i gave permission a to all cashier then later i decided staff a shall not have it i can untick to staff 1 but every other staff is unaffected".
-- Position defaults materialise a person_grants row per holder, and authorize() is "matrix OR any grant": unticking on one profile cannot remove it and reconcilePositionGrants would re-grant it. No deny existed.
--
-- WHAT IT ADDS
--   person_capability_blocks   one ACTIVE row = this person may not use this capability (at this store for a store-scoped one; store_id NULL for an org-scoped one). authorize() denies on it before the
--                              role/grant OR. reason >= 8 chars once trimmed. lifted_at / lifted_by / lift_reason are set together (CHECK) when it is lifted; the row stays.
--                              PARTIAL UNIQUE INDEX: one active block per (person, capability, store-or-org), the org case COALESCEd to the nil uuid.
--                              KEEP at cutover (access configuration, like person_grants).
-- GRANTS (ADR-012 s5 4a): UPDATE (lifted_by, lifted_at, lift_reason) only; NO DELETE. RLS ENABLE + FORCE and one org_isolation policy through app_current_org().
-- NO new capability: blocking and unblocking need grant_capability (the word that already grants). NO backfill. Nothing existing is altered.
-- LOCK BUDGET: lock_timeout 5s first; one new table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "person_capability_blocks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"store_id" uuid,
	"reason" text NOT NULL,
	"blocked_by" uuid NOT NULL,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by" uuid,
	"lifted_at" timestamp with time zone,
	"lift_reason" text,
	CONSTRAINT "person_capability_blocks_org_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "person_capability_blocks_reason_check" CHECK (char_length(btrim("reason")) >= 8),
	CONSTRAINT "person_capability_blocks_lift_check" CHECK (("lifted_at" IS NULL AND "lifted_by" IS NULL AND "lift_reason" IS NULL) OR ("lifted_at" IS NOT NULL AND "lifted_by" IS NOT NULL AND "lift_reason" IS NOT NULL AND btrim("lift_reason") <> ''))
);
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "stores" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_blocked_by_persons_id_fk" FOREIGN KEY ("blocked_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_lifted_by_persons_id_fk" FOREIGN KEY ("lifted_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_person_same_org_fk" FOREIGN KEY ("org_id", "person_id") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_store_same_org_fk" FOREIGN KEY ("org_id", "store_id") REFERENCES "stores" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_blocked_by_same_org_fk" FOREIGN KEY ("org_id", "blocked_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ADD CONSTRAINT "person_capability_blocks_lifted_by_same_org_fk" FOREIGN KEY ("org_id", "lifted_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX "person_capability_blocks_person_idx" ON "person_capability_blocks" ("person_id");
--> statement-breakpoint
CREATE INDEX "person_capability_blocks_store_idx" ON "person_capability_blocks" ("store_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "person_capability_blocks_active_unique" ON "person_capability_blocks" ("person_id", "capability", COALESCE("store_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "lifted_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "person_capability_blocks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "person_capability_blocks_org_isolation" ON "person_capability_blocks" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint
GRANT UPDATE ("lifted_by", "lifted_at", "lift_reason") ON "person_capability_blocks" TO "shareat_app";
