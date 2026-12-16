-- 0346 - T-735 S2: the nightly v1 drift check covers the ORG-WIDE loyalty members. Spec: docs/tasks/735-v1-nightly-drift-check.md; BOSS ruling 16 Dec 2026. Hand-authored per ADR-012 s5.
-- Journal idx 346; `when` = main's last entry 0342 (1815622307084) + 4 x 86400000 = 1815967907084 (room for 0343-0345, taken by open PRs).
--
-- WHY. A loyalty member belongs to the organisation, not to a store or a day, so a finding about one has no store and no business date. Lipa keeps earning points on v1 until
-- 31 Jan 2027: a member's balance or status that changes in v1 after the replay copied it must show up as an `edited` finding (a new parked member as `added`, a vanished one as `deleted`).
--
-- WHAT IT CHANGES (v1_drift only; no data changes)
--   store_id, business_date   NOT NULL dropped. v1_drift_org_wide_pair_check: both null or both set (a store row always has a date, an org-wide row has neither).
--   open-finding uniqueness   one open finding per v1 path, kept for both shapes with two partial unique indexes:
--                               v1_drift_open_org_kind_path_key   (org_id, kind, v1_path) WHERE cleared_at IS NULL AND store_id IS NOT NULL   (the old index, narrowed)
--                               v1_drift_open_org_wide_key        (org_id, kind, v1_path) WHERE cleared_at IS NULL AND store_id IS NULL       (new)
-- The composite same-org FK on (org_id, store_id) is MATCH SIMPLE: a null store_id is not checked, which is what an org-wide row wants. Table classification and RLS registry are unchanged (same table).
-- LOCK BUDGET: lock_timeout 5s first (as 0272); v1_drift is small (open findings only), so the CHECK is added and validated inline and the two index builds are instant.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "v1_drift" ALTER COLUMN "store_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "v1_drift" ALTER COLUMN "business_date" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "v1_drift" ADD CONSTRAINT "v1_drift_org_wide_pair_check" CHECK (("store_id" IS NULL) = ("business_date" IS NULL));
--> statement-breakpoint
DROP INDEX "v1_drift_open_org_kind_path_key";
--> statement-breakpoint
CREATE UNIQUE INDEX "v1_drift_open_org_kind_path_key" ON "v1_drift" ("org_id", "kind", "v1_path") WHERE "cleared_at" IS NULL AND "store_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "v1_drift_open_org_wide_key" ON "v1_drift" ("org_id", "kind", "v1_path") WHERE "cleared_at" IS NULL AND "store_id" IS NULL;
--> statement-breakpoint
RESET lock_timeout;
