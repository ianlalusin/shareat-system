# T-808 - a budget can refuse an expense that goes over it

Ian, 1 Jan 2027: in v1 only employee food has a budget, and v1 refuses an expense over it; v2 only warns. Asked whether v2 should refuse: **"block over budget"**.
This replaces, for a cap that is set to block, the T-215 / T-175 rule "a cap only warns". Ian makes "Employee Food" a category of its own and caps it; nothing here adds sub-category budgets.

**Status:** spec, 1 Jan 2027 (BOSS). Migration **0377**. Builder: Sonnet. Auditor: Sonnet (money, schema). Read first: docs/tasks/215-expense-budgets.md.

## 1. Rules (BOSS)
1. Each cap has a switch **"Block when over"**. On for a new cap (the form), off for caps that already exist. Off = warn only, as today.
2. **Saving or changing a draft** is refused when: posted + other drafts of that store, category and month + this expense > cap. Exactly at the cap is allowed.
   An edit is judged only when its category, month or a higher total changes; fixing the text or lowering the amount always saves.
3. **Approving** (also Verify on an invoice, which posts its drafts) is refused when: posted + this expense > cap. Other drafts do not count here: first approved, first served.
4. The month is the expense's business date (the invoice's date), not today.
5. No override button. The way out is raising the cap, which needs `manage_expense_budgets` (manager and up). The refusal says so.
6. Not refused: expenses copied from v1 (the replay), the DRAFT of a recurring bill (its approval is judged), and goods received from another of our stores (`deliveries/inter-entity.ts`: the goods are already here).
   They still count as spent. Payroll, payouts and supplier payments are not expenses of this kind and are untouched.
7. Blocking works for a cap that is for one month or renews **Monthly**. Daily, weekly, two-weekly, quarterly and yearly caps stay warn-only: their window is not a calendar month. Ticking both is refused in a sentence.
8. A zero cap that blocks refuses every expense in the category. No cap = no limit.
9. A Monthly cap also holds in a month whose row does not exist yet (the daily renewal has not run, or the expense is dated ahead). When the expense's month has no row, the cap is the row the renewal job itself would roll
   forward to that month: one shared rule, no second copy; that row is the one locked. Never backwards: a month before the cap began has no limit. A removed or not-renewing cap does not reach later months.
   Turning renewal off, or removing a renewing cap, also turns it off on the earlier months' rows of that store and category, or last month's copy would bring it back. A one-month cap set ahead for a month with no row does not.
10. Only expenses with status `draft` count as waiting. A rejected, voided or deleted one holds no room. The amount is `total_amount`, the same one the Budgets page sums, so the sentence and the page always agree.

## 2. Build
**S1 - schema, migration 0377** (ADR-012 section 5): `expense_budgets.block_over boolean not null default false`; CHECK `not block_over or reissue_interval is null or reissue_interval = 'monthly'`, with its friendly sentence in
`constraint-messages.ts`. `setBudget` writes it and, when the interval is none or a month-or-longer one, clears `last_reset_at` (a cap moved from weekly to monthly would else keep counting from the old week).
The monthly renewal (`scheduler/index.ts`, `insertReissued`) carries the switch to the next month. Setting and removing a cap each write an audit row with before and after (none today): `expense_budget.set`, `expense_budget.removed`.

**S2 - the check**, one place: `packages/domain/src/budgets/block.ts`.
- `budgetsRepo.blockingCapFor(tx, orgId, storeId, categoryId, periodKey, { lock, exceptExpenseId })` gives the cap, posted and drafts, or null when no cap blocks. By `category_id`, never by account.
- `lock` = `FOR UPDATE` on the budget row, so two expenses at once cannot both use the last pesos. ⛔ Order everywhere: invoice, store pairs, budget rows (by id), cash requests, money accounts.
  The verify cascade locks the budget rows of ALL its drafts once, where it calls `lockApprovalPairs`, before the first draft.
- Pure `budgetRefusal(facts, amount, mode)` returns the sentence or null; exact money (`@shareat/core/money`), no floats.
  Save: "This expense of ₱A goes ₱B over the Employee Food limit of ₱X for January 2027. ₱Y is recorded already, ₱Z of it waiting for approval. A manager can raise the limit in Budgets."
  (the "waiting" part only when there is some). Approve: the same without the drafts.
- Called in `createExpense`, `editExpense` and the approval facts + verdict (`gatherApprovalFacts`, `approvalVerdict`), so the approval card and the invoice's verify preview show the same sentence before anyone presses;
  `previewInvoiceDrafts` carries what earlier drafts of the same category and month use up. It is not a liftable blocker.
- `createExpense` takes `budgetBlock?: false`, used only by the replay and the recurring job; `approveExpense` the same, used only by the replay. A test lists the callers that pass it.

**S3 - screens** (shared components; buttons 1 or 2 words; plain words)
- `/budgets`: the form gets the switch "Block when over" with a (!) note: "Refuses an expense that goes over this cap. Off: it only warns. Works for one month or Monthly." Each cap's row shows "Blocks" or "Warns only".
  Replace the two lines that say a cap never blocks; "Nothing was refused" shows only on a warn-only cap.
- `/expenses/new`: the hint counts waiting drafts for a blocking cap, and over it says "This goes over the limit and will be refused. A manager can raise the limit in Budgets." A warn-only cap keeps today's words. The same hint on the page that edits a draft, if it has the amount and category boxes.
  Nothing typed is lost on a refusal (the form already keeps it: prove it).
- Ask ERP's `budgetVsActual` says whether a cap blocks. `docs/ask-erp-manual.md` Budgets line: one sentence; then `node scripts/build-ask-knowledge.mjs`.

## 3. Out
Budgets per sub-category; approval requests to go over; blocking on other intervals; a limit on cash requests (the expense that uses the cash is judged).

## 4. Tests that must fail first
1. Save: under, exactly at, one centavo over. Posted only, drafts only, both. Another store, another month, another category on the SAME account: not counted.
2. Warn-only and no cap: saves as today. Zero cap that blocks: refused.
3. Edit: higher amount, other category, other month refused; text change and lower amount on an already over draft saved.
4. Approve after the cap was lowered: refused, still a draft, nothing posted. Verify of an invoice whose second draft goes over: refused, the invoice stays unverified, no half posting; the preview names that draft.
5. Two approvals at once for the last pesos: exactly one posts. Two drafts saved at once: exactly one saves.
6. `recordExpenseForInvoice` and the batch door (`recordInvoiceExpensesBatch`, several parts of one bill) refuse, and nothing of the batch is kept.
7. Replay lands an over-cap expense; the recurring job drafts one; its approval is refused.
8. Renewal to the next month keeps the switch. Weekly + block refused by the screen and by the database. Weekly changed to Monthly counts the calendar month.
9. A Monthly blocking cap with no row yet for next month: an expense dated next month is judged by it; the same for a month before it began, or after a one-month cap: no limit. A voided or deleted draft frees its room.
10. Staff cannot set the switch (`manage_expense_budgets`); audit rows written; a voided expense gives its room back.

## 5. Proof
Pictures from the real app, made-up data, 1280 and 390: Budgets with one blocking and one warn-only cap, the open form, new expense over a blocking cap before saving and after the refusal, the approval card.
