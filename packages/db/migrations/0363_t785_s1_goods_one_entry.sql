-- T-785 S1 / WO-22 (docs/tasks/785-wo-22-goods-one-entry.md), DEF-1089: a delivery may name its bill, so goods typed once are cost once.
--
-- deliveries.supplier_invoice_id is the link: a bill with a linked delivery debits 2120, not cost. Old rows have none, which stays valid.
-- deliveries.request_id is the form's request id (bible 4.2 rule 10): a double tap is one purchase.
-- stock_layers.split_from_layer_id: a bill at another price re-costs a layer; a later un-use returns its quantity at the OLD cost, so it goes
-- into a layer split off the original (same movement rule, one split per reversal movement per layer) and stock still ties to the ledger.
--
-- LOCK BUDGET: lock_timeout 5s first; nullable ADD COLUMNs (metadata only) and indexes/FKs on small tables.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "deliveries" ADD COLUMN "supplier_invoice_id" uuid;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "request_id" uuid;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_supplier_invoice_id_supplier_invoices_id_fk"
	FOREIGN KEY ("supplier_invoice_id") REFERENCES "supplier_invoices"("id") ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_supplier_invoice_id_same_org_fk"
	FOREIGN KEY ("org_id", "supplier_invoice_id") REFERENCES "supplier_invoices"("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_live_bill_key" ON "deliveries" ("supplier_invoice_id")
	WHERE "supplier_invoice_id" IS NOT NULL AND "status" <> 'void';
--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_request_key" ON "deliveries" ("org_id", "request_id") WHERE "request_id" IS NOT NULL;
--> statement-breakpoint

ALTER TABLE "stock_layers" ADD COLUMN "split_from_layer_id" uuid;
--> statement-breakpoint
ALTER TABLE "stock_layers" ADD CONSTRAINT "stock_layers_split_from_layer_id_same_org_fk"
	FOREIGN KEY ("org_id", "split_from_layer_id") REFERENCES "stock_layers"("org_id", "id") ON DELETE RESTRICT;
--> statement-breakpoint
DROP INDEX "stock_layers_movement_key";
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_layers_movement_key" ON "stock_layers" ("movement_id") WHERE "split_from_layer_id" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_layers_split_key" ON "stock_layers" ("movement_id", "split_from_layer_id") WHERE "split_from_layer_id" IS NOT NULL;
--> statement-breakpoint

RESET lock_timeout;
