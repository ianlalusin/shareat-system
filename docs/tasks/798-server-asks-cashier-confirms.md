# T-798 | The server asks, the cashier confirms; a taken table is not offered

## Why
The owner, 31 December: "cashier must not be able to change the order or number of guest on a table and taken table number must be hidden from options when taking order so no duplicate table number will be taken by different guest group. to change a package or a customer count do like v1 does server requests cashier confirms". The request and the approval exist (T-681, row 526). What is left are the cashier's ways around them, and table pickers that still show taken tables.
"The order" here is the package and the guest count. Adding items, and cancelling an a la carte line or a refill with a reason, stay as they are (v1 does the same).

## 1. Guest count
- The cashier types the guests once, when seating. After that the open table's panel shows the number as text: no minus and plus, no "Correct guest count". Beside it the shared help circle (HelpTip): "To change guests or the package, a server taps Request change on the Server tab. You approve it here." Use the tab's real name on screen. Show the circle only on an open dine-in table with a package.
- Remove with their tests: CorrectHeadsDialog, correctHeadsAction, setHeadsEvent, HEADS_CORRECT_*, onHeads/onCorrectHeads props. Keep the domain `correctHeads`: approving a request uses it.
- Server: the inbox kind `heads.set` stays known, authorizes, then always refuses with "Guests are changed by a request from the Server tab." An old tablet's event is then set aside for a manager and the events after it still go through (test both). Delete `setHeadsCashier` and what only it used. Tests that used it to set up a table open the table with the right count, or go through a request.
- The `heads.set` branches of project.ts and _payment/bill.ts go too. If removing one changes an amount in a test that has no `heads.set` event, STOP and report.
- Manager unlock (row 505) and the server's first count are not changed.
- A dine-in table with no package keeps its seated number; it is not billed by it.

## 2. Package
- The till cannot cancel a package line: no Cancel on that row (extra-head rows too), and `cancelLine` refuses kind `package` with "A server asks for a package change on the Server tab." `cancelLineRemaining` already refuses it for the kitchen.
- A table that has no package may still be sold its first one in Add items.
- Void table must still work on a table whose package was not served yet (today the package has to be cancelled first). For a VOID only, lines of kind `package` do not count as waiting; `voidUnpaidSession` already cancels them with the table. Every other order, refill or phone order still stops the void, and PAY still waits for the package too. One rule on the server (readPendingOrders gets the option) and the same rule in the panel and in the check before the void, so the button and the server agree.
- An approval of a package change keeps working on every path it has now.

## 3. Who approves
- `decideChange` refuses an APPROVE by the person who made the request, unless they hold `approve_pos_correction` at the store: "You asked for this change. Another cashier or a manager approves it." Rejecting your own request is allowed. `previewChange` gives the same sentence as `blocked`, so the confirm box shows it first. (By default a cashier also holds the server's rights; in v1 a cashier cannot open the server's page.)

## 4. Taken tables
- `seatStandChoices` returns only free tables; `inUse` goes away. Used by the seat window of Orders and Lobby. The arrow keys, one-row scroll and 48 px targets stay.
- The Reservations seat window lists EVERY table today: it uses the same function with the same tiles (server list plus this tablet's outbox). A booked table that is taken is simply not offered.
- No free table: "All tables are taken."
- If the chosen table is taken while the window is open, the choice is cleared and it says "Table 5 was just taken. Pick another." The items picked stay. This must not flash after the cashier's own Send.
- Online and the open tables are not read yet: show "Waiting for the open tables…" in place of the tables, never all of them. Offline: show the tables free as far as this tablet knows, with "Offline: check the table is free." Seating offline must keep working after a restart.
- The server already refuses a second open order on a table (table_sessions_one_open_per_stand_key); keep it and its test. Two tablets seating the same table at the same moment: one is refused in words.
- The table map or tiles of open tables are not a picker: they do not change.

## 5. Sentences that would now be wrong
Rewrite each and its tests: "This table has already been counted. Ask the cashier to change it." -> "This table has already been counted. Tap Request change."; ONE_PACKAGE -> "This table already has a package. A server can ask to change it."; "Change the heads on the table instead." and "or change the heads instead" -> say Request change for the guests; "Void the stand or keep the heads" -> "Void the table or keep the guest count". Grep for others (comments too). Do not touch the Ask ERP manual; list what it must say in the report.

## Tests
Red first, each kills one wrong version. Integration: heads.set refused, set aside, and the next event of the same batch applied; till cancel of a package refused, of an a la carte line still works; void with only an unserved package works and cancels it, with an unserved dish as well it is refused; pay with an unserved package still refused; own request: approve refused for a cashier, allowed for a manager, reject allowed; another cashier approves; two seatings of one table: one refused. DOM: panel has no guest buttons and no package Cancel; the pickers of Orders, Lobby and Reservations leave taken tables out; all taken; just taken; loading; offline.

## Not
No change to prices, discounts, receipts, the diner app, the kitchen board, the request sheet's fields and reasons, or to a paid table that is still sending (it stays taken until sent, as now).

## Review fixes (31 December)
- A package added to an open table is billed at the larger of the two guest counts (till and server; the server ADDS the difference as its own line, so the sent line keeps its id). Before approving a guest change the cashier is told which discounts it removes.
- Not built: a guest change for a table without a package. The Server tab lists only tables with a package, so such a table can be neither counted nor shown there; listing it needs the owner's ruling.
