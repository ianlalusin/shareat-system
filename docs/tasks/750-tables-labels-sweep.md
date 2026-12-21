# T-750 — Raw tables, arrows, page wrapper, long labels

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status:** Built, 09fc73693 20b17d71a 305b6c02d. The 8 pages without Page are redirect-only, so nothing to wrap. Long literal labels were already at 0; 2 dynamic labels shortened. 31 tables in 24 files converted; the rest are listed as skipped in the PR body. After the screen sweep: Asked column, duplicate crumbs, divider corners, PagedTable scroll wrapper, 997cc30c9.

**What it does:** Moves plain raw tables to the shared Table, removes arrow glyphs from visible text, wraps the 8 pages missing the shell Page, and shortens obvious long button labels (full name on hover).

**Spec:** `docs/tasks/uiux-dec19-consistency-sweep.md §S6`

**Tests:** `existing ratchets: button labels, arrows, t411, t450`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.

## Tables left as raw `<table>` (and why)

- Rows drawn by a sub-component with its own cell classes: inventory/counts/[id]
- Inputs or forms in most cells: attendance/terminals, commissary/catalogue, customers, customers/[customerId], inventory/deliveries/inbound, deliveries/[id], liabilities/[id], loans/[id], money-transfers, prepaid/[id], remittance, statutory-discounts, trade/returns, InvoiceBatchRecord
- rowSpan or colSpan headers: admin/stores, findings/scorecard, fixed-assets, trade/orders/[id], and the Income, Journal, TrialBalance and SalesRollup report tables
- No header row (`data-card-columns`): expenses/[id] payments, Balance Sheet, Cash Flow, Income Statement
- Sticky header or custom card expression: fixed-assets/[id], PagedTable, items/page, StoreComparison
- Print: trade/orders/[id]/print, opening-balances stock-count sheet, DocumentDoc
- Deferred, plain and convertible (25-file cap): ap/suppliers/page, ApAging, ArAging, PlatformAging, settings/pos-link

Arrows left in non-screen strings: menu/items-helpers.ts:127-131 (pinned by t672-s4-helpers), inventory/deliveries/actions.ts:107.
Page left on its old empty markup: commissary/orders/page.tsx (action-link-sweep baseline).
