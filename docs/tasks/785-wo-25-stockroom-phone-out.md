# WO-25 | T-785 S4 | The stockroom phone: Out | GO | follows In; may land after 1 February
Ian, 23 Dec 2026: "the lightweight inventoy app will also be used to out some items", and yes to: Out asks why.
Goal: take items out of a room in a few taps, and record the right thing each time.
Branch `feat/t785-s4-stockroom-out`, after WO-24 is merged. No migration. If you need one, stop and say so.

1. Pick the room, press **Out**, pick the reason first, then items and quantities, then **Confirm**. One reason per confirm.

| Reason | What it does (all exist today) |
|---|---|
| **Move** | asks which room; `transferNow` |
| **Used** | a usage draft for that room and day; a manager posts it, as today |
| **Waste** | a wastage draft with a reason; a manager posts it, as today |
| **Return** | asks the supplier and the delivery; `recordReturn` |

2. A reason is shown only to a person who holds its right at that store. The server checks again.
3. **Move, not Used, for what sales already take.** A sale of an à la carte item lowers stock by itself, from the store's default room; packages and refills lower nothing (row 514, T-648). When Used is picked for an item that a menu rule takes at this store, the line says: "Sales already lower this. Enter only what packages and refills used." It warns; it does not refuse, because one meat may serve both.
4. More than the room holds is refused with the amount in the room. That number may be shown here: it is not a blind count.
5. Items come from the chosen room, with search. Receiving is never a source here (WO-23, row 621).
   Used and Waste work only from a room where stock is used; the database refuses them from a storage room (0067). In a storage room those two are not shown, and the page says "Move it to the kitchen first."
6. After Confirm: "Done" for Move and Return; "Sent to the manager" for Used and Waste.
7. A retry after a lost reply records once.

Not: changing who posts usage or waste, prices, production.

Tests first: each reason writes exactly what the big screen writes for the same input; a missing right hides the reason and is refused by the server; the warning shows for a menu item and not for a package-only item; too much is refused; a retry records once; another store refused.

## Added 26 Dec 2026: DEF-1097
On `/sign-in`, a linked phone with POS and Clock off and Stockroom on goes to `/stockroom` instead of "no job yet" (`tabletJobs`). Test first.

## Changed after the audit (26 Dec 2026)
1. A delivery offered for a return reads its date plus the reference number, else the time it was recorded (Manila), newest first.
2. A return keeps one line per item: it goes on the first delivery line with enough left, else it is refused naming the most one return can take, and the rest is returned after it.
3. Used and Waste are dated with the store's business day; Return and Move keep today's date.
4. The destination room is sent only with Move, and choosing another room clears the "Done" line.
5. The phone offers the newest 20 deliveries per supplier; older ones go back on the Supplier returns page.
6. The tests cover each guard, including a second store of the same organisation and two sends at the same moment; a delivery still waiting for its count is refused before any amount is named.
