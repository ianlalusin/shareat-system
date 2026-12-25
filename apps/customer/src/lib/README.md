# apps/customer/src/lib

## Overview

Cart operations, Money display, request ids and live data loading.

## Interface

- cart.ts exports Cart, MAX_QTY, emptyCart, setQty, addItem, removeItem, cartCount and toOrderLines.
- refills.ts exports groupRefills (T-738 rule 9: served refills summed per item, add-ons and unserved refills left as they are).
- format.ts exports peso; ids.ts exports newId; use-live.ts exports LiveState and useLive.
- cart-view.ts exports lineUnit and cartSummary (display figures for the cart bar and cart screen). refill-wait.ts exports clock, remainingMs (the countdown clock; it starts from the server's `retryAfterMs`, never a parsed sentence). qr-token.ts exports tokenFromScan. use-countdown.ts and use-online.ts are small hooks. motion.ts also exports stagger.
- demo-banner.ts exports showDemoBanner(pathname, source): true only on the sample fixture and off /lobby paths; never on a production build.

## Invariants

- Cart helpers return new structures and carry item ids/quantities rather than prices; finite quantities are floored and capped at 20.
- useLive only loads once a session exists and ignores asynchronous results after unmount.

## Side Effects

- Cart and Money helpers have no external writes; newId reads browser crypto or time/random fallback.
- useLive invokes the injected CustomerData loader and optionally subscribes to session order changes; cleanup unsubscribes.

## Verification

- From the repository root: `npm test -w @shareat/customer`. This app has its own Vitest configuration; the root unit project excludes it.
