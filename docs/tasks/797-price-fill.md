# T-797 | A price set while not on sale; the first price fills the other one

## Why
The owner, 31 December, on the Prices page: "once store price is set make online copy it on save when item has no set price yet and vice versa only when no price is set up yet. it does not toggle online on automatically it just set price". Today a price exists only as a live `menu_offers` row, and a live row IS "on sale", so a price for something switched off needs its own place.

## 1. Where it is kept
- Migration 0372: two nullable columns on `menu_variant_pricing_rules`, `kept_store_price` and `kept_online_price`, numeric(14,2), each with a finite and a not-negative CHECK. Nothing that sells reads them: tablets, diner app, website, orders and receipts keep reading live offers only. A test proves a kept price puts an item on sale nowhere.
- A row created only to hold a kept price has active_source 'manual' and inherit_main_price true, which reads the same as having no row. `upsertPricingRule` never touches the two columns; a new repo function writes them alone.
- Scope everywhere below: a la carte items, the all-day plain price (no menu hour, no bundle). Everything else behaves as now.

## 2. One meaning of "has a price"
- `offPrice` of a channel the item is not on sale in = its kept price; else the amount of the last all-day row that was live there, when that row was a plain amount; else none. (A last row that followed the store, "Same as store", gives none.) One function, used by the fill, the screens and the loader.
- "Last row" means the newest ever live at any menu hour: if it was by hour or a bundle, the channel HAS a price (never filled, by save or backfill) but `offPrice` is none unless one was kept.
- Fill: when a plain all-day amount is saved for one channel, the other channel gets that amount as its kept price ONLY IF the other channel is not live, has nothing scheduled, and has no `offPrice`. It writes no offer. It happens inside `setMenuOffer`, in the same transaction, whatever the start date of the saved price, so the Prices page, the cost window, copied sizes, Add items and copy-from-store all get it. An online rule row ("Store + 5") has no amount and fills nothing.
- It is a copy made once. Later changes to one price never move the other.
- `setMenuOffer` clears the kept price of the channel it writes, whatever the start date. `withdrawMenuOffer` is not changed: the last live row still gives the price.
- `keepMenuPrice(actor, { storeId, variantId, channel, amount })`: sets the price of a channel the item is not on sale in, and fills the other one by the same rule. `set_menu_price` first, then the same per-variant lock `setMenuOffer` takes, then the checks, so a switch-on at the same moment cannot slip between. A la carte only. Refused in words, before any write, when that channel is live now or has a scheduled price, or when the item's newest counter price, live or past, is by hour or a bundle. Same amount parser as `setMenuOffer`; a blank amount clears it. Audit with the existing `menu_offer_set` action, before and after. T-794 is its first screen; until then it needs an entry in the caller ratchet with that reason.
- A size with a kept store price has a price of its own: the main item's save never writes it, and it does not read as "copies the main price". Do this where `sizeFollowsMain` gets its input, so the save, the apply and the screen agree.

## 3. Backfill, in 0372
Items priced before this release get the same fill once: for each store and a la carte variant with a live all-day plain amount in one channel and no `offPrice`, nothing live and nothing scheduled in the other, set the other kept price to that amount. `updated_by` = the person who set that price. Existing pricing-rule rows keep every other column. Look at how earlier migrations write data past FORCE ROW LEVEL SECURITY and do the same; prove on a database with rows of two organisations that it fills the right ones and only those.

## 4. Screens
- Prices page: a channel that is not on sale shows its `offPrice` in muted text with "Not online" (or "Off") under it; with none, "Not online" / "Not set" as now. Its price form starts from that amount. Saving in that form still puts the item on sale in that channel, as today. Margin and cost keep using the live store price only.
- The store menu loader (`formSlots`, `prefill`) for an a la carte item that is off: the kept store price as ONE all-day slot, else as now. Another store's price stays a suggestion: it is not a set price and fills nothing, and the Prices page never shows it.
- An a la carte item that is off and never had a by-hour price at this store gets one all-day slot, also at a store with menu hours, so anyone who may price can switch it on at one price (today the row asks for a price per menu hour and a super admin). One that had by-hour prices stays as now.

## Tests
Red first, each kills one wrong version. Integration: first store price fills online, first online price fills store; neither goes on sale; a channel with a kept, live, last-live or scheduled price is not overwritten; a second change of one never moves the other; an item once online as "same as store" and switched off is filled; copied sizes fill their own online price; a size with a kept store price is left alone by the main item's save; off then on gives the same amount; the other store is untouched; packages, by-hour and bundle prices fill nothing; copy-from-store fills only the target store; `keepMenuPrice` refused without set_menu_price, on a live channel, on a package, on a by-hour item, each writing nothing; two connections, one switching on and one keeping a price, end with the live price and no kept one. The backfill. Unit: the Prices cells and form start values; the one-slot rule.

## Not
No change to when an item goes on or off sale, to packages, refills, flavours, option prices, the tablets or the website. No link between the two prices after the copy. No kept price in copy-from-store.
