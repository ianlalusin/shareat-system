# apps/customer/src/app/account

## Overview

The diner's loyalty card at /account (T-734 S3): sign up, sign in, my card (points, held, history), the rewards of the table's store, Get code / Cancel code, "Use my card at this table", sign out.

## Interface

- Default Page: signed out shows sign-in / sign-up tabs; signed in shows the card. All data comes from `/api/diner/member/*` through `src/data/http-member.ts`.

## Invariants

- The server decides everything: the store is the table's store (signed table pass + database), the member is the signed `diner_member` cookie. The page keeps no password, no points and no phone.
- Sign-up needs the privacy notice ticked; the notice text and its version come from the server (`LOYALTY_CONSENT`), so the words shown are the words recorded.
- Replies are the server's plain sentences; a wrong phone and a wrong password read the same.
- Motion is the shared kit in globals.css (sx-rise / sx-pop / sx-press): 150-300 ms, transform and opacity only, off under prefers-reduced-motion.

## Side Effects

- Sets and clears the `diner_member` cookie (HttpOnly, path /api/diner) through the routes; nothing else is stored on the phone.

## Verification

- apps/customer/src/server/diner/__tests__/diner-member-routes.test.ts (the routes); packages/domain/tests/integration/t734-diner-member.test.ts (the database).
