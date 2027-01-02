# WO-26 / T-777 S7 - Copy January's salary advances from v1

**Status:** done, 26 Dec 2026 (PR #706, live as 9af4ccf5b). Parent: `docs/tasks/777-replay-r1c.md` §5 (order, wipe, totals, refusals) and §10. No migration.
**Goal:** after the January replay each person's 1230 balance at Lipa on 31 January equals what v1 says they owe, the till and the office safe moved on the same days, and nothing is posted twice.

## What v1 holds (Lipa, 1 Nov to 26 Dec, read-only counts, 281 records, 24 people)
| v1 record (`stores/{s}/salaryAdvances/{id}`) | live | how the money moved |
|---|---|---|
| `salary_advance` | 175 | cash, no `accountId` = the cashier till |
| `salary_advance` | 1 | cash, `accountId: 'office'` |
| `salary_advance` with `cashRequestId` | 6 | cash, `accountId: 'staff'` = a person's cash request float; 5 also carry `receiptId` |
| `repayment` | 83 | cash, `'office'`; 62 of them are v1's own "Zero balance" button |
| `repayment` | 1 | online, a linked account |
| `charge` | 8 | no money moved; all are food wastage; `chargeCounterAccountId: 'income__charge_recovery'` |
| voided | 7 | nothing |

Never more than one payment on a record. No repayment was ever above what the person owed. 58 of the 84 repayments cleared the person to zero, 26 were partial. **About 20 people owe something at each month end**, so the opening on 31 December will carry about 20 balances on 1230, and the first January repayments pay THOSE. (§10's "33 people hold a balance" was the number of balance records; correct it to this.)
v1 shapes: type `src/types/index.ts` (`SalaryAdvancePlain`), writer `src/lib/actions/salary-advance.actions.ts`, journal `src/lib/financial/journal/builders/salary-advance.builder.ts`.

## Rulings (BOSS)
1. **Two kinds**, because a wipe goes by kind order, highest first, and an advance cannot be voided once something was paid back on it:
   - `advance` (order 55): `salary_advance` and `charge` records. This is the name the sales-day table already uses for `less.salaryAdvanceCashier`.
   - `advance_repayment` (order 58): `repayment` records.
   Both read the same collection by `dayKey` and filter by `txType`. An unknown `txType` is listed by `advance` and refused by name. Both run only by `--kinds=`.
   Add both orders to §5's list.
2. **An advance lands through `recordSalaryAdvance`, a repayment through `recordSalaryAdvanceRepayment`.** Each gets a separate last parameter, not a field of `input`: `opts?: { businessDate: string }` (repayment also `coverUnagreed: true`). Only the replay passes it. A test proves no file under `apps/` passes a last argument to either.
   With a date given, it is used EVERYWHERE the function uses today: the entry date, the weekday rule, the agreement's notice and signing dates, and the `on` of `lockLendingPairs`, `planDeductionRecovery` and `applyDeductionRecovery` (an agreement signed later than `on` is invisible to it). Without `opts`, nothing changes.
   `hasOpenEmployment` with a date accepts an employment that ended on or after that date, so somebody who leaves in January is not refused.
   The store's limits: the replay passes the override reason "Already paid in the old system", so the existing override path (and its audit row) carries it. No new bypass.
3. **Repayment order: first what no agreement covers, then the advances, oldest first.** With `coverUnagreed`:
   - `uncovered` = the person's 1230 balance at THIS store, less what is left on their live agreements at this store (any source), never below zero. It is the 31 December opening plus wastage charges.
   - The part taken from `uncovered` is a plain `Cr 1230` at this store and writes no recovery row. The rest goes through `planDeductionRecovery` as today, split `{ advance: rest, other: 0 }`.
   - This leaves the remaining debt on advances, which February payroll can take. Doing it the other way round would leave an opening balance payroll can never reach.
   - More than both together: refused with a sentence that starts with a new `WAIT_ADVANCE` = "salary advance not replayed yet", naming what v1 took and what v2 shows owed. 1230 never goes below zero.
   The live screen (no `opts`) keeps today's rule exactly.
4. **"Zero balance" repayments land as v1 wrote them**: cash into the office safe. v1's office cash includes them, so dropping them would leave v2's safe short.
5. **A charge lands as one entry**: Dr 1230 (employee) / Cr 7310 Staff charge recovery, dated `dayKey`, source type `salary_advance_charge`. It is v1's own entry: 7310 is `income__charge_recovery` in our chart. Only that counter account; any other is refused, naming it. It makes NO deduction agreement (nobody signed one in v2), so payroll cannot take it; a repayment can. Add the pattern `salary_advance.charge` to `docs/POSTING-PATTERNS.md` beside the other three, saying it is written by the replay only.
   Leaving charges out was considered: the next "Zero balance" repayment pays them too and would then be refused.
   A charge whose reason starts with "Initial balance" is refused as grey: "the opening balance already holds it".
6. **An advance paid from a cash request float waits**: `WAIT_CASH_REQUEST`, amber. v2 refuses the staff float on this path on purpose. S6 (cash requests) decides how it lands. Add one line to §10 so that S6's spec picks it up.
7. **Voided in v1** = grey. Both kinds join `GREY_REFUSAL_KINDS`; `WAIT_ADVANCE` joins `WAITING_REFUSALS`.
8. Person: `masterLinksRepo.linksFor(..., 'person')` through `accountLinkFor`, as `remittance.ts` does; unlinked = refused, naming the v1 staff id. Money account: the same resolution as `supplier-payment.ts`. If you can move that block into one shared function without changing its behaviour or its refusals, do that and use it from both; do not copy it.
9. Reason: v1's `reason`, else its `notes`, else "Salary advance (old system)". Under 8 letters: put "Old system: " in front.
10. Request ids: uuid v5 of the path with the wipe generation, the `replayPaymentId` way with the kind in the name (share the function). A voided advance spends its generation; so does a repayment or a charge whose entry was reversed.
11. Wipe: only rows the replay actor made.
   - Advance: `voidSalaryAdvance`. Its own refusal ("already taken back") becomes the `blocked` sentence.
   - Repayment: there is no void in the domain, so `reverseEntry` on its entry, then `reopenAfterVoid` for that entry. A closed month reverses on today, as `supplier-payment.ts` does. Blocked if a person already reversed it.
   - Charge: `reverseEntry`, only while the person's 1230 balance at the store covers it; otherwise blocked.
12. Field table `packages/etl/src/replay/v1-advance-fields.ts`, same rule as the payment one: a field not in the table refuses the record, by name. Fields seen live: reason, notes, payments, updatedByUid, cashRequestId, txType, storeId, dayKey, totalAmount, createdAt, chargeCounterAccountId, staffName, voided, id, voidedByUid, receiptId, voidedAt, staffId, createdByUid, txDate, updatedAt; the type also has cashRequestIds, localActorId, localActorName, localActorPosition, and more: read it. Payment fields seen: method, amount, accountId, account, referenceNo, cashRequestId, otherType, notes. Records with zero or two and more payments (a charge has none), or whose payments do not add up to `totalAmount`, are refused.
13. Totals per store and date for the match (`v2Totals`): count and amount of live rows for each kind. `advance` also gives `extra.cashFromCashier` = the advances that left the cashier till, and `match-rows.ts` compares it with `less.salaryAdvanceCashier`, the way it compares `less.apPaymentsCashier` (waiting = amber). A red only when both ran and differ.
14. The person's history on `/salary-advances` must show a replayed advance on its v1 day, not on the day the replay ran. Check what it reads (`recordedAt` or the entry's date); if it is `recordedAt`, use the entry's date.
15. **The balance check**: `scripts/replay-advance-balances.ts` (`--org --store --on=YYYY-MM-DD`), read-only. For every person at the store: v1 balance = the sum of all their live v1 records up to that day (advance and charge plus, repayment minus), v2 = 1230 for that person at the store up to that day. Prints how many agree, then one line for each person who differs: name, v1, v2, difference, and how many of their records are refused or waiting. Exit code 1 when anybody differs. No figure is ever written to a file. The sum is a pure function with its own test.

## Tests (first, failing for the right reason)
Pure: the field table; the classifier; the v1 balance sum.
Integration, one file, on a scratch database:
- advance from the till on a past date: entry date, agreement dates and the history all show that date; the till falls; the sales-day check matches.
- a person who only has an opening balance (post one the way C5 does) repays in January: lands, no recovery row, balance falls.
- opening 500, advance 300, repayment 600: 500 from the opening, 100 on the advance, 200 left on the agreement, and `advanceOwedAndSuggested` says 200.
- charge, then a repayment that clears both; 1230 is exactly zero.
- repayment above what is owed: waits (amber), nothing posted; lands on a second run once the advance is there.
- same day advance and repayment.
- voided, float-funded, unknown field, unlinked person, two payments: the right state and sentence, nothing posted.
- each kind run twice: nothing doubles. Wipe both, run again: same totals, new ids. Wipe `advance` alone while a repayment stands: blocked with its sentence.
- a weekday rule and limits at the store do not stop it, and the override is audited.
- the live functions without `opts`: every existing `t678`, `t710`, `t555`, `t519` test still passes unchanged.
Run them all, plus every existing replay test, `posting-patterns` checks and the table/route censuses.

## Also in this work order
- `docs/ops/cutover-runbook.md` line "Staff advances still owed": now "January's advances are replayed (WO-26). Enter each person's balance as at 31 December from v1's Salary advance page."
- `docs/tasks/777-replay-r1c.md` §5 and §10 lines named above; `packages/domain/src/replay/README.md`; `apps/erp/src/app/replay` if it lists the kinds.
- `docs/DEFECTS-REGISTER.md`: DEF-1099, open: "A staff balance opened at the clean start, or a replayed wastage charge, that is still owed when v2 goes live can be neither taken from pay nor paid back in cash on the Salary advances screen: both only see advances recorded in v2 (`advanceBalanceOf`, `chargesWaitingForAgreement`). Rare after January, because January's repayments pay the old balance first." Do not fix it here.

## Left out
Advances of Malvar and Davao (they stay on v1); a per-person view on the match page (the script is enough for one run); any change to the live rules.

## Done
Built as written, with one audit action (`replay.salary_advance_landed`). Accepted: a replayed charge has no line in the person's history, and a wiped repayment leaves a 0.00 line there. Not proven: real v1 data, and the balance script end to end; both belong to the January rehearsal.
