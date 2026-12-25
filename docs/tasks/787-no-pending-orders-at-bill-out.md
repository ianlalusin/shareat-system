# T-787 - A table with a pending order cannot be billed out or voided

**Status:** ✅ BUILT 24 Dec 2026, not yet merged. Ian, 24 Dec 2026: "when a table is billed out or voided all its orders must be voided served or cancelled. if there is a pending order disable voiding or billing out until orders are cleared". No migration. No new capability.

## Today
- Paying a table marks every unserved line served by itself (`serveLeftoverLines`, bible row 507: "payment clears the board"). Food nobody brought is charged and leaves the kitchen screen.
- Voiding a table cancels every unserved line by itself (`voidUnpaidSession`).
Ian's sentence replaces both for a dine-in table. The new bible row says it changes row 507 (1) and row 505 (2).

## The rule
**Pending order** = a line of the table with something still to serve (`kitchen_status = 'queued'`, part-served and refills included), or an order from the diner's phone still waiting for Confirm / Decline.
A dine-in table with a pending order cannot be paid or voided. Each one must first be served or cancelled (a phone order: confirmed or declined).

## Why the stop comes before the money
The till saves the sale on the tablet and prints the receipt first, then sends it (`paySale`). A sale the server refuses lands in quarantine although the customer has paid. So Pay is stopped BEFORE Finish saves anything, by asking the server at that moment. `completeSale` never refuses a sale for a pending order.

## Domain (`packages/domain/src/pos`)
1. One read, `pendingOrdersOf(tx, actor, { storeId, sessionId })`: the lines with something left to serve plus the count of waiting phone orders. One pure function beside `headsLocked` in `shared.ts` turns that into the sentence or null, used by the server and the till: "2 orders are not served yet: Pork, Kimchi. Serve or cancel them first." (at most three names, then "and 2 more"; one order reads "1 order is ..."). Phone orders: "A phone order is waiting. Confirm or decline it first."
2. `voidUnpaidSession` refuses with it for a dine-in table when `offline` is false (no money has moved and the table stays open). Lines are read FOR UPDATE after the session lock. A replay of a void already written is still answered first. An offline void is recorded as today.
3. `completeSale` records the sale and serves the leftovers as today. When it had leftovers on a dine-in table it writes one audit row `pos.paid_with_pending_orders` (table, the lines, offline or not), so a manager can see it. This is reached only by a sale made offline, or by an order added in the second between the check and Finish.
4. Take-out is unchanged. Ian, 25 Dec 2026: "leave take-out as it is".

## Till (`apps/erp/src/app/pos/_orders`)
1. Pay and Void table are disabled while the table has a pending order, with the same sentence under them, shown once. It follows the live poll: a Serve in the kitchen frees the buttons without a reload.
2. Each unserved line gets a **Served** button beside Cancel, for a person holding `serve_pos_ticket` (the default Cashier has it: check), online only, through the existing kitchen server action (all that is left on that line). Without it a cashier is stuck when the food is on the table and the kitchen forgot to tap. No "serve all" button.
3. A line still "Sending" counts as pending only if it is not cancelled, is `queued` and has something left. A head-count change or a cancel on its way does not hold the table; neither does the extra-heads line (no Served or Cancel; its package line holds while that is unserved).
4. When the kitchen cannot be asked (offline, sales not sending, or an offline sign-in): Pay and Void stay usable, with the note "The kitchen can't be checked right now. Make sure everything was served.", there is no Served button and a void is stored as offline.
5. Finish on the payment screen, and Confirm in the Void dialog, first ask the server for the pending orders (extend `GET /api/pos/session/[sessionId]`, which the till already reads; no second endpoint). Pending: the sentence shows, nothing is saved, no receipt number is used, typed payments stay. The button is busy while it asks, so a double tap cannot pay twice. Only a list of pending orders stops. Anything else (no answer within 4 seconds, a network failure, a refusal such as 401 or 404, a fault) counts as point 4: the sale goes through. A table the server does not know would otherwise never be payable.
6. The Void dialog no longer says that unserved lines are cancelled.

## Tests first
Integration (domain): the read returns a queued line, a part-served line, a refill and a waiting phone order, and nothing when all are served or cancelled, for take-out, or for another store's table; void refused for each of those and writes nothing, allowed when all are served, all cancelled, or the table is empty; an offline void still recorded; a sale with leftovers is recorded, never refused, online and offline, with the one audit row, and a sale without leftovers writes none; a replay writes nothing twice; Serve racing Void in two real transactions.
Unit (till): buttons off with the sentence; freed by a poll; Served shown only with the right and online; the offline note; Finish asks first and saves nothing when an order is pending; a check that times out lets the sale through; a double tap pays once.
Existing tests that VOID a table with unserved lines must clear them first, through one shared fixture helper. Never weaken an assertion or send `offline` to get past the rule. Tests that pay with leftovers stay as they are.
Browser at 1280x800 and 390x740: seat, order, both buttons off, Served, Pay; and seat, order, Cancel, Void.
