# prices

## Overview

The one Prices page, `/prices?tab=menu` (T-701). S1 ships the Menu tab only: the old `/menu/prices` screen, moved whole, with Cost and Margin columns.
`/menu/prices` redirects here keeping its query string. `tabs.ts` is the tab list; a tab shows only to someone who holds its capability (R8), and the page needs at least one.

## Interface

- Page route `/prices` (`?tab=menu`, `?store=`, `?q=`).
- [actions.ts](./actions.ts) — `setPriceAction`, `withdrawPriceAction`, `cancelScheduledPriceAction`, `setOptionPriceAction`, `cancelScheduledOptionPriceAction`; each returns to `/prices?tab=menu&store=`.
- [page.tsx](./page.tsx) — `PricesPage`.
- [tabs.ts](./tabs.ts) — the tab keys and which capability opens each.

## Invariants

- Acting identity comes from `requireActor` / `requirePageAccess`. Every write is gated again in the domain (`set_menu_price` at the store).
- Cost comes from `variantCostsFor` (db repo `menu-cost.ts`), which reads `costBasisFor`; the page never computes a cost itself.
- The route exports `dynamic = 'force-dynamic'`.
