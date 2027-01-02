-- T-808 (docs/tasks/808-budget-block.md section 2 S1): a cap can be set to refuse an expense that goes over it.
-- Off for every cap that already exists (warn only, as before). Blocking judges a calendar month, so only a
-- one-month or Monthly cap may carry it. No new table: expense_budgets already has its grants and policies.
ALTER TABLE "expense_budgets" ADD COLUMN "block_over" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "expense_budgets" ADD CONSTRAINT "expense_budgets_block_over_interval_check"
	CHECK (not "block_over" or "reissue_interval" is null or "reissue_interval" = 'monthly');
