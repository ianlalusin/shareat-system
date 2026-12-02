-- 0307 - T-671 S3: the cash register can print the receipt automatically at payment, or leave it to a "Print receipt" button. Spec: C:\shareat\671-spec.md; hand-authored per ADR-012 s5.
-- Journal idx 307 (reserved), `when` 1812598307084 (the journal guard needs `when` to advance at least as fast as `idx`: 0306 is 1812511907084; +1 day from 0306 = 1812598307084 is the minimum).
--
-- WHY. Ian, 2 Dec 2026, on the v1 audit: "Per-store setting, default like v1 (off)". v1 prints at payment only when the store turns it on
-- (POS lib/receipts/receipt-settings.ts); v2 always printed. The setting lives beside the paper width and the copies, on the cash register (pos_terminals,
-- 0246), so a replaced tablet takes it over and the snapshot hands it to the tablet.
--
-- SHAPE. One NOT NULL boolean column, default false (v1's default), so every existing register reads "off". No CHECK needed. The column UPDATE grant gains it.
-- No new table: the cutover class and the RLS registry entry of pos_terminals are unchanged (0238).
--
-- LOCK BUDGET: lock_timeout 5s; ALTER TABLE ... ADD COLUMN with a constant DEFAULT is a catalogue-only change (no rewrite); the table holds a handful of rows per store.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD COLUMN "auto_print_receipt" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
GRANT UPDATE ("auto_print_receipt") ON "pos_terminals" TO "shareat_app";
