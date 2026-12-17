-- 0349 - T-741 slice S3: the company reason lists get a table (and an ERP screen, /settings/reasons). Spec: C:\shareat\741-spec.md "S3". Hand-authored per ADR-012 s5.
-- Journal idx 349; `when` = 0348's (1816140707084) + 86400000 = 1816227107084. The spec said 0350; S2 (0349 in the spec) is not built yet, so this takes the next free number. Renumber at merge if another migration lands first.
--
-- WHY. The POS held six reason lists as code constants (cancel a line, void a table, kitchen cancel, unlock heads, decline a birthday song, reject a discount claim). Ian's rule: a business value needs a DB value, an ERP screen,
-- a capability and an audit row. The capability is the existing manage_business_rules; the audit rows are reason_option.created / reason_option.updated.
--
-- WHAT IT ADDS
--   reason_options   one row per reason: (org_id, kind, label, sort_order, active). kind is one of the six lists. "Other" is NOT a row: it stays a UI constant, appended for the four typed kinds only.
--                    Per org. No DELETE (a reason is switched off, never removed). created_by / updated_by are NULL only on the seed rows.
--   reason_options_org_kind_label_unique   one label per list per company, ignoring case and outer spaces (expression index: hand-added, Drizzle cannot say it).
-- SEED. Every organization gets today's six lists in today's order (sort_order 10, 20, 30 ...), read from apps/erp/src/app/pos/_orders/payloads.ts, _lobby/birthday.ts and _lobby/claims.ts.
-- GRANTS (ADR-012 s5 4a). shareat_app: SELECT, INSERT and UPDATE (label, sort_order, active, updated_by, updated_at) only. No DELETE. No lobby or diner grant: a diner reads a claim reject sentence only as stored on the claim.
-- RLS: ENABLE + FORCE, policy reason_options_org_isolation through app_current_org() with a WITH CHECK.
-- LOCK BUDGET: lock_timeout 5s first; one new empty table, then the seed insert (a few dozen rows per org).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE "reason_options" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reason_options_org_id_id_unique" UNIQUE ("org_id", "id"),
	CONSTRAINT "reason_options_kind_check" CHECK ("kind" IN ('line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock', 'birthday_decline', 'claim_reject')),
	CONSTRAINT "reason_options_label_check" CHECK (btrim("label") <> '' AND char_length("label") <= 80),
	CONSTRAINT "reason_options_sort_order_check" CHECK ("sort_order" BETWEEN 0 AND 999)
);
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "organizations" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_created_by_persons_id_fk" FOREIGN KEY ("created_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_created_by_same_org_fk" FOREIGN KEY ("org_id", "created_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_updated_by_persons_id_fk" FOREIGN KEY ("updated_by") REFERENCES "persons" ("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "reason_options" ADD CONSTRAINT "reason_options_updated_by_same_org_fk" FOREIGN KEY ("org_id", "updated_by") REFERENCES "persons" ("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "reason_options_org_kind_label_unique" ON "reason_options" ("org_id", "kind", lower(btrim("label")));
--> statement-breakpoint
CREATE INDEX "reason_options_org_kind_order_idx" ON "reason_options" ("org_id", "kind", "sort_order");
--> statement-breakpoint

ALTER TABLE "reason_options" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reason_options" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "reason_options_org_isolation" ON "reason_options" FOR ALL USING ("org_id" = app_current_org()) WITH CHECK ("org_id" = app_current_org());
--> statement-breakpoint

REVOKE ALL ON "reason_options" FROM "shareat_app";
--> statement-breakpoint
GRANT SELECT, INSERT ON "reason_options" TO "shareat_app";
--> statement-breakpoint
GRANT UPDATE ("label", "sort_order", "active", "updated_by", "updated_at") ON "reason_options" TO "shareat_app";
--> statement-breakpoint

SET LOCAL row_security = off;
--> statement-breakpoint
INSERT INTO "reason_options" ("org_id", "kind", "label", "sort_order")
SELECT o."id", s."kind", s."label", s."sort_order"
FROM "organizations" o
CROSS JOIN (VALUES
	('line_cancel', 'Wrong item', 10),
	('line_cancel', 'Customer changed mind', 20),
	('line_cancel', 'Duplicate', 30),
	('table_void', 'Customer left', 10),
	('table_void', 'Wrong table', 20),
	('table_void', 'Test', 30),
	('kitchen_cancel', 'Out of stock', 10),
	('kitchen_cancel', 'Customer request', 20),
	('kitchen_cancel', 'Wrong order', 30),
	('heads_unlock', 'Server is busy', 10),
	('heads_unlock', 'Server cannot count', 20),
	('heads_unlock', 'Count already agreed', 30),
	('birthday_decline', 'Too busy right now', 10),
	('birthday_decline', 'Not available today', 20),
	('birthday_decline', 'We cannot play it at this time', 30),
	('claim_reject', 'We could not see your ID card. Please show it to the cashier.', 10),
	('claim_reject', 'The ID number did not match the card.', 20),
	('claim_reject', 'This card cannot be used for the discount.', 30),
	('claim_reject', 'This card was already used for this table.', 40)
) AS s ("kind", "label", "sort_order");
--> statement-breakpoint
SET LOCAL row_security = on;
--> statement-breakpoint
RESET lock_timeout;
