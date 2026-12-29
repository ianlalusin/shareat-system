# Kitchen station tabs (v1 parity)

## Goal
Add v1-style station counts (`N` active lines, `N late` over station SLA) and a compact mobile `<select>` dropdown to `apps/erp/src/app/pos/_kitchen/StationChips.tsx`, while keeping the `All` chip and `aria-pressed` contract so existing tests and keyboard behavior continue working.

## Files touched
- `apps/erp/src/app/pos/_kitchen/cards.ts` — pure `stationCounts()` helper
- `apps/erp/src/app/pos/_kitchen/StationChips.tsx` — count/late badges on desktop/tablet, `<select>` dropdown on phone
- `apps/erp/src/app/pos/_kitchen/Kitchen.tsx` — compute and pass `counts`
- `apps/erp/tests/t529-kitchen-cards.test.ts` — unit test for `stationCounts`
- `apps/erp/tests/t529-kitchen-dom.test.ts` — DOM test for badges and mobile select

## Verification
Run `t529-kitchen-cards.test.ts`, `t529-kitchen-dom.test.ts`, `t671-kitchen-sound-recent.test.ts`, and `apps/erp` typecheck.
