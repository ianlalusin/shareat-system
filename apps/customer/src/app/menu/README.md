# apps/customer/src/app/menu

## Overview

The diner's live menu at /menu (T-722, diner app C2): category tabs in ERP order, item cards with an optional square photo, a Refills tab for a table sold a package, and an option sheet for sizes and choice groups.

## Interface

- Default Page wraps MenuScreen in RequireSession; `useMenu` (lib/use-menu.ts) loads `getMenu`, then polls `getMenuHash` every 30 seconds while the page is visible and re-reads the menu only when the hash changed.
- `option-sheet.tsx` is the add sheet: a size, then each choice group with its own minimum and maximum (rules in lib/menu-pick.ts).

## Invariants

- A sold-out item stays on the list, greyed, and cannot be added. A card with no photo is a clean text card (no placeholder art).
- Refills display Included; displayed prices are display only (the server prices in C3) and are never copied into order lines.
- A cart line is the item plus the size and choices picked (`lib/cart.ts` `Pick`); cart quantity updates use the shared provider helpers.

## Side Effects

- Reads the menu and its hash through `CustomerData`; changes provider cart state through addToCart/setCartQty; no order is sent from this screen.

## Verification

- From the repository root: `npm test -w @shareat/customer`. This app has its own Vitest configuration; the root unit project excludes it. The rules behind the menu are tested on PostgreSQL in packages/domain/tests/integration/t722-diner-live-menu.test.ts.
