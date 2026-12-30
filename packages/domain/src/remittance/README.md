# Remittance
## Overview
Pooled remittance (T-143): one cashier handover settling many end-day reports. What is remitted is the end-day report (what the cashier's accounts took in for a date), not the sales report. Each account stands alone: one below zero lowers no other (T-777 WO-32). A remittance posts nothing of its own; each line moves through `createMoneyTransfer`, and a charged shortage posts a separate entry.

## Interface
- `index.ts`: `createRemittance`, `reverseRemittance`, `resolveRemittanceVariance`, `remittanceStateOf`, `setStoreCashPolicy`, types `RemittanceLineInput`, `CreateRemittanceInput`, `CreateRemittanceResult`; re-exports `allocateFifo` and types `DayOwed`, `Allocation`, `AllocationResult`.
- `allocate.ts` (pure): `allocateFifo(days, handedOver)`; `allocatePerAccount(accounts, lastSettleableDate)`, one FIFO per cashier account; `takeOffUnscoped(rows)`, what each account owes after old allocations that name no account; and their types.
- `audit.ts`: `recordRemittanceEvent` (writes the `remittance.recorded` audit row).

## Invariants
- FIFO: pay the oldest owed day first; a shortage or overage is recorded on the last day the org OWED, not the last day touched (DEF-398/399).
- `CreateRemittanceInput.settleThrough` cuts the newer end off the owed days before the caps, float rule, FIFO, variance and locks (DEF-1102). While later days are owed, more than the chosen days owe is refused, declared overage or not. A shortage charge is capped at days up to the variance's own date.
- An account hands over at most what IT still owes over the covered days plus its own declared overage; more is refused before any write, naming the accounts that do owe. While later days wait, or at a store that keeps a float, the declared overage does not count (DEF-1110).
- A non-zero variance is always written. It goes on the latest owed day among the accounts that are off, or on the last covered day when none of them owed any; no day at all throws (DEF-1110).
- Allocations that name no account (before migration 0369) come off the 1110 drawer first, then the other accounts by id, whichever accounts are on the handover (DEF-1110).
- `allocateFifo` is pure and compares with `@shareat/core/money` (`compare`/`isZero`), never float round-trips. It is deliberately not merged with `shared/allocate-oldest-first.ts`.
- A day becomes remittable when its sales day is verified (the lock).
- One posting path: remittance lines go through `createMoneyTransfer`; the only other posting is the charged shortage (Dr 1230 person / Cr cashier account) via `postStaffShortageCharge`, a separate entry with `source_type 'remittance_variance'`, excluded from what a day owes (`CUSTODY_SOURCE_TYPES`), and reversed with the remittance.
- Reversal locks and RE-READS status (two reversals must not both pass `posted`); a reason is required.
- Variance resolution refuses unless the variance is `open`.
- The audit event lives in `audit.ts` so the action-coverage scan does not misread `action:` type members in `index.ts`.

## Side Effects
- Writes remittance, remittance-line, allocation and variance rows via `remittanceRepo`.
- Posts and reverses journal entries (`postEntry`/`reverseEntry`) and money transfers (`createMoneyTransfer`/`voidMoneyTransfer`).
- Appends `audit_log` rows in the same transaction; `createRemittance` and `reverseRemittance` open a transaction via `transaction(...)`.
- Authorizes `accept_remittance` and `set_cash_policy`.
- `allocate.ts`: None (pure functions).

## Verification
- Run: `npm test` (from the repo root C:\Users\ianla\webapps\shareat-system; vitest unit project)
