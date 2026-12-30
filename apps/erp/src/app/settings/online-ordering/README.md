# online-ordering

## Overview

Online ordering at `/settings/online-ordering` (T-778 WO-6a). One record per store (the top bar's store) for the website shop, and a read-only list of what customers see.

Parent blueprint: [up one directory](../README.md).

## Interface

- [page.tsx](./page.tsx) — `OnlineOrderingPage`.
- [SettingsSection.tsx](./SettingsSection.tsx) — the record and its one Edit.
- [ShopSection.tsx](./ShopSection.tsx) — the a la carte items, their online price and why one is off.
- [actions.ts](./actions.ts) — `setOnlineSettingsAction`.
- [lib.ts](./lib.ts) — the reads and the read view's words.
- [typed-forms.ts](./typed-forms.ts) — what a refused save keeps.

## Invariants

- `manage_online_ordering` at the store is checked inside every domain function; the wallet name and number also need `manage_chart_of_accounts`.
- The save refuses a form older than the stored record, and the audit row never holds the wallet number.

## Side Effects

- Writes `site_store_settings` and one `online_ordering.settings_set` audit row.

## Verification

`npm run typecheck`; `npm run test`; `npx vitest run --project integration packages/domain/tests/integration/t778-wo6a-online-settings.test.ts`.
