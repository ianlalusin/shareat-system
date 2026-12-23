# WO-18 | T-390 | Printed stock count sheet lists every item | GO | needed before 31 December
Goal: Lipa prints one compact stock sheet per room and finds every item on it.
Branch: `antigravity-18-count-sheet` from origin/main.
Read: apps/erp/src/app/opening-balances/stock-count/sheet/page.tsx; `loadSheetItems` and `loadRoomCountSheet` in apps/erp/src/app/opening-balances/lib.ts; `itemsMovedInRoom` in packages/db/src/repo/cutover.ts.
Fault: the sheet lists only items that moved in v2 in the last 90 days. Lipa sells on v1, so its sheet is almost empty. The count screen lists every active stocked item.
Change: the sheet lists the same items as the count screen, by category then name. Compact: two columns on A4, small rows a person can still write in, headings repeat on each page, page number and room on each page, a line for "Counted by". Keep the blank rows. It stays blind: never print a quantity.
Not: no change to the count screen, the domain or the database. Remove `itemsMovedInRoom` only if nothing else uses it.
Tests first: an item with no movement is on the sheet; a retired one is not; no quantity appears.
Run: opening-balance tests, t687, t691, tsc for apps/erp.
