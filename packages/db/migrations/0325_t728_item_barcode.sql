-- 0325 - T-728 (slice S2): the maker's barcode on an item. Spec: docs/tasks/728-items-code-barcode-quick-category.md. Hand-authored per ADR-012 s5.
-- Journal idx 325 (0324 is T-727); `when` = 0324's (1814067107084) + 1 x 86400000 = 1814153507084.
-- NUMBER MAY BE RENUMBERED AT MERGE if another lane claims 0325 first.
--
-- WHAT IT ADDS
--   items.barcode                  text NULL. The MAKER's barcode (EAN/UPC on a pack, or any code a supplier prints). Optional, at most one per item. NOT our own item code
--                                  (CHWN-001): that is what our printed QR labels encode. Scanners type it as keyboard input, so the item search can find it.
--   items_barcode_shape_check      NULL, or 4-64 letters, digits, dots or dashes (no spaces: a scanner never types one).
--   items_org_barcode_key          UNIQUE (org_id, upper(barcode)) WHERE barcode IS NOT NULL: one barcode names one item per org, ignoring case. The domain checks first and
--                                  names the other item in words; this index is the backstop for a race.
-- GRANTS (ADR-012 s5 4a): none. `items` is not a new table, and the app already UPDATEs it.
-- RLS: unchanged (items already has its org policy).
-- LOCK BUDGET: lock_timeout 5s first; ADD COLUMN with no default is metadata only; the CHECK and the partial unique index scan a table of a few thousand rows, and the column is
--   NULL on every existing row, so neither can fail on existing data.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "items" ADD COLUMN "barcode" text;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_barcode_shape_check" CHECK ("barcode" IS NULL OR "barcode" ~ '^[0-9A-Za-z.-]{4,64}$');
--> statement-breakpoint
CREATE UNIQUE INDEX "items_org_barcode_key" ON "items" ("org_id", upper("barcode")) WHERE "barcode" IS NOT NULL;
