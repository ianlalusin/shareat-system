# T-786 - Clicking a row opens its record, and the Open button goes away

**Status:** ✅ BUILT (24 Dec 2026), not merged. Ian, 24 Dec 2026, about `/inventory/counts` on a phone: "in phone this links table has no show button but clicking the row does not open it. audit other table, clicking row must open it. delete the show button". Defect: DEF-1090. No migration.

## What is wrong (read in the code, 24 Dec)
1. **Lists built with `DataTable`.** `PagedTable` draws a plain row. `NameLink` (`app/inventory/ui.tsx`) covers only its own words, and the Open column is `max-md:hidden`. So a phone has no button and a dead row; a desktop needs the button. The T-411 census never saw these files: it only classifies `<table>` / `<Table`.
2. **Lists built with `Table` + `LinkRow`, on a phone.** `phone-table-cards.ts` turns each row into a card. A cell in the `extra` slot is `display: none` until the card is expanded, and the `key`, `actions` and `extra` slots are `position: relative; z-index: 10` (`globals.css`). A `RowLink` in one of those cells is hidden or covers only its own cell, and a key figure lying over the stretched link does not answer a tap.

## The rule
A row that has a record opens it when clicked or tapped anywhere, except on another control in that row. It is one real link (`RowLink`, stretched with `ROW_LINK_STRETCH`), so the keyboard, long-press and "open in new tab" work. It is never `<tr onClick>`. No column or button exists only to say Open, Show, View or Details.

## Changes
**A. DataTable lists**
- `PagedTable`: the data row is `relative`. Its own `::after` stays the phone line break: do not touch it.
- `NameLink` becomes stretched (reuse `ROW_LINK_STRETCH`). `OpenLink` and `OPEN_LINK` are deleted.
- Delete the Open column in: `inventory/cookbook`, `inventory/counts`, `inventory/deliveries`, `inventory/deliveries/inbound`, `inventory/production`, `inventory/production/recipes`, `inventory/usage` (two tables).
- Use `NameLink` or `RowLink` (never a plain `<a>`) for the row link in: `inventory/usage` "From", `loyalty/members/MemberSearch` (name), `vouchers` (batch), `salary-advances` (person), `daily-review` (the link moves from "Open record" onto the finding's text, only when `staffRouteVisible`; that column goes), `replay` (the link moves from "Show why" onto the first cell of a row that is not green; that column goes).
- Any other control in such a row sits in `RowAction` (daily-review "Seen").

**B. Table + LinkRow lists, on a phone**
- `summarizeRow`: when no title is configured, the cell that holds the row link is the title. `RowLink` carries `data-row-link` so the code can find it.
- `key` and `extra` slots are lifted (`position: relative; z-index: 10`) only when they hold a control (`:has(...)`), so a figure no longer blocks the row. Do not lose the `key` label or the `::before` text.
- Move the link into the title cell where a configured title does not hold it, or where the link only says Open / Details: `components/dashboard/LookBands` (the Open column goes; the link goes on the label), `attendance/leave` (onto the dates; Cancel stays), `admin/users`, `documents`, and any other file the measurement below finds.

**C. Guard**
- `tests/t411-row-link-census.test.ts` also classifies every file with `<DataTable`: `ROW_LINK` (must use `NameLink` or `RowLink`) or `NO_ROW_TARGET` (with a reason). A new DataTable file in neither list fails.
- A test fails if a column's only content is a link that says Open, Show, View or Details; one fails if a `Table` with a configured `card.title` has its `RowLink` outside that column; one renders a phone card and proves the default title is the link's cell.

## Nothing to open (stays as it is)
Stock on hand, low stock, rooms, transfers, returns, categories, channels, remittance days, reports and record lines: these rows have no page of their own, or only their own buttons. The POS and sales-day receipt lists already open a dialog from the row.

## Proof: measured in a browser, not read from source
For EVERY file in `ROW_LINK` (old and new), in Chromium at 390x740, 768x1024 and 1280x800, on local seeded data: take five points across row 1 and across row 2 (left edge, each quarter, right edge, skipping points on another control). `document.elementFromPoint(x, y).closest('a[href]')` must have the href of THAT row's record. Row 2 matters: if the row fails to contain the link, every tap opens the last row. A list with no rows is NOT PROVEN, never a pass: seed one or say so. Then one real tap on `/inventory/counts` at 390 that lands on the count, and one click on a control inside a linked row that does not leave the page. Screenshots of counts, deliveries, users and documents at 390 and 1280.
