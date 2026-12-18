# customer-app

## Overview

Customer app at `/settings/customer-app`. One home for a store's diner-app controls: the store switch, the lobby check-in record (T-741 S1; S2 adds its three limits: check-ins per network per hour, hours a party is kept, largest party), promo banners, the Google review link and live table codes.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/settings/customer-app`; the store comes from `?store=` or the top bar.
- [lib.ts](./lib.ts) — `loadCustomerApp` (adds `lobby`), `lobbyRows`.
- [actions.ts](./actions.ts) — `setStoreDinerAppAction`, `setLobbySettingsAction`, banner, review-link and code actions.
- [LobbySection.tsx](./LobbySection.tsx) — the lobby check-in record in one `EditableRecord`.
- [typed-forms.ts](./typed-forms.ts) — `LOBBY_SETTINGS_EDIT` and the other forms.

## Invariants

- Every write authorizes `manage_customer_app` inside its domain function (`setLobbySettings` for the lobby record).
- Acting identity comes from `requireActor`.
