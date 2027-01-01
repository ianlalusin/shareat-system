# T-795 | One item, sold by the piece and by the pack

## Why
The owner, 31 December, about a milk drink sold per piece a la carte and per pack in wholesale: one item, a piece price of retail cost + 50%, a pack price of wholesale cost + 35%. He then said to build it, with wholesale orders able to choose Pack or Piece. Today the piece price works (/prices, Menu tab). The pack is missing: a wholesale line can only be priced and counted in the item's base unit.
Bible row 374 (sizes such as Kimchi 250g and 500g are separate items, because each jar size is counted on its own) STANDS. This is for goods counted in pieces that also come as a pack. The stock of the item is always in its base unit; a pack is never a second stock figure.

## 1. The pack on the item
- Reuse `items.purchase_unit` + `items.purchase_factor` and their one writer `setItemPurchaseUnit` (T-391; audited; right `approve_item`). It has no screen today. No new item column.
- The item's one Edit form gets "Pack": `1 [box|pack|case|sack|tray|dozen] = [6] pcs`, both or neither, "No pack" to clear. The record shows "1 pack = 6 pcs" or "No pack". Help: "For goods you buy or sell by the pack. Stock is always counted in pcs."
- It is saved through `saveItem` as its own step, just BEFORE the unit step, with the same "only when changed" and stale-form rules as the other fields, so one Save stays all or nothing. A person without the right sees it as text.
- Size: pcs and roll need a whole number of 2 or more; kg, g, ltr, ml need more than 0 with at most 3 decimals. Checked in the domain; the master-data load keeps working.
- Changing the base unit of an item that has a pack is refused in words: "Clear the pack first, then change the unit." (`changeItemBaseUnit` already refuses; only its words change). The pack is cleared in the same Save when the person did both, because its step runs first.
- `updateItem`'s old sentence "Set the buying unit with Buying unit on the item's page." names the new field.

## 2. The price of a pack
- One pure function works out BOTH prices of an item on a list from the rule: the piece price and, when the item has a pack, the pack price. Every reader uses it (quote, order form, price setups, preview). Exact decimal arithmetic, half-up to the centavo ONCE, at the end: never pack = size x an already rounded piece price.
- A rule priced per piece (as every rule is now): Cost + %: pack = cost x size x (1 + %). Cost + amount: pack = (cost + amount) x size. Fixed: pack = fixed x size.
- A row on a list may instead be priced PER PACK, using the `price_list_items.unit` column that exists: when it equals the item's pack unit, the row's fixed price or its + amount is for one pack; the piece price is then pack / size, half-up. Cost + % gives the same two prices either way; marking such a row per pack only makes the order start on Pack. The free-text Unit box on the rate form becomes a choice "Per pcs" / "Per pack (6 pcs)", offered only when the item has a pack. "Per pcs" sends the base unit itself, never a blank: `upsertPriceListItem` keeps the old unit when it is given none (`coalesce`), so a blank could never turn a per-pack row back.
- A row whose unit is a container but the item has no such pack any more has no price: the reason in words is "<item> is priced per pack but has no pack. Set the pack on the item, or change this price." Any other old text in `unit` keeps today's behaviour.
- The Price setups table shows the piece price and, when there is one, the pack price under it: "PHP 324.00 per pack (6 pcs)" with the peso sign.
- /prices Menu and Branch tabs do not change: a la carte and our own stores are priced per piece.

## 3. The order line
Migration, on `trade_order_lines`, all three nullable: `pack_unit` text, `pack_size` numeric(14,3), `pack_rate` numeric(14,2). CHECKs: all three set or all three null; pack_unit is one of the six containers; pack_size > 0 and finite; pack_rate >= 0 and finite; quantity is a whole number of packs (`mod(quantity, pack_size) = 0`). The Drizzle schema mirrors them. No backfill.
- `quantity`, `requested_quantity`, `fulfilled_quantity` and `received_quantity` stay in the BASE UNIT on every line, and `unit` stays the base unit on a pack line. So dispatch, cost, stock, low stock and counts are untouched. Do not multiply by a pack size anywhere except in `createTradeOrder`.
- A line sold by the piece has the base unit as its `unit` too: `createTradeOrder` copies the price row's `unit` onto the line today, so a per-pack row would label pieces "pack". A container unit is never copied.
- The bill is already the order's `total_amount` (`dispatchTradeOrder` hands it to `recordCharge`), so exact line totals bill exactly; do not touch the dispatch. The writers that work line_total out again from `rate` (commissary/fulfilment.ts, commissary/orders.ts) load own-store orders only (`loadBranchOrder`), which never have packs: pin that with one test.
- `TradeLineDraft` gains `sellBy?: 'pack'` and `packSizeShown?: string`. For a pack line: the typed quantity is a count of packs (whole, above 0); the server reads the pack from the item; no pack, or a size that differs from `packSizeShown`, is refused before any write ("The pack of <item> changed. Check the line and save again."). Stored: quantity = packs x size (refused if it does not fit 3 decimals), pack_unit, pack_size, pack_rate = the typed price or the quoted PACK price, line_total = packs x pack_rate exactly, and rate = pack_rate / pack_size half-up. That `rate` is information only on a pack line.
- Price, size and unit are captured: a later change of the item or the list never changes an order.
- Packs are for sales to OUTSIDE buyers (`external`). An own-store transfer or a sale to another company (`inter_entity`) with `sellBy: 'pack'` is refused in words; those shipping notes compare received pieces with the piece rate and keep doing so.

## 4. Returns
Returns stay in pieces. A return's amount on a pack line = pack_rate x pieces / pack_size, half-up. When a return brings the returned pieces to everything sold on that line, its amount is line_total less what earlier live returns of that line were given, so the whole can never refund a centavo more or less than was billed. Voided returns do not count. Non-pack lines: unchanged.

## 5. Screens
- New order: for an outside buyer, an item with a pack gets a choice beside Quantity: "Pack (6 pcs)" or "Pcs", starting on Pack only when the buyer's price row is marked per pack, else on Pcs (items loaded from the old system already carry a buying pack, such as a 25 kg sack, and must not turn into pack sales by themselves). The price box and its default follow the choice; changing the choice clears a typed price. A muted line says "4 packs = 24 pcs". Own stores and other companies: no choice, as today. A refused save keeps the choice and the typing.
- Order page, printed order and the returns page read "4 packs (24 pcs)" and "324.00 per pack"; the return box says pcs. Every other reader of `l.rate` or `l.unit` for a sale is checked: none may print the piece rate beside a pack count.
- New delivery: picking an item with a pack fills Purchase unit and Conversion from it (still editable, only when the person has not typed them), and a muted line says "2 packs = 12 pcs". Lines keep their own snapshot, as now.

## Tests
Red first, each for the right reason.
Pure: every rule kind, per piece and per pack, with a cost that does not divide evenly; the rounding happens once.
Domain integration: the pack is set, changed, cleared and refused (right, size, unit change, stale form) and one Save stays all or nothing; an order of 4 packs of 6 at 325.00 stores 24 pcs and a line of exactly 1300.00, dispatch takes 24 pieces from stock and bills 1300.00; the same item by the piece still works in the same order; the item's pack and the list change afterwards and the order does not; a stale size, half a pack, no pack, an own store and another company are each refused with nothing written; returns of 1 + 1 + 4 pieces, and of 5 with one voided and redone, end at exactly the billed amount; the CHECKs refuse a half-filled trio and a broken multiple.
Screens: the choice appears only for an outside buyer and an item with a pack, price and hint follow it, wording on order, print and returns, the delivery fill never overwrites typing.
Never raise a violation baseline.

## Not
No pack for a la carte sales, own-store transfers or other companies. No second pack size per item, no pack barcode, no pack in stock counts beyond the line they already print, no change to the menu, the tablets or the website.
