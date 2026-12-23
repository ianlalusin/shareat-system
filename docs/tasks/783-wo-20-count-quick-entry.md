# WO-20 | T-783 | Counting: every item listed, numbers save as you type, one Save all | GO | needed before 31 December
Ian, 23 Dec 2026: "when counting display the complete list of the items already no need to add item. blank means 0 or not counted then quick edit of qty each saving as draft as count change. then a single save all button to lock all counts".
Goal: a person types down one long list, never opens a dialog, never loses a number, and one button locks the count.
Branch: `feat/t783-count-quick-entry` from origin/main. No migration. If you find you need one, stop and say so.

## Two screens, one shared row
- **Everyday count** `apps/erp/src/app/inventory/counts/[id]/page.tsx` (rules in `packages/domain/src/stock/count-workflow.ts`).
- **Opening count** `apps/erp/src/app/opening-balances/stock-count/page.tsx` (rules in `packages/domain/src/cutover/index.ts`), used once at Lipa on 31 December.
Build ONE client component for the number box and use it on both. `components/ui/InlineCell.tsx` is click-to-open and never saves by itself; leave it alone.

## The list
1. Every active stocked item (the same set as the printed sheet: no service items) is on the list for every room of the count, plus any item the books still show there even if inactive. Order: category, then name, as on the printed sheet (`loadSheetItems`).
2. Remove "+ Add item" and `addableItems` from the everyday count. Remove the per-row Save and Edit buttons on both screens.
3. Above the list: search by name (filters in the browser, keeps typed numbers), "Blank only", and "Counted X of Y". Compact rows. On a phone: name, unit, box, one line where it fits; the number keyboard opens. Enter moves to the next box.
4. Several rooms in one count: one room at a time, with the existing tabs.

## The paper sheet
Ian, 23 Dec 2026: the count sheet is printed, carried to the stockroom, written on by hand, then typed into the ERP. The everyday count has no way to print it.
1. A **Print** button at the top of BOTH screens, from the moment the count is opened (nothing typed yet). On the opening count it replaces the text link.
2. Everyday count: a print page for this count, one pack per room of the count, reusing `opening-balances/stock-count/sheet/CountSheet.tsx` (move it to a shared folder; one component, not a copy). Same compact A4 layout, same blind rule: no expected or typed quantity on paper. It carries the store, room, count date and page X of Y.
3. The print page has its own **Print** button that opens the browser's print window, so nobody needs Ctrl+P. The button itself does not print.
4. Paper and screen show the same items in the same order, so typing goes straight down the page. A test proves it from one shared list.
5. Who may open the everyday print page: whoever may open that count, checked on the server for its store.

## The draft
1. A changed box saves by itself when the person leaves it or stops typing for about one second. No page reload, no scroll jump. The row says Saving, then Saved, or shows the reason in words and keeps what was typed.
2. Saves of one box go in order: an older answer never overwrites a newer number. A failed save is tried again when the person edits it or presses Save all.
3. Clearing a box deletes that draft line. A typed 0 stays a real 0. Everything a save checks today (right, store, room, timer, limits, books already opened) is still checked on the server.
4. Opening count: the cost per unit is a second box in the row that saves the same way. A cost with no quantity is refused in words. Clearing the cost clears its source.
5. Two people on one count: the last number typed for an item wins, and `counted_by` shows who.

## Save all = lock
1. One button, **Save all**, always in view. It first finishes unsaved boxes; if one still fails, it stops there and shows which.
2. A dialog then says how many are counted and lists by name the blanks that matter:
   - everyday count: a blank item the books show stock for is saved as 0. Blank with nothing on the books: no line, nothing posted.
   - opening count: an item blank in EVERY room of the store is saved as 0, once, in the default room. An item counted in one room and blank in another is left alone.
3. The server works out the blanks again inside the same transaction. If the list differs from the one the person confirmed, refuse, change nothing, and show the new list.
4. Everyday count: Save all does what Commit does now (`commit_count`, manager and up), zeros and commit in ONE transaction, all or nothing. Remove Review and Commit from the screen. A count already in "reviewing" can still be typed in and locked (today its Edit button shows but every save is refused, and the counted number is hidden behind Edit: fix both). A person without `commit_count` sees no button, only "A manager saves the count." Cancel count stays.
5. If items were counted that have no cost history, today's refusal shows an item id. Collect all of them and name them in one message.
6. Opening count: per store, all rooms. Same right as today (`run_cutover`, checked for the store). The lock is a `cutover_steps` row for B3 and that store, `performed` (the table and unique key exist). While locked: boxes are read-only, `recordOpeningCount` and the clear refuse, and the page says who locked it and when. **Unlock** (same right, audited) works only until the books are opened. Read how B3 is evaluated: it stays a query, and a lock row must never make it pass by itself.
7. A draft never reaches the books: posting the opening refuses a store that has counts but no lock, by name. Take the same locks in the same order as `recordOpeningCount`, so no number can slip in between the lock and the posting. Fix the fixtures this breaks by locking them, not by weakening the rule.
8. Lock, unlock and the zeros written are in the audit log.

## Not in this order
No change to costs, to what a commit posts, to the 24-hour timer, to who may count, or to the printed sheet.

## Tests first
Every ✗ proven: no right; another store's room; expired; locked; opened. Clear then lock gives 0. Blank with nothing on the books gives no line. The confirmed list changed: refused and nothing written. A commit that refuses leaves no zeros behind. Opening: unlocked store refuses to post; lock then type refuses; unlock then type works; lock and type at the same moment on two connections. DOM: a slow old answer does not overwrite a newer number; a failed save keeps the typing; Save all waits for a pending save.
Also update: page and action ledgers, READMEs of both folders, t390, t169, t591 tests, button-labels-short, t687, t691.
