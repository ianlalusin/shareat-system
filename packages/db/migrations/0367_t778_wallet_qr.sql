-- 0367 - T-778 WO-6b: the wallet's QR picture for online orders. Spec: docs/tasks/778-wo-6.md (6b). Hand-authored per ADR-012 s5.
-- Journal idx 367, `when` = 0366's (1817695907084) + 86400000 = 1817782307084.
-- WHAT IT ADDS (additive: the running version keeps working before and after)
--   site_store_settings.wallet_qr_file_id   nullable pointer to a stored file (the bytes stay in the file broker), with a same-org foreign key.
--   stored_files purpose 'site_wallet_qr'   15 values (0361's 14 and this one), the 0299 pattern: DROP, ADD NOT VALID, VALIDATE.
--   GRANT UPDATE (wallet_qr_file_id) to shareat_app (the app already holds SELECT and INSERT on the table).
--   GRANT SELECT (wallet_qr_file_id) to shareat_site, so the order page learns that a picture exists. That role holds nothing on stored_files, so never the path.
-- LOCK BUDGET: lock_timeout 5s first; a nullable column (metadata only) on a small table, a foreign key added NOT VALID then validated, a CHECK swap on stored_files.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "site_store_settings" ADD COLUMN "wallet_qr_file_id" uuid;
--> statement-breakpoint
ALTER TABLE "site_store_settings" ADD CONSTRAINT "site_store_settings_wallet_qr_file_id_stored_files_id_fk" FOREIGN KEY ("wallet_qr_file_id") REFERENCES "stored_files" ("id") ON DELETE RESTRICT NOT VALID;
--> statement-breakpoint
ALTER TABLE "site_store_settings" VALIDATE CONSTRAINT "site_store_settings_wallet_qr_file_id_stored_files_id_fk";
--> statement-breakpoint
ALTER TABLE "site_store_settings" ADD CONSTRAINT "site_store_settings_wallet_qr_file_same_org_fk" FOREIGN KEY ("org_id", "wallet_qr_file_id") REFERENCES "stored_files" ("org_id", "id") ON DELETE RESTRICT NOT VALID;
--> statement-breakpoint
ALTER TABLE "site_store_settings" VALIDATE CONSTRAINT "site_store_settings_wallet_qr_file_same_org_fk";
--> statement-breakpoint

ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_purpose_check" CHECK ("purpose" IN (
	'receipt_photo', 'ar_collection_proof', 'memo_document', 'wastage_dispute', 'onboarding_document',
	'staff_photo', 'staff_signature', 'leave_document', 'channel_settlement_file', 'staff_deduction_agreement',
	'punch_photo', 'diner_banner', 'menu_item_photo', 'checklist_photo', 'site_wallet_qr'
)) NOT VALID;
--> statement-breakpoint
ALTER TABLE "stored_files" VALIDATE CONSTRAINT "stored_files_purpose_check";
--> statement-breakpoint

GRANT UPDATE ("wallet_qr_file_id") ON "site_store_settings" TO "shareat_app";
--> statement-breakpoint
GRANT SELECT ("wallet_qr_file_id") ON "site_store_settings" TO "shareat_site";
--> statement-breakpoint

RESET lock_timeout;
