# sheet

## Overview

Opening stock count sheet at `/opening-balances/stock-count/sheet`. Conversion checklist, counted opening stock and opening balance-sheet figures.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/opening-balances/stock-count/sheet`; dynamic route segments are supplied through App Router params.
- [page.tsx](./page.tsx) — `CountSheetPage`.
- The sheet component and its item model live in `components/stock-count`, shared with the everyday count.
- One room per load: `?room=`, else the store's default room. Each sheet page is one A4 paper.

## Invariants

- Page reads go through `requirePageAccess`; menu visibility is not the access boundary.
- The route exports `dynamic = 'force-dynamic'`; its request data is not a static build snapshot.

## Side Effects

- Loads screen/report data through `listStores`, `loadRooms`, `loadSheetItems`.

## Verification

Commands available from the repository root: `npm run typecheck`; `npm run test` (ERP/shared unit project); `npm run test:integration` (database suite, real PostgreSQL). Select affected tests when changing implementation, and coordinate shared test-database access. These commands were not run for this documentation-only change.

Coverage: 1 local production/configuration files scanned; 5,380 bytes, at most 300 lines per implementation file. This contract lists the inspected boundary; large files may contain additional declarations beyond that window.
