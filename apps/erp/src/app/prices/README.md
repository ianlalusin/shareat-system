# prices

## Overview

The one Prices page, `/prices` (T-701). S1: the Menu tab (the old `/menu/prices` screen, moved whole, with Cost and Margin columns). S2: the Branch tab (`?tab=branch`, manage_price_lists): every active item sold wholesale, plus any item with a rule or a commissary manual cost, as Item / Base / Rule / Final / Cost / Margin plus a Source column naming each commissary's manual cost (an item with no rule yet reads "No rule yet"; its Edit sets the first price); one Edit per item through `setBranchPriceAction` -> `setItemPricing`. The item page keeps a read-only "Branch price ₱X (cost + 10%)" line linking here.
`/menu/prices` redirects here keeping its query string. `tabs.ts` is the tab list; a tab shows only to someone who holds its capability (R8), and the page needs at least one.

## Interface

- Page route `/prices` (`?tab=menu`, `?store=`, `?q=`).
- [actions.ts](./actions.ts) — `setPriceAction`, `withdrawPriceAction`, `cancelScheduledPriceAction`, `setOptionPriceAction`, `cancelScheduledOptionPriceAction`; each returns to `/prices?tab=menu&store=`.
- [page.tsx](./page.tsx) — `PricesPage`.
- [tabs.ts](./tabs.ts) — the tab keys and which capability opens each.
- [BranchTab.tsx](./BranchTab.tsx) — the Branch tab: rows from `listBranchPriceRows` (db), cost from `costBasisFor`, price from `computeBranchPrice`; `setBranchPriceAction` is in actions.ts.

## Invariants

- Acting identity comes from `requireActor` / `requirePageAccess`. Every write is gated again in the domain (`set_menu_price` at the store).
- Cost comes from `variantCostsFor` (db repo `menu-cost.ts`), which reads `costBasisFor`; the page never computes a cost itself.
- The route exports `dynamic = 'force-dynamic'`.
