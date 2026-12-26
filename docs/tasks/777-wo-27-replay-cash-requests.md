# WO-27 / T-777 S6 - Copy January's cash requests from v1

**Status:** spec, 26 Dec 2026 (BOSS). Parent: `docs/tasks/777-replay-r1c.md` §5 and §10. Runs AFTER WO-26 is on main (it uses that work's shared request id, account resolution and `advance` kind). No migration.
**Goal:** each January float leaves the same account, comes back to the same account, on the same day and for the same amount as in v1, and the expenses, supplier payments and salary advances paid from it can land. Every float ends at zero.

## What v1 holds (Lipa, 1 Nov to 26 Dec, read-only counts)
14 requests: 13 closed, 1 pending. For all 13: released = spent + returned, to the centavo, and all spending carries the request's own day. 11 released from the office, 1 from the till, 1 online. 11 returned something (10 to the till, 1 to the office), 2 nothing. About 300 expenses and 6 salary advances were paid from them, so nothing of January's market buying can land without this kind.
Since 1 June: 82 requests, 7 different askers, 5 with a shortage left, 1 whose release was voided and made again, 2 released on another day than asked.
v1 dates BOTH the release and the return on the request's `dayKey`, even when the cash came back days later (`cash-request.builder.ts`). `returnedDayKey` is only a note.

## Slice 1 - the fault this uncovered in v2 (DEF-1100; own commit, first)
**A float spent to the last centavo never closes.** Only `settleCashRequest` closes a request, and it refuses when there is nothing to return. So the request stays "Out with the holder" with 0.00 out, the Home tile counts it, and `releaseCashRequest` refuses that person every later float. In v1, 23 of 82 requests since June ended that way.
Fix, in one place: `cashRequestsRepo.openFloats` returns only requests that are `released` AND still hold something by the ledger (the same sum as `floatPositionOf`). Do not change the status: a voided expense puts money back on the float, and then it must be open again by itself. The list and the record show "Settled" and no settle form when a released request holds 0.00.
Look at every user of `openFloats` and of `status === 'released'`, and say in the report what each does now. Tests: spent to zero, then a new release to the same person works; the expense voided, the first float is open again and the new release is refused; a float of 0.01 still counts.

## Slice 2 - who asked
v1 names the asker by login (`requesterUid`), not by staff record; v2 needs a person. The kind looks up the `person` master link whose `v1Id` is that uid. Unlinked = refused, naming `requesterName`.
`scripts/replay-requesters.ts` (`--org --store --from --to`): lists each asker once: name, how many requests, linked to whom or "not linked". With `--as=<person id> --link=<uid>:<person id>` it writes that one link through `masterLinksRepo`, gated on `run_legacy_replay`, with an audit row. It never guesses from a name. Never overwrites a link.

## Slice 3 - the `cash_request` kind (order 35)
1. Lists `stores/{s}/cashRequests` by `dayKey`. Pending, approved but not released, or rejected in v1: grey, "no money moved in v1" (add the prefix to the expected refusals). A release that v1 voided and never made again: "voided in v1".
2. Lands through `createCashRequest`, `decideCashRequest`, `releaseCashRequest`, then `settleCashRequest` for the return, all on `dayKey`. The return posts before its expenses are replayed: right, because the float still holds what they need.
3. The "one open float per person" rule cannot hold while a month is copied kind by kind. `releaseCashRequest` gets a separate last parameter `opts?: { alreadyReleased: true }` that skips ONLY that rule; only the replay passes it, and the same test as WO-26's proves no file under `apps/` does.
4. Accounts: the shared resolution of WO-26. `releaseSource` / `returnTarget` 'cashier' and 'office' are the store's till and safe; 'online' needs its linked account.
5. A shortage left in v1 (`varianceAmount` not 0): land the release and the return, leave the rest out on the float, and put an amber note on the match: "v1 left ₱X unexplained; settle it on the Cash requests page". The replay charges nobody.
6. Field table `v1-cash-request-fields.ts`, unknown field = refused by name. Seen live: id, storeId, requestDate, requestedAmount, purpose, requesterUid, requesterName, dayKey, createdAt, updatedAt, decisionLocked, approvedByUid, approvedAt, releaseAccountLabel, releasedByUid, releasedAt, cashRequestLabel, releaseSource, releaseAccountId, releaseCashSourceMode, releasedAmount, remainingAmount, varianceAmount, returnedByUid, returnedDayKey, returnAccountLabel, returnedAt, returnTarget, closedAt, returnAmount, returnAccountId, status, releaseVoidReason, releaseVoidedAt, releaseVoidedByUid; the type has more.
7. Wipe: only when nothing is spent from it any more ("run the wipe of expenses, supplier payments and advances first" otherwise), and no person touched it. Reverses the return, then the release, and sets the request to `cancelled`. A later run lands a new request.
8. Totals: count and amount released. `extra.releasedFromCashier` and `extra.returnedToCashier` are compared with `less.cashRequestReleasedCashier` and `plus.cashRequestReturnToCashier`. `coverageEvents` and `coveredCash` become `kept` in the sales-day table: §10 dropped them.

## Slice 4 - what was waiting
1. `expense`: a payment that names one cash request uses the landed request instead of waiting. Several requests on one payment stays refused.
2. `supplier_payment` already looks the link up: prove it lands.
3. `advance`: `recordSalaryAdvance`'s replay options get `cashRequestId`. Then, and only then, the staff cash account is allowed; the credit is `Cr 1120` with the REQUEST as party (as every other spend of a float), judged against what that float still holds, with the request row locked first (`lockForSpend`). Add `salary_advance.from-float` to `docs/POSTING-PATTERNS.md`, replay only.
Order over the kinds: 35, 40, 50, 55, 58. State in the report whether ONE run of all kinds lands a whole made-up week, and what the second run still adds.

## Tests (first)
The three of slice 1. Then one made-up week in one integration file: a float from the office, three expenses, a supplier payment and an advance paid from it, a return to the till; after one run of all kinds the float is zero, 1120 is zero, till and safe match v1, and the day's checks are green. A second person-week for the same asker lands too. Run twice: nothing doubles. Wipe in order: everything back to where it was; wipe the request first: blocked. Pending, rejected, voided release, unlinked asker, shortage, unknown field: the right state and sentence.
Then every existing test of cash requests, expenses, supplier payments, AP and replay, and what WO-26 lists.

## Also
Runbook: the askers must be linked before the January replay (who runs it: Ian). `777-replay-r1c.md` §5 and §10. `DEF-1100` in the register, fixed by slice 1. README files of the folders touched.

## Left out
Charging a v1 shortage to a person; `cashRequestLabel` and coverage; a screen for linking askers (7 people, once).
