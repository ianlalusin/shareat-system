# stock-count

## Overview

Opening stock count at `/opening-balances/stock-count`: one room at a time, every item with a quantity box and a cost box that save by themselves. Search and "Blank only" filter in the browser. "Save all" writes 0 for items blank in every room and locks the store's count (a `performed` B3 row in `cutover_steps`); Unlock works until the books are opened. The posting refuses a counted store that is not locked.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/opening-balances/stock-count`; dynamic route segments are supplied through App Router params.
- [page.tsx](./page.tsx) — `CountPage`.
- [OpeningCountList.tsx](./OpeningCountList.tsx) — binds the shared list (`components/stock-count`) to this store and room.
- [sheet](./sheet/README.md) — Opening stock count sheet at `/opening-balances/stock-count/sheet`. Conversion checklist, counted opening stock and opening balance-sheet figures.

## Invariants

- Page reads go through `requirePageAccess`; menu visibility is not the access boundary.
- The route exports `dynamic = 'force-dynamic'`; its request data is not a static build snapshot.

## Side Effects

- Boxes invoke `saveOpeningBoxAction`; Save all invokes `previewOpeningLockAction` and `lockOpeningCountAction`; the Unlock form invokes `unlockOpeningCountAction`.
- Loads screen/report data through `listStores`, `loadOtherRooms`, `loadCountLock`, `loadOpeningPosted`, `loadRoomCountSheet`, `loadRooms`.

## Verification

Commands available from the repository root: `npm run typecheck`; `npm run test` (ERP/shared unit project); `npm run test:integration` (database suite, real PostgreSQL). Select affected tests when changing implementation, and coordinate shared test-database access. These commands were not run for this documentation-only change.

Coverage: 2 local production/configuration files scanned; 12,161 bytes, at most 300 lines per implementation file. This contract lists the inspected boundary; large files may contain additional declarations beyond that window.
