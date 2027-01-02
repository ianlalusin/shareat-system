-- 0378 - T-805 slice 1: each cash register can print the table's QR slip by itself when a table starts. Spec: docs/tasks/805-auto-print-table-qr.md; hand-authored per ADR-012 s5.
--
-- WHY. Ian, 1 Jan 2027: "add a settings for printer to auto print. after every session start it must print the customer qr like v1". v1 always prints it, so the default is on.
--
-- SHAPE. One NOT NULL boolean column, default true, beside auto_print_receipt (0307). The column UPDATE grant gains it. No new table: the cutover class
-- and the RLS registry entry of pos_terminals are unchanged.
--
-- LOCK BUDGET: lock_timeout 5s; ADD COLUMN with a constant DEFAULT is a catalogue-only change; the table holds a handful of rows per store.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD COLUMN "auto_print_table_code" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
GRANT UPDATE ("auto_print_table_code") ON "pos_terminals" TO "shareat_app";
