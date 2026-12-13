# Wastage (order/channel)
## Overview
Order and channel wastage (T-178): a refunded or remade channel ORDER (for example a Foodpanda refund), and who bears the cost. This is NOT stock wastage (T-168): nothing here writes stock movements or consumes layers. `orders.ts` records, disputes, resolves and backstops; `settlement-match.ts` shows wastages that share a channel-day with a booked settlement; `settlement-resolve.ts` (T-716) is the ONLY code that sets `platform_paid`.

## Interface
- `orders.ts`: `WASTAGE_ABSORBED_ACCOUNT` (5300), `WASTAGE_STAFF_CHARGE_ACCOUNT` (1230), `BACKSTOP_DAYS` (15), `AUTO_CHARGE_REVERSAL_DAYS` (30), `isPhase5StaffAdvancesAvailable`, `__setPhase5AvailableForTests`, `recordOrderWastage`, `disputeOrderWastage`, `resolveOrderWastage`, `reverseAutoCharge`, `runOrderWastageBackstop`, types `AllocationInput`, `RecordOrderWastageInput`, `RecordOrderWastageResult`, `DisputeOrderWastageInput`, `ResolveOrderWastageInput`, `ResolveOrderWastageResult`, `ReverseAutoChargeInput`, `BackstopOutcome`, `BackstopResult`.
- `settlement-match.ts` (pure): `matchWastagesToSettlement`, types `SettleableOrderWastage`, `SettlementMatchCandidate`.
- `settlement-resolve.ts` (T-716, not in the package barrel): `compensationCovers` (pure), `resolveWastagesBySettlement` (called by the settlement approve), `reopenWastagesOfVoidedSettlement` (called by the settlement void).

## Invariants
- Never touch `stock_layers` or `stock_movements` here; doing so conflates two unrelated "wastage" systems.
- The credit goes to the channel's own receivable account (1220 for a platform channel) in every disposition that posts. A channel with no receivable (paid daily) is refused for record and resolve: "nothing owed to adjust, record the loss as an expense" (DEF-925). `platform_paid` posts nothing, because the channel settlement already clears `1220`.
- `charged` (including a multi-person split) is refused while `isPhase5StaffAdvancesAvailable()` is false; the backstop then degrades a charge to store-absorbed and records that on the entry memo. It is a policy gate, not a missing capability.
- The backstop acts after `BACKSTOP_DAYS`; an auto-charge can be reversed only within `AUTO_CHARGE_REVERSAL_DAYS`.
- `matchWastagesToSettlement` is pure (no `Tx`), matches at channel-day granularity on `channelId` and business date (not by name), and only SHOWS. ⛔ T-716: `platform_paid` is refused by `recordOrderWastage` and `resolveOrderWastage`; the approve of a settlement day resolves a channel-day's open tracked wastages `platform_paid` (same transaction, stamped with the settlement, audited) only when the payout file proves THAT order was paid (`platform-match.ts`: per order reference, compensation less chargebacks; a ref-less wastage only in the single exact case; a wastage recorded late against an approved settlement runs the same check); a void of the settlement reopens exactly those rows to the status they had (`order_wastages.resolved_by_settlement`, `status_before_settlement`). Rows a person marked before the rule are left as they are.
- The settlement shape (`PostedSettlementSummary`) is imported from `channel-settlements`, never redeclared (a duplicate collided in the package barrel).

## Side Effects
- Writes order-wastage rows and allocations; posts and reverses journal entries (`postEntry`/`reverseEntry`).
- Opens a transaction via `transaction(...)` when `tx` is `null`.
- Reads the clock (`Date.now()`/`options.now`) for ageing and the backstop cutoff.
- Authorizes `record_order_wastage`, `resolve_order_wastage`, `charge_staff_for_wastage`, `reverse_auto_charge`.
- `settlement-match.ts`: None (pure functions).

## Verification
- Run: `npm test` (from the repo root C:\Users\ianla\webapps\shareat-system; vitest unit project)
