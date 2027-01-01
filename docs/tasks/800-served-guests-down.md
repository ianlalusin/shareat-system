# T-800 | One group, one package order; a lower guest count after serving needs a manager

## Why
The owner, 31 December: "is it possible that 3 guests will be requested to change to 2 because the guest left before eating?" and then "yes manager approves lower guest count after served". Until now the count could only go down while nothing of the package was served; after that the only way was to void the table. v1 let any cashier approve it at any time.

The same evening: "adding and subtracting a customer count should not trigger re order of package. they are considered as group and 1 group only order once." v1 does this: one package ticket of quantity 1 per table, with the guest count on it, and an approved count changes the bill only. v2 re-made the line (the kitchen heard a new ticket), added a second kitchen line for guests who joined after serving, and asked how many of the package went out.

## 0. One group, one package order (dine-in)
- On the kitchen board all waiting package lines of a table with the same menu variant (a bundle and its extra heads too) are ONE row: the package name and the guests, "Unli Pork, 4 guests", no quantity. The ticket the server sends gains `guests` (the billed heads) and `groupKey` (table and variant) for a dine-in package line; every other line, and a package on a take-out, stays as it is. Station filter, late mark, age and counts treat the row as one, with the time of its oldest line.
- Serve on that row serves the whole package at once, with no "how many" question. `serveLine` on a dine-in package line ignores `qty` and serves what is left of every package line of that table and variant, in one transaction with the audit each line has today. Mark all served and a payment work as now.
- A count change while the package waits updates the guests on the same row: same place, same time, no beep. A row is new to the sound by `groupKey`, else by line id. A swap to another package is a new row and does beep.
- A count that goes UP after the package was served changes the bill only: the line for the difference is written already served (served_qty = qty, served_at_device = added_at_device, served_by = who approved, and paid_cleared_qty = qty, which already means "marked served, not by the kitchen", so service speed leaves it out). It never shows on the board or in Recently served, and Pay does not wait for it.
- "The package was served" means any part of it. Where a line still has units waiting at that moment (rows from before this change), a count change first marks those units served in the same way.

## 1. The rule
- It is still a server's request that the cashier's screen approves (T-798). Only the refusal "The package was already served. Void the table or keep the guest count." changes: in exactly that case (some of the package is served and the new count is below what the package lines charge for and below the count billed before) approving needs a manager; a count that goes up never does.
- The manager is the signed-in person when they hold `approve_pos_correction` at the store, else a manager's passcode typed on the tablet: `postSaleApprover`, as `unlockHeads` uses it. A wrong or missing passcode refuses and changes nothing; the request stays pending.
- Every other caller that can lower the count keeps the refusal. The "not your own request" rule is unchanged and comes first.
- Nothing served yet: as today, the cashier approves alone.

## 2. How it comes off the bill
- New column `table_session_lines.taken_off_qty integer NOT NULL DEFAULT 0`: how much of `served_qty` a manager took off the bill. What the kitchen served stays recorded. CHECK: 0 <= taken_off_qty <= served_qty, and 0 unless kind = 'package'. The guard: it only goes up, never once the session is paid or voided, and it joins the columns that may move; the rest of the guard is copied from 0370 unchanged. Column-limited UPDATE grant. No backfill.
- What a line charges = qty - cancelled_qty - taken_off_qty. This lives in ONE place, `liveLineRows` / `foldLiveLines` (a line with nothing left is dropped); the folded line's `servedQty` is net of taken_off_qty too, so no screen shows more served than charged. The diner's bill uses the same function: `diner_bill_lines` gets the column at its end (CREATE OR REPLACE VIEW, same filter, grants kept) and `billLines` reads it.
- Refill rules and pacing, and service speed read what was served and cooked and do not change; nothing taken off shows on the kitchen board.
- Lowering a served package from `covered` to `after`, inside `followHeads`: the number to drop is covered - after. A bundle line itself is never touched (its flat price covers up to N), so only extra-head lines drop, and when there are none the count goes down and the bill stays. Take units no discount covers, newest line first, by raising taken_off_qty, in one conditional repo write (lines locked FOR UPDATE; a write that finds the row changed refuses, never miscounts).
- Discounts on the package stay as they are. When the uncovered units are fewer than the number to drop, refuse before any write: "A discount covers more guests than would be left. Remove it first." The existing senior/PWD check stays first.
- A later increase works as today: a new package line for the difference, computed from what is charged now.

## 3. Record
`pos.heads_changed` and `pos.change_approved` carry `approvedBy` (the manager) for this case, and `pos.heads_changed` also the lines with what was taken off. The request row keeps the cashier who decided, as now.

## 4. The approval box
- `previewChange` also returns `needsManager`: true when this case applies and the signed-in person may not approve corrections here. The preview never asks for or tries a passcode. It runs the real change in its savepoint as today, so any other refusal still shows as `blocked`.
- In this case the notes start with "The package was already served. A manager approves a lower guest count.", and when a discount stays on the package also "Discounts on the package stay. If the guest who left had one, remove it."
- With `needsManager` the box shows the shared `LineApprovalField` (as `UnlockHeadsDialog`), and "Yes, approve" waits until it is filled. When the server refuses a passcode the box stays open with the sentence and an empty field. The passcode is cleared when the box closes and is never logged, stored or put in an address.
- If the package is served between the preview and the tap, the server refuses and the next tap on Approve shows the field.

## 5. Tests (written first, red for the right reason)
- 3 guests, package fully served, request 2: a cashier alone is refused and nothing changes; a wrong passcode the same; a manager's passcode and a signed-in manager approve; bill, `getSessionBill`, the diner's bill, the sale and its receipt line all say 2; served_qty stays 3; the kitchen board has nothing left.
- The refusals: no `record_sale`; own request; a paid table; a discount covering too many; more seniors than guests.
- One order: 3 guests waiting, up to 4 and down to 2: one board row, same place and time, the new count, no beep (`newTicketLineIds` and the board). One Serve finishes it, also for a bundle with extra heads and when an old tablet sends `qty: 1`. Served, then up to 5: the bill says 5, the board stays empty, Recently served shows one entry, Pay is open. A package swap is a new row and beeps. A take-out package behaves as before.
- An old part-served row (5 guests, 1 served): down to 4 and up to 6 leave nothing waiting. A line that reaches zero, down then up again, down twice, a bundle inside its N and with served extra heads.
- Nothing served: no passcode asked, behaviour unchanged. The other callers still refuse.
- Preview: `needsManager` for a cashier, false for a manager, never charges a wrong try, writes nothing.
- The guard and CHECKs: down, above served_qty, on a refill or item line, after payment.
- Update the tests that pin the old sentence for this case (t681-s1-s2, t798-server-asks, t524-pos-domain), and those that expect a second kitchen line or a part-served dine-in package, to the new rule; keep them for the callers that still refuse.
- ApprovalQueue component tests for the field, the waiting button and the wrong passcode.
- docs/decisions/CAPABILITY-MATRIX.md: add this use to the `approve_pos_correction` row, with a test that the staff cross fires.

## Not
Swapping a served package, any offline version, approving it from the office (POS fixes), a report of guests taken off, a change to what a cashier sees when nothing was served.
