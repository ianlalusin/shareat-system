# tablet-setup

## Overview

Guided set-up of a store tablet at `/tablet-setup` (T-766 S1: the usual way to link a tablet is now **Add tablet** on the Tablets page and **Scan code** on the tablet; this sign-in path stays as the fallback and gives the tablet its number the same way) (T-667 S3, Ian 30 Nov 2026). Done on the tablet itself: store, name, job (Cashier until S7), one sentence that says what will happen, **Done**.
A tablet that is already set up stays set up: the page reads the device cookie first and shows one sentence, no form; remove the tablet on the Tablets page to release it.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/tablet-setup`.
- [actions.ts](./actions.ts) — `setUpTabletAction`.
- [page.tsx](./page.tsx) — `TabletSetupPage`.
- [TabletSetupForm.tsx](./TabletSetupForm.tsx) — the client form (app check, store, name, summary, Done).
- [app-check.ts](./app-check.ts) — the User-Agent check (advisory only).

## Invariants

- The device cookie is read BEFORE any session or capability check; a live tablet gets the refusal sentence and no form. `setUpStoreTablet` refuses the same way, so a forged POST fails too.
- Acting identity comes from `requireActor` / `requireSession`; the store comes from the form only to name it and `pair_pos_tablet` is checked at that store.
- The app check never reaches an authorization or the write.
- Replacing a live tablet needs its name retyped; the server compares it with the label it loads.

## Side Effects

- `setUpTabletAction` calls `setUpStoreTablet` (one transaction: tablet, then cash register), sets the tablet cookie, ends the manager's own session and redirects to `/sign-in`.
