# T-674 — One look for the whole ERP (the T-672 menu layout everywhere)

Ian, 3 Dec 2026: "can this be the same layout for the whole erp? table, tabs, buttons, etc i like that to be the
overall look of course excluding dashboard and staff page that i customized". Reference: the approved T-672 mockup
`specs/mockups/672-menu-one-page.html` (memory: menu-mockup-style-liked).

## Scope
- In: every ERP page under `apps/erp/src/app` (166 `page.tsx` on main 3 Dec, minus the exclusions).
- **Out:** the dashboard (`apps/erp/src/app/page.tsx`) and the staff pages (`apps/erp/src/app/staff/**`) — Ian
  customised them; the POS (`apps/erp/src/app/pos/**`, own tablet design); sign-in; printable documents/receipts.
- Look only: no business rule, action, route or data change. A page whose workflow is wrong is a separate task.

## The kit (built once, in `apps/erp/src/components/ui/`, from the T-672 build — S0)
`PageHeader` (title, one-line lede, right-side store picker) · `StorePicker` (buttons ≤4 stores, dropdown 5+,
search 9+, remembers last) · `Tabs` (counts + yellow attention count, `?tab=` in the URL) · `Toolbar`
(search, filter chips, one primary action on the right) · `DataTable` (compact ~52px rows, group header rows,
sticky header, row hover, numeric columns right-aligned tabular, empty / loading / error states in words,
phone = stacked rows) · `InlineCell` (click, type, Enter saves, Escape cancels, error in words) · `Switch` ·
`RowActions` (Edit button + ⋯ menu) · `StatusBadge` (Ready / Needs attention with hover list + fix links / Off) ·
`EditDialog` (header, attention box, body, sticky footer Cancel / Save) · `BulkBar` (ticked rows → one action with
preview). Tokens stay `globals.css` (SharEat Warm / Grill Night). DOM tests for each piece; a `/dev/kit` page
(dev only) showing every piece in both themes.

## Rollout (BIBO, batches of 8-12 pages, one PR each, after T-672 S2 merges)
Order by how often Ian uses them: menu (T-672) → settings → inventory → items → expenses / cash-requests /
money → ap / customers / trade / commissary → attendance / payroll (not staff) → reports → admin → the rest.
Each batch: swap hand-rolled tables/tabs/buttons for the kit, keep every action and label, run label guards +
census + the page's tests, screenshots at 1280 and 390 wide for BOSS to check against the mockup.
A page that does not fit the pattern (wizards, editors, printable views) is listed in the PR and left alone.

## Effort against use
~150 pages ÷ ~10 per batch ≈ 15 batches. Each batch is mechanical once the kit exists; risk is regressions in
labels/actions, caught by the existing guards. Pages edited by another lane at the same time wait for the next batch.

Phone rule (Ian 3 Dec): max 3 quick actions per row on phone, the 4th is ⋯ which opens a small modal with the other actions stacked; row name opens Edit.
