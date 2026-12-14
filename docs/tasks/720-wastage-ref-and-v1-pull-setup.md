# T-720 - Grab/Foodpanda wastage needs its order number; the v1 ERP pull is no longer silent when channels were never saved

Ian, 14 Dec 2026. Bible row 544. No migration.

## A. A platform wastage requires an order number
- `recordOrderWastage` (`packages/domain/src/wastage/orders.ts`): when the resolved channel has `platform` grab or foodpanda and `normaliseOrderRef(input.orderRef)` is empty, refuse with: "Type the Grab or Foodpanda order number. It is how the payout pays this wastage back."
- `WastageChannelRow` (`packages/db/src/repo/order-wastage.ts`) now carries `platform`.
- Callers: the wastage screen's action is the only caller; no email or ingest creates wastages, so nothing is exempted.
- Old rows keep the ref-less single-exact-case match (`platform-match.ts`, `settlement-resolve.ts` untouched).
- UI: `apps/erp/src/app/wastage/OrderRefField.tsx` (client) reads the picked channel and marks the box required (*) for a platform channel.
- Tests: `t716-platform-paid-by-settlement.test.ts` R1 (refused with nothing written for no/blank ref, saves with one, a non-platform channel needs none); P6's ref-less record now expects the refusal.

## B. The v1 ERP pull says so when no channel is saved
- `loadV1PullSetup` returns `null` (feature off: no reader or no store id), `{ kind: 'unmapped' }` (store id saved, no channel saved) or `{ kind: 'ready', ... }`. `importSalesDay`/`reimportSalesDay` return `platform: PLATFORM_NOT_MAPPED` (status `skipped`) for `unmapped`.
- Settings, Old POS link: the read view shows "Not pulling yet: open Edit and press Save to confirm the channels." when any old ERP channel has no saved pick, and lists every old ERP channel with its saved channel or "Not picked".
- B.3 cause: the first Save of an id posts no channel rows (none are on screen until the id exists), so `saveV1ErpLinkAction` saved an empty mapping. When the id changes, the action now also saves the suggested picks that name one channel only (`v1-picks.ts`, `unambiguousV1Picks`); the edit box already submits its pre-selected values when the id is unchanged.
- Tests: `t707-v1-platform-pull.test.ts` (skipped-with-message, then pulls once a channel is saved); `apps/erp/tests/t720-v1-picks.test.ts` (the picks saved with a new id).

## Files
`packages/db/src/repo/order-wastage.ts`, `packages/domain/src/wastage/orders.ts`, `packages/domain/src/sales-days/{import,v1-platform-pull}.ts`, `apps/erp/src/app/wastage/{OrderRefField.tsx,page.tsx}`, `apps/erp/src/app/settings/pos-link/{actions.ts,page.tsx,v1-picks.ts}`, the three test files above, `PROJECT_BIBLE.md` row 544.
