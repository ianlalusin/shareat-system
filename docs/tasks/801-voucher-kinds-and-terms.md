# T-801 | Vouchers that give a percent off, pesos off or free items, with terms

## Why
The owner, 31 December: "improve voucher page add a % discount, peso value, free items, add terms and conditions, templated terms so easy to attach to voucher and can also be edited if needed." He approved the drawing, its rules and the booking the same night: "yes to the voucher drawing and rules, show as discount". Today (T-729) a voucher gives one free a la carte item and has no terms. v1 has no vouchers of this kind.

## 0. Two parts, one branch
- Part A: sections 1 to 5 without screens, the tests for them, and everything that must price or show the amount correctly so nothing disagrees: the tablet's and the diner's pricing input, X, Z, receipts, sales day, refunds. The Issue window keeps issuing one free item through the new shape. Nothing on a screen can make a money voucher yet.
- Part B: section 6 and its tests.

## 1. What a batch gives
- `voucher_batches.gives`: `items`, `percent` or `fixed`; existing rows become `items`. Fixed at issue, never edited.
- `percent`: more than 0 up to 100, at most 2 decimals; optional `max_off` in pesos. `fixed`: pesos, more than 0. Both: optional `min_bill` in pesos. CHECKs hold the shape: an `items` batch has none of these, `max_off` only on `percent`.
- `items`: new table `voucher_batch_items` (batch, a la carte item, qty 1 to 10), 1 to 5 different items. Existing batches get their one item with qty 1. The a la carte trigger moves to this table. `voucher_batches.menu_item_id` becomes nullable and is no longer read or written (kept so the previous release still runs during a deploy).

## 2. Money vouchers on the bill
- The voucher itself is the discount: `status = 'used'`, `used_session_id` set and `used_line_id` NULL. A free-item voucher keeps `used_line_id` (its first line). The shape CHECK allows the NULL. A partial unique index on `used_session_id` where used and `used_line_id` IS NULL holds "one money voucher per bill"; in words: "This bill already has a voucher. Remove it first."
- The amount is worked out in ONE place, `priceSession`, for the server, the tablet and the diner's bill. New input `voucher` (kind, value, maxOff, minBill), new output `voucherDiscount` and `voucherBelowMinimum`. Order: line discounts, then the voucher, then loyalty rewards, then store charges on what is left as today. Percent = half up to the centavo of the goods after line discounts, then `maxOff`. Never more than what is left, and never into the VAT-exempt share (the same cap a reward has). VAT follows as for a reward.
- The minimum is compared with the goods after line discounts, before rewards and store charges. Using the code below it is refused: "This voucher needs a bill of at least {minimum}. This bill is {amount}." If the bill drops below it later, the voucher takes off 0.00 and `voucherBelowMinimum` is true.
- It never shares a bill with a senior or PWD discount, both ways round, under the table lock, like a reward (loyalty/redeem.ts and pos/discounts.ts): "A voucher can't be used on a senior or PWD bill." and "This bill has a voucher on it, and a voucher can't be used with a senior or PWD discount. Remove the voucher first." Free-item vouchers are not affected. A loyalty reward and other discounts may be on the same bill.
- It never gives change. A bill it brings to 0.00 closes with no payment, exactly as a covering reward does.
- Paying with `voucherBelowMinimum` is refused: "This bill is below the {amount} minimum for its voucher. Add to the bill or remove the voucher." The tablet says so and Pay is off. A sale that really sat in the offline queue is recorded, never refused: the voucher took off 0.00, so it is given back (audit `voucher.freed`, why `below_minimum`).
- The voucher settled with the sale is exactly the one the bill was priced with; otherwise the sale rolls back in words (loyalty/settle.ts, audit C1).
- `removeVoucher(sessionId)` is a new domain call: under the table lock, on an open bill only, it gives the money voucher back (`freeUsed`, audit `voucher.freed`, why `removed`). Voiding an unpaid table gives it back through `freeVouchersOfSession` as today.
- Checking, using and removing need `record_sale` and are online only. Not on a website order.
- A tablet whose total does not have the voucher yet: the sale is recorded at the server's price and audited as `pos.sale_recompute_mismatch`, exactly as for a reward today; no new refusal, because the money was already taken. To keep it rare, after Use and Remove the tablet reads the table again before the window closes, so Pay never opens on the old bill.

## 3. Free items
- Using the code adds one 0.00 line per item with its qty, all or nothing: one item off the menu or sold out refuses the whole voucher and names it.
- Removing lines from an unpaid bill gives the voucher back only when none of its lines is left; when the line in `used_line_id` goes first, it moves to a line that is left. A served line stays refused, as today.
- The stock cost still goes to 6650 per voucher (sale-usage.ts already groups by voucher).

## 4. The books and the reports
- New column `voucher_discount numeric(14,2) NOT NULL DEFAULT 0` on `pos_sales_receipts`, `pos_day_closes` and `sales_days`, with the CHECKs `loyalty_discount` has; the receipt identity becomes total = subtotal - discount_total - voucher_discount - loyalty_discount. `sales_days_check_figure_lock` (latest body: 0368) freezes it; `franchise_sales_daily` (latest: 0337) subtracts it as it does the reward.
- `routeSalesDay` puts it on the collected side and posts Dr 4920 "Vouchers redeemed" (contra-revenue), memo "vouchers redeemed (POS)". 4920 goes from reserved to active in the migration and in the seed; update the tests that list the reserved accounts. Never 4900, 4910, 4950 or 6650.
- Grep `loyaltyDiscount` and `loyalty_discount` over the whole repo and carry the voucher beside every one: receipt paper, X and Z reading and slip ("VOUCHERS", left out when zero), Z rebuild and its check, the v1 comparison figure, the sales day page ("Vouchers (POS)"), replay matching, refunds. A refund shares reward + voucher over the lines (`effectiveNets`), so refunding everything gives back exactly what was paid. After payment a voucher stays used, also after a full refund.
- docs/POSTING-PATTERNS.md: `sale.voucher-discount`, with an example, after `sale.loyalty-redeem`. docs/GLOSSARY.md: `voucher_discount`, and 4920 in the contra-revenue row. Then `npm run toc` and `node scripts/build-ask-knowledge.mjs`.

## 5. Terms
- `voucher_batches.terms`: text, optional, up to 2,000 characters. Fill-ins `{last day}` and `{minimum}` are filled when shown; a line with `{minimum}` is left out when there is no minimum; any other `{...}` is refused at save, naming it.
- New table `voucher_terms_templates` (org, name 1 to 60 characters, unique among active ones ignoring case, body, active). Choosing a template copies its text into the batch, so a later change to a template never changes an issued voucher.
- The migration adds two starter templates to every organisation, each line on its own row. "Promo": "Use once, until {last day}." / "Minimum bill: {minimum}." / "One voucher per bill." / "Not valid with a senior or PWD discount." / "Cannot be changed to cash." "Complaint": "With our apology. Use once, until {last day}." / "One voucher per bill." / "Cannot be changed to cash."
- The terms of an issued batch can be edited on its page. The window says: "Cards already printed keep the old terms." Audited; the only column of a batch that may change (column grant).
- Terms are words for people. The rules in section 2 are enforced from the batch's own fields, never read from the terms.

## 6. Screens (shared components, docs of the design checklist parts A and B)
- /vouchers, "Issue": first the shared `Segmented` with Free items, % off, Peso off; then only that kind's fields; Name, Why, How many codes, Last day, Stores; then the template picker with a "Save template" button and the terms box, already filled from the "Promo" template (the "Complaint" one when Why is Complaint, unless the box was edited). "Save template" asks for a name, starting with the chosen template's; the same name updates that template and the window says so. Free items: rows of item (the existing pick-by-name box) and quantity, "Add item" up to 5. A refused save keeps everything typed.
- /vouchers, "Templates" button: a window with the templates, Add, Edit, Retire.
- The lists: "Free item" becomes "Gives" ("10% off, up to ₱300", "₱200 off", "2 x Item A, 1 x Item B"); "Taken off" (the vouchers' share of paid receipts) beside "Food cost", in the batch list, the batch page and the month table (by the receipt's business date). The CSV gets the same words. One function writes the "Gives" words for every screen and paper.
- Printed card: what it gives, QR, code, last day, minimum, then the terms in small print. A card never breaks over two pages.
- POS "Voucher" window: type the code, "Check" shows what it gives and its terms, then "Use voucher". Check is a new read-only domain call that runs the same judgement as using it and writes nothing. A money voucher already on the bill shows there with its amount and "Remove".
- The bill, the payment screen, the printed bill and receipt, and the diner's bill show "Voucher: 10% off" with the amount; staff papers may show the last 4 characters of the code, the diner's bill none. The diner role reads it through a view like `diner_bill_loyalty`, without the code.

## 7. Tests (written first, red for the right reason)
- Pricing: percent with and without a cap, rounding, fixed above the bill, minimum just below, exactly at and above, voucher with a reward and a store charge, VAT and non-VAT store; the server, tablet and diner's bill agree to the centavo.
- Each refusal in sections 2, 3 and 5 changes nothing. Two cashiers using one code at once; two vouchers on one bill at once; a senior discount and a voucher added at once. A tablet that sends the total without the voucher.
- Unpaid void and Remove give it back; a paid and a refunded bill keep it used. The queued sale below the minimum.
- A full day: sale, X, Z, sales day, journal (Dr 4920, balanced), a partial and a full refund, the frozen figure lock, the franchise net.
- Free items: 2 items with quantities, one sold out, one line removed, all removed, cost in 6650 once per voucher.
- Existing T-729 vouchers and codes still work after the migration (backfill test with an old-shape batch).
- Templates: org isolation (RLS), no `manage_vouchers` refused on every new action, an edit after issue leaves the batch alone, unknown fill-in refused. `record_sale` missing refused on Check, Use and Remove.
- Codes never appear in a log or an audit row, also not from Check.
- `voucher_batch_items` is classified `purge` like the batches; `voucher_terms_templates` is `keep` (it is a setting). Both in the RLS registry.

## Not
A voucher for a package or refill, a voucher sold for money (2145), sending codes by message, vouchers in the diner app or on website orders, a limit per customer, editing what an issued batch gives, combining two money vouchers, starter templates for an organisation made after this migration.
