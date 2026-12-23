# apps

## Overview

Front ends grouped in one workspace with shared package dependencies.

## Interface

- erp is the staff/business application (the till is its `/pos` module); customer is the fixture-backed diner skeleton; website is the Astro public site (`shareat.net`).
- Observed workspace dev/start ports are ERP 9008, Customer 9010, and Website 9007.
- [customer](./customer/README.md) — child interface, invariants and side effects.
- [erp](./erp/README.md) — child interface, invariants and side effects.
- [website](./website/README.md) — copied from the old site on 2026-12; the original is read-only.

## Invariants

- An app may import packages but never another app; packages never import apps.
- Each app owns its runtime/build directory. Stop the relevant dev server before building that app.

## Side Effects

- App commands open their reserved ports; runtime effects are documented per child, including live backend paths where present.

## Verification

- From the repository root: `npm run test`, `npm test -w @shareat/customer`, and `npm test -w @shareat/website` select the separate unit configurations.
