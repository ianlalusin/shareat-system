# DEF-1105 — Usage check covers live offered menu variants

## Goal
`menuRuleCoveredItemIds` in `packages/domain/src/pos/depletion-source.ts` previously read retired `menu_pos_v1_links` (`menuRepo.listActiveLinks`). Since T-685, no new v1 link can be created, so stores without links had no menu item covered in the usage tolerance check.

## Fix
Read the store's live offered variants via `menuRepo.offersInForce(tx, storeId, now)`, excluding withdrawn offers and deduplicating variant IDs (same source as `itemsSalesTake`). Includes all offered variants (not only à la carte), so package/add-on rules remain covered too.

## Files touched
- `packages/domain/src/pos/depletion-source.ts`
- `packages/domain/tests/unit/def1105-menu-rule-covered.test.ts`
- `packages/domain/tests/integration/t685-usage-check-without-pull.test.ts`

## Note
No migration. Full integration test (`packages/domain/tests/integration/t685-usage-check-without-pull.test.ts`) runs on CI against real Postgres.
