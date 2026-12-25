# T-788 - The menu lists open from the whole row, and the card code gets a limit

**Status:** spec, 25 Dec 2026. Follow-up of T-786 (Ian, 24 Dec 2026: "audit other table, clicking row must open it"). No migration.

## A. Menu lists
Same rule as T-786: a row that has a record opens it when clicked or tapped anywhere, except on another control in that row. One real link, stretched (`ROW_LINK_STRETCH`), never an onClick on the row.

| List | File | Opens |
|---|---|---|
| Items, Packages, Refills | `apps/erp/src/app/menu/{ItemsTab,PackagesTab,RefillsTab}.tsx` through `RowNameLink` (`components/ui/RowActions.tsx`) and `MenuRow` | what the name opens today: the item's page on a wide screen, the row's Edit window on a phone |
| Categories (items inside a category) | `menu/CategoriesTab.tsx` | the item's page |
| What a store sells | `menu/stores/[storeId]/page.tsx` `ItemRow` | the item's page |

- The row is the containing block (`relative`), once, in `MenuRow` and in the two `<li>`s.
- Every control in the row (checkbox, switch, price, select, button, link, help tip, the ⋯ button) stays above the link and works as before. Plain text and figures do not block the row. A row for someone who may not open the item has no link and does not look tappable.
- Hover and focus show on the whole row, as `LinkRow` does. The name keeps its 44px height on a phone.
- A row must not open while the person is dragging, selecting text in an input, or closing a window that was opened from the row.
- Guard: extend `apps/erp/tests/t411-row-link-census.test.ts` (or its helper) so these five lists are classified and a new `MenuRow` list without a stretched link fails.
- `/prices` stays as it is: each price is its own button.

## B. Card code limit (DEF-1060, audit 25 Dec 2026)
`issueCardCodeAction` (`apps/erp/src/app/pos/loyalty/actions.ts`) uses the same per-person limiter as the member search beside it (`t760RateLimiters().memberLookup`), one shared count for both, before any work. Refusal: "Too many tries. Wait a minute." Test beside `t760-member-lookup-limit.test.ts`: the 31st call in a minute is refused and never reaches the domain; searches and codes share the count; another person is not affected. Set DEF-1060's text accordingly.

## Proof
Measured in Chromium on seeded data at 390x740, 768x1024 and 1280x800, for each of the five lists: five points across row 1 and row 2 (skipping points on another control); `document.elementFromPoint(x, y).closest('a[href]')` has the href of THAT row's item. Then one real tap on a phone width that opens the row's Edit window, one click on a wide screen that lands on the item, and for each kind of control in an Items row one click that does its own job and does not leave the page. A list with no rows is NOT PROVEN: seed one.
