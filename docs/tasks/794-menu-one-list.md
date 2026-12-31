# T-794 | Menu: one list, a row per category that opens to its items, with quick edit

## Why
The owner, 31 December: "better if on menu page the category is a single compact row with all buttons on its row then it is collapsible to show items under this category 1 item 1 compact row with quick edit fields and buttons. like v1 but better than that". He approved a mock with both price boxes in each item row. v1's store menu page has the price boxes in the row but its category headings cannot be closed and the column names repeat all the way down.

He added the same day: a first price fills the other one and never switches anything on (T-797), and screens must use the shared components (components/ui), for simplicity and tidiness. A shared part that looks wrong is fixed in the shared part, never hidden or restyled for this page.

## 1. The list (À la carte tab, `?tab=items`)
- One row per ACTIVE owner category, in menu order: open/close button with a chevron, the name, the count ("5 items", "1 item", "No items") and, when any, "2 need setup". On the right, for people who manage the menu: Add items, Arrange (link to /menu/arrange?category=<id>), Edit (the T-793 window: rename, and Retire by typing the name). Each is an icon with its word, white with a border.
- The name part is a real button with aria-expanded and aria-controls. The three buttons are beside it, never inside it. A closed category's items stay in the page but `hidden`, so ticks and typed text survive closing.
- The first category starts open, the others closed. A search, or any chip other than All, opens every category that has a match and leaves out those with none. One "Open all" / "Close all" button above the list. The open state survives a save, a rename and a move on the same page; a reload resets it.
- An open category shows the column names once, then one row per item. Closed ones show no column names.
- Empty active categories are listed only for people who manage the menu, only on All with no search.
- "Not on the menu yet" becomes the first collapsible row in the same style (starts open), same content and rights as now.
- The count is of ACTIVE à la carte items in the category, as the Retire rule counts them. When some are not listed (no stock link, wholesale only), the open category ends with one muted line: "2 more items are not listed here." with the existing link to the full list.
- Chips: the five of today plus "Retired". Retired shows retired categories (Retired badge, no buttons) and retired items (name as a link, Retired badge, no controls).

## 2. The item row
Desktop columns: Item | Store price | Online price | Kitchen | On | Online | Sold out | Edit. One line, about 40 to 48 px high. Item holds the batch tick box and the status dot (as now), then the name and the sold-out badge. "On" keeps its full name for screen readers. Edit is pencil + word and opens /menu/items/<id>. The Category column goes: moving an item stays in Add items, in the batch bar's Move and in the item page.
Edit is the shared white button with its icon and the word (no round black icon: `EDIT_LINK` goes); its column is 5.75rem wide.
Narrower: Kitchen, then Online, then On move behind the ⋯ button, with container queries as the list does now. Phone: line 1 name and status; line 2 Store box, Online box, Sold out, ⋯ (On, Online, Kitchen, Category, Edit). No sideways scroll at 360 to 390; tap targets 44 px on touch widths. A long item name wraps to two lines at most in its own column and never pushes a box out.
The three-controls-a-row test keeps its limit for phones and for every other list; this desktop list is a named exception the owner approved.

Who sees what is unchanged: staff get Sold out only and read the prices as plain text; Online, On and both boxes need the price right (`priceLock` / `mayFlip` reasons as now); Kitchen needs the kitchen right; category buttons, Edit and Move need manage_menu. The server checks stay as they are.

## 3. The price boxes
Both: Enter saves, leaving the box saves, Escape puts the old value back and must NOT save (Escape blurs the box: the blur must see the reverted value). An unchanged value writes nothing. One save at a time: Enter followed by the blur is one call. A refusal stays under the box in words with the typed text kept. While a box is idle it follows new values from the server (saving a store price must refresh an online price that follows it); a refresh never overwrites typing in progress. Saving on leave is for this list only; other users of PriceCell keep Enter only.

- The live online box never puts an item online: on a stale page it is refused ("This item is not online now. Reload the page.").
- A typed price is above zero, and a typed store price is a whole peso (online may have centavos; an unchanged old figure may be saved again). A typed, unsaved store price that is not a whole peso blocks On.

Store price
- The Prices page owns a second record per item and store: the pricing rule (`activeSource` cost_rule or manual, manual cost, markup, and whether a size copies the main item's price). `quickPriceAction` writes around it, so this box does NOT use it. Packages keep `quickPriceAction` unchanged.
- Item ON, one plain price, priced by hand: a new domain function `saveQuickStorePrice(actor, { storeId, variantId, amount })` in cost-pricing.ts, called by a new small action. It authorizes set_menu_price first, reads the saved rule, and calls `saveVariantCostPricing` with activeSource 'manual', the typed price, and the rule's own manualCost, costRuleMode and costRuleValue passed back unchanged (that save overwrites the whole rule, so leaving them out would erase them). So sizes that copy the main price move with it, a size given a different price stops copying, and prices are whole pesos, exactly as on /prices. The toast says how many sizes moved: "Price saved. 2 sizes updated too."
- `saveQuickStorePrice` refuses in words, before any write, when the item is not on sale at the store now ("This item is off. Switch it on first."), when its counter price is by hour or a bundle, and when its rule is cost_rule. The screen may be stale; the server decides.
- Priced from cost (activeSource cost_rule): no box, on or off. Show the price as a link to /prices like "By hour", with the rule in words as its title ("Cost + 50%"). A price waiting for Apply shows the live price with a small "New cost" badge. The On switch works as today; with no price known it stays blocked: "Set a price on Prices first."
- A size that copies the main item's price has a normal box; its tip says "Copies the main item's price".
- An off item with only another store's price (`prefill` other_store): that price is the box's placeholder with the tip "Price at <store>", not a set price.
- Item OFF: the box saves the price through `keepMenuPrice` and the item stays off. The On switch then sends the price in the box. With no price typed or known, On stays blocked: "Type a price first."
- More than one menu hour, or a bundle row: no box. Show the text "By hour" (or "Bundle") as a link to /prices?tab=menu&store=<id>&q=<name>, with every price in its title. On and Online work as now.

Online price
- Online off: the box shows its price while off (`offPrice`, T-797), muted, or is empty. Typing saves it through `keepMenuPrice`; it never puts the item online. Tip: "Not online yet. Switch Online on to sell it."
- Switching Online on uses that price as the item's OWN online price (`own`, below); with none, "same as store" as now. It still needs the item on at the counter ("Switch the item on first.").
- Online on: the box shows the amount customers pay. When it follows a rule, the rule in words ("Store + ₱5", "Same as store") is the tip and part of the accessible name.
- Typing an amount sets the item's OWN online price: a new `OnlineRule` kind `{ kind: 'own', amount }` through `onlinePriceAction` and `setOnlinePriceRuleBatch`, written as the `fixed` online row the database already allows. Same gate, same all-or-nothing, same audit, unchanged value writes nothing. The amount is parsed by the domain's own money parser; negative or non-number text is refused in words.
- Emptying the box = same as store: the SCREEN sends `{ kind: 'same' }`, never an empty `own`. An amount equal to the store price stays an own price: only an emptied box follows the store. The domain refuses `own` with a blank amount.
- A channel that is off but has a price scheduled: no box, the scheduled price and its date as text linking to /prices (`keepMenuPrice` refuses there). The same for an off item that last sold by hour or as a bundle.
- By hour, bundle: no online box. Show the online price as text linking to /prices, like the store price. The domain refuses `own` for a variant whose store price is by hour or a bundle, so one amount is never written to every menu hour. An item priced from cost, with one plain price, does get the online box.
- Switching Online off and on again brings back an own price or the "same as store" rule; another followed rule ("Store + 5") comes back as "same as store", and the switch's tip on such a row says so before it is used. If the store price was saved while it was offline, the copied price (T-797) comes back as its own price: the owner ruled that the two prices stay separate.
- Every switch on `OnlineRule` or on `ruleToOffer`'s result must handle `own` (the preview, the "already the same" check, ruleToFields / ruleFromForm). The Online window on /prices still keeps an own price untouched when nothing is chosen, and the batch bar does not offer `own`.
- "Set a store price on /prices first." becomes "Set a store price first."

## 4. The Categories tab goes
Setup keeps Hours, Kitchen stations, Flavours. `?tab=categories` (bookmarks, /menu/catalogue redirects, links in the app) lands on the À la carte tab: no filter -> All, norule -> Needs setup, notoffered -> Off, retired -> Retired. Every category action returns to the À la carte tab at the same store. A refused rename reopens its Edit window with the typing and the reason; a refused Retire shuts it and the page says why (T-793 behaviour). "+ Category" and "+ Item" stay in the header. Delete the code, css and tests' markup that only the old tab used.

## Tests
Red first, each for the right reason. New: open/close and its default; search and chips open the matches; closed items keep a typed price and ticks; the count, needs-setup count and not-listed line; the exact controls per role (staff, price-only manager, admin); every box rule above, one test each, above all: Escape does not save, Enter then blur is one call, an OFF row's typing saves the price and leaves the item off, By hour, bundle and priced-from-cost rows have no store box, idle boxes refresh, typing survives a refresh. Domain integration for `saveQuickStorePrice`: the manual cost and markup on the rule survive the save; sizes that copy move and others do not; a size given its own price stops copying; refused without set_menu_price, for an off item, a cost_rule item, a by-hour and a bundle price, each writing nothing. Domain integration for online: `own` writes one fixed online row at that store only, is refused without set_menu_price, on a package, on a by-hour or bundle item, at a bad amount, and with one bad item in a batch writes nothing; the store price then changes and the own price stays while a rule row follows. Redirects of the old tab. Update old tests keeping what each protects. Never raise a violation baseline.

## Not
No change to /prices, packages, refills, flavours, hours, kitchen, the item page, the tablets or the website. No bulk price typing, no drag to reorder here, no saved open state.
