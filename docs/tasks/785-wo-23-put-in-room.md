# WO-23 | T-785 S2 | Goods wait in Receiving until a second person counts them into a room | GO | before 1 February
Ian, 23 Dec 2026: "app will check from flaoting delivery recorded by cashier. this way we can track how many or recorded items land on rooms where they are an dthe count will be double checked in effect"; and yes to: the cashier does not put goods in a room, a manager is the backup.
Goal: rules and the manager's list. The phone screen is WO-24.
Branch `feat/t785-s2-put-in-room`, after WO-22 is merged. Migration: next free number (0364 expected).

## Who
1. New right **Put goods in a room** (`put_away_stock`, store): default ON for Inventory Staff, and manager and up. OFF for Cashier; Roles & Access can change it. Backfill existing stores' position defaults the way 0240 and 0311 did.
2. **Not the same person.** Whoever recorded the waiting goods cannot put them in a room, whatever their rights: "You recorded this delivery. Another person must count it in."
3. Moving stock OUT of a Receiving room needs this right and goes only through this function. The Transfers page no longer offers Receiving as a source; the server refuses it too. A cashier holds `transfer_stock` today, so without this the check can be skipped.

## Nothing in Receiving can be used (row 621)
Ian, 23 Dec 2026: "receiving room items must not be used in recording usage".
Goods must be counted into a room first. What the code does today, and what to close:

| Way to use stock | Today | Do |
|---|---|---|
| Usage and wastage records, by hand or automatic | refused by the database (`stock_usage_operating_location`, 0067) | keep; the screens never offer Receiving, and the refusal reads "These goods are still in Receiving. Put them in a room first." |
| A sale | takes from the store's default room, and `setDefaultLocation` lets Receiving BE the default | Receiving can never be the default: refused in words, and by a constraint. The migration stops with a clear message if a store has it; it does not pick another room itself |
| Slicing and cooking | `production/index.ts` checks no room | refuse Receiving on save and on post; not offered on the screen |
| Stock sent to another store, or sold wholesale | not checked | find where each takes its stock and refuse Receiving; list any other caller of `consume` in the report |

Quantities offered or checked for use never include Receiving. Lists that show the store's total say how much of it is "Waiting".

## The count
`putAway({ requestId, storeId, roomId, lines: [{ itemId, quantity }], answer })`. The waiting amount of an item = its on-hand in Receiving. The move is an ordinary `transferNow`; do not write a second mover.

| Counted | First time | Then |
|---|---|---|
| Equal | moves into the room | done |
| Fewer | nothing moves. "This does not match what was recorded." **Count again** or **More to come** | same number again: it moves and the rest goes to the manager. More to come: it moves and the rest keeps waiting |
| More | nothing moves. **Count again** | same number again: the recorded amount moves and the extra goes to the manager. The extra is never added to stock by this |
| Item not waiting | nothing moves | saved for the manager: "Not on any delivery" |

- **The recorded number is never told** to the person counting: not in the reply, an error, the page source or the audit text they can open. The deliveries, stock and transfer screens show "Waiting" instead of the number to anyone who is not a manager or the person who recorded it.
- Every try is kept in a new table `stock_putaway_counts`: request, person, room, item, counted, waiting at that moment, try number, result, transfer, the manager's decision, by whom, when. Add-only except the decision.
- Lock the item's Receiving balance before comparing. Two phones at once cannot both move the same goods. A repeated request id returns the first answer.
- Quantity unit: the delivery's purchase unit when every waiting delivery of the item uses one; otherwise the item's base unit. The screen always names it.
- Closed month, an open count of either room, and inactive items follow the rules transfers have today.

## The manager's list
Deliveries gets a tab **Waiting**: item, since when, recorded by, recorded, counted, difference (table; stacked rows on a phone). For a difference, one of:
- **Supplier owes**: the existing supplier return, from Receiving;
- **Missing**: the existing count adjustment (`postCountVariance`) for that item in Receiving. Not a wastage record: the database refuses waste from Receiving, and that stays;
- **Wrong entry**: Void delivery (WO-22), after undoing its moves, then type it again. Refused if any was used or sold;
- **Extra**: opens a new goods entry with the item filled in, or **Ignore** with a reason.
No new posting: each choice calls what exists.

## Waiting too long
Goods still in Receiving after 2 hours become a finding and show on the manager's Home. The hours are a setting per store with a field on Settings, not a constant.
Waiting goods do count as stock of the store, so they do not make a menu item sold out (`auto-sold-out.ts` reads the whole store).

Not: the phone screen, Out, commissary receipts, offline.

Tests first, each red when its guard is removed: every row of the table; the recorder refused, also when they are the manager; the cashier refused here and on Transfers; the number absent from replies and pages; two phones at once (two connections); a retry; one item over two rooms; two deliveries of one item; every manager choice leaves Receiving, stock value and 2120 right; another store and another company refused; the alert setting is read; each row of the "Nothing in Receiving can be used" table, with goods in Receiving only and with some in both rooms.
Also update: CAPABILITY-MATRIX (with the ✗ test), position defaults, classification, RLS registry, audit catalogue, READMEs, ledgers.

## Built (25 Dec 2026): how the open points were settled
- A different wrong number is a first try again; the same number counts as "again" only for the same person and while the waiting amount is unchanged.
- "Manager" is whoever holds `commit_count` at the store.
- A supplier return from Receiving, and Add bill on a waiting delivery, are refused to anyone who is not a manager or the recorder, so no refusal tells them the number.
- Every caller of `consume`: commissary dispatch and discrepancy, POS sale usage, production (save, post, edit), count commit, supplier return, usage and wastage, trade dispatch, trade returns. Only a supplier return and a count correction may take from Receiving.
- The settings field is at Settings > Waiting goods.

## Done, 25 Dec 2026
PR #698, 9df1039dc, migration 0364, DEF-1093.
