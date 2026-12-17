# T-701 — One Prices page: every price as Base + Rule

Status: SPEC (BOSS, 11 Dec 2026). Source: Ian with ADVISOR, 11 Dec. Discovery: Haiku trace on origin/main, 11 Dec (below).
Queue: after T-699, T-687 S5-S14 and T-663 unless Ian moves it. Sonnet builder; impeccable skill for the UI (standing).
UI rules: tables on desktop and tablet, the same rows as stacked cards only at phone width (Ian, 11 Dec);
compact (1 Dec); one Edit per record; busiest tab first; no arrows on buttons; 44px taps; T-672 one-page/tabs/inline-row pattern.

## What exists (keep, move, do not re-invent)
- Menu prices: /menu/prices (page.tsx + actions.ts), domain packages/domain/src/menu/pricing.ts. Per store, per variant,
  Store/Online channel, future-dated prices (setMenuOffer effectiveFrom, no back-dating :218), cancel a scheduled price before
  it starts (cancelScheduledOffer :301), withdraw one channel (withdrawMenuOffer :262), "Sell online" switch, ±% / ±₱ over the
  store price, bundles, daypart pairing, copy prices from another store. Capability set_menu_price, store-scoped.
- Branch price: item_pricing + computeBranchPrice (packages/domain/src/items/branch-price.ts:86), modes fixed | fixed_markup |
  percent_markup, set by setItemPricing (items/index.ts:1492), UI ItemPricingFields.tsx on the item page. manage_price_lists.
- Commissary transfer rate: NOT typed per order. resolveBranchRateDetail (commissary/orders.ts:204-222): branch price first,
  else the commissary offering's manual_cost (commissary/catalogue). Packing may state an override (fulfilment.ts:138-165).
- Customer price lists: priceLists + priceListItems (packages/db/schema/customers.ts:116-139), per-item rows only, modes as
  above. isDefault picks the list for a customer with none; it sets no price. Each order line freezes its rate (row 328).
- Cost: ONE function, costBasisFor (packages/db/src/repo/items.ts:1452): latest production unit cost, else the linked slab's
  landed cost, else own landed cost (newest two bills, fee share included, max). Production already costs a made item from its
  ingredients plus labour (production/index.ts:583-704).

## Rulings
R1. One route `/prices` with three tabs, `?tab=menu|branch|setups`: Menu (diners), Branch (own stores, from the commissary),
Price setups (wholesale customers and the franchise; Ian 11 Dec: the tab and its screens say "Price setups", the database keeps price_lists). /menu/prices and /customers/price-lists redirect to the matching tab
(keep their sub-routes working by redirect, e.g. a list id -> `?tab=setups&setup=<id>`). The Menu page keeps menu SETUP only.
The item page keeps a read-only "Branch price ₱X (cost + 10%)" line with a link to the Branch tab; its edit fields move
(one Edit per record: the price is edited in one place). The commissary catalogue keeps manual_cost (it is the commissary's
fallback cost, not a price); the Branch tab shows it read-only as the source when an item has no branch price.

R2. Every row reads: Item | Base | Rule | Final price | Cost | Margin. Cost = costBasisFor; Margin = Final − Cost and %.
"No cost yet" when costBasisFor has none. Table on desktop/tablet, stacked card per row on phone.

R3. Base is always **Cost** (costBasisFor), which INCLUDES labour (Ian 11 Dec: "keep labour in" — slicer pay per kg, recipe standard labour per batch, or a typed labour figure; production/index.ts). Every price is either Fixed (typed by hand) or Cost + ₱ / Cost + %. Ian 11 Dec dropped the "branch price" base: no `basis` column anywhere.

R4. Rules, reusing the existing modes: Fixed ₱ | Base + % | Base + ₱ (negative allowed for discounts). Rounding: the existing
house rule in computeBranchPrice; the builder reuses it, never a second rounding.

R5. Price lists get a LIST DEFAULT rule (migration, next free number at build time): `price_lists.default_mode`,
`default_rate` — all nullable together (CHECK: all set or all null). Per-item rows are
optional exceptions. Ian 11 Dec: a NEW setup is created as name + rule (rule required in the create form, so a new setup can never leave an item unpriced); existing lists with no default keep working from their item rows and show "No rule yet — add one". Price resolution for a customer order line: item row, else the list default, else refuse in words
("<Item> has no price on <List>. Add it to the list or set the list's default rule."). The rate is still frozen on the line.

R6. Made-in-house items: no special case. costBasisFor already returns the latest production cost. An item with no cost yet
can only be priced Fixed; a cost-based rule on it refuses in words ("<Item> has no cost yet. Type a price, or produce or buy it first.").

R7. Menu tab: the /menu/prices screen moves in whole — Store/Online grid, scheduled prices and cancel, withdraw a channel,
Sell online, bundles, daypart pairing, copy from another store. Diner prices stay TYPED (or ±% / ±₱ over the store price as today),
with Cost and Margin columns added. Ian ruled 11 Dec: "no, keep diner prices typed by hand" — diner prices never follow cost automatically; no S4.

R8. Permissions stay per tab: Menu = set_menu_price at the picked store (store picker, held-store rule); Branch and Price lists
= manage_price_lists. A tab the person cannot use is hidden; the page needs at least one. No new capability.

R9. Audit: reuse the existing audit actions of each writer; the list default rule writes `price_list.default_rule_set`
(before/after). Catalogue entry added.

R10. Bible row 328 wording is wrong ("item cost or the branch price"; quote.ts calls it "delivery cost"). The builder appends a bible row: the basis is cost = costBasisFor (labour included), never the branch price; fixes the quote.ts comment.

## Slices (one PR each)
- S1 Page + Menu tab (no migration): /prices shell, tabs, Menu tab = moved /menu/prices with Cost/Margin columns, redirects.
  Nothing on the old screen may be lost: a checklist test or screenshots before/after of every control.
- S2 Branch tab (no migration): table of items with branch price rows (Base/Rule/Final/Cost/Margin), source column for items
  priced by the commissary's manual_cost, inline edit via setItemPricing; item page edit fields replaced by the read-only line.
- S3 Price setups tab + list default rule (MIGRATION): R3-R6, R9, R10; quote resolution order and its refusal.

## Tests (each refusal proven; mutants killed)
list default used when no item row; item row beats default; no row + no default refuses; cost rule on a no-cost item refuses;
a cost change moves NEW quotes while a frozen order line does not move; CHECK all-or-none on the
default columns; Menu tab hidden without set_menu_price, Branch/Lists hidden without manage_price_lists; a manager at Lipa cannot
price Malvar; redirects land on the right tab. Mutants: default ignored; item row ignored; freeze broken; tab gate removed.

## Gates
Typecheck whole repo; unit; integration for the touched domain/db files; S3 (migration) = full suite on a fresh gate DB (CI).
Screenshots 1280 + 390 of each tab (table vs cards) on a throwaway _test DB, seed pattern shareat-coord/reports/screenshot-seed-pattern.ts.txt.

## R11-R12 (Ian, 12 Dec: "yes add both to T-701")
R11. **Starting cost per item.** Every item can carry a hand-typed starting cost (pesos, its date and who set it; changes audited, action `item.starting_cost_set`). costBasisFor (packages/db/src/repo/items.ts ~1452) uses it ONLY as the last step: made -> linked item's deliveries -> own deliveries -> starting cost. A real production or delivery cost always wins once it exists. The row's Cost column says where the cost came from ("Starting cost, set 12 Dec by Ian"). Shown and edited on the item and on the Branch tab (One Edit per record). Migration in the slice that builds it (number from BOSS); capability: the one that edits branch prices (manage_price_lists / set_menu_price per R8 — the builder confirms which and STOPs if neither fits). Removes the "no delivery has landed yet" dead end: Cost + % and Cost + ₱ always have a base once a starting cost is typed. The commissary offering's manual cost stays as today's per-commissary fallback (do not remove it in this task; note any overlap).
R12. **Lipa carry-over.** The Lipa v1 -> v2 move copies each item's last landed delivery cost from v1 (v1's last receive cost per item, read-only from ERP-rebuild data/ETL) into the starting cost, dated the v1 delivery date, set by "v1 carry-over". A one-off script in packages/etl with a dry run that lists item, v1 cost, v1 date, and items with no v1 cost (those stay blank for a person to type). Run by BOSS on production only after Ian sees the dry-run list.
