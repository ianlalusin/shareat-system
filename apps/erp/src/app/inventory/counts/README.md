# counts

## Overview

Physical counts at `/inventory/counts`. FIFO stock views, receiving, room transfers, usage, counts and production workflows.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/inventory/counts`; dynamic route segments are supplied through App Router params.
- [lib.ts](./lib.ts) — `countsRegister`, `getCountSessionDetail` (its `rooms` are the one item list of each room, on screen and on paper), `listStores`, `withOrgPrincipal`.
- [actions.ts](./actions.ts) — `openCountSessionAction`, `saveCountBoxAction` (one box; blank deletes the draft line), `previewCountSaveAction`, `saveAllCountAction` (blanks the books show become 0, then commit, one transaction), `cancelCountAction`.
- [page.tsx](./page.tsx) — `CountsPage`.
- [[id]](./[id]/README.md) — Count sheet at `/inventory/counts/[id]`. FIFO stock views, receiving, room transfers, usage, counts and production workflows.

## Invariants

- Acting identity comes from `requireActor` / `requireSession`; callers do not obtain an Actor from submitted form fields.
- Call sites using `withOrgPrincipal` or `runReport` retain their resolved organization principal; preserve that transaction context when changing those queries.
- Server-action exports are request adapters; domain/auth functions retain their own business and capability checks.
- The route exports `dynamic = 'force-dynamic'`; its request data is not a static build snapshot.

## Side Effects

- Submitted forms invoke `openCountSessionAction`; these adapters perform the authorized workflow and return feedback/navigation.
- Invokes `recordCount`, `clearCountLine`, `countBlanks`, `saveAllCount`, `cancelCountSession`, `openCountSession`. Box saves and Save all answer in place; they do not reload the page.
- Repository calls: `countSessionsRepo.listActiveLocationsLike`, `countSessionsRepo.listCountSessions`, `countSessionsRepo.freezingSessionsFor`, `countSessionsRepo.personNamesById`, `countSessionsRepo.getCountSession`, `countSessionsRepo.expectedItemsAt`, `countSessionsRepo.listCountLines`, `countSessionsRepo.storeName`, `itemsRepo.listItems`. These execute through the surrounding transaction context.
- `revalidatePath` refreshes affected route caches after an action.
- Action/navigation helpers redirect responses and, where used, carry safe flash feedback or retained form values.

## Verification

Commands available from the repository root: `npm run typecheck`; `npm run test` (ERP/shared unit project); `npm run test:integration` (database suite, real PostgreSQL). Select affected tests when changing implementation, and coordinate shared test-database access. These commands were not run for this documentation-only change.

Coverage: 4 local production/configuration files scanned; 24,389 bytes, at most 300 lines per implementation file. This contract lists the inspected boundary; large files may contain additional declarations beyond that window.
