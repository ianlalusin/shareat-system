# WO-30 (T-777 S2): January's handovers and transfers

Build order, after WO-32 (bible row 628) is merged. Replaces the `cash_transfer` part of `777-replay-r1c.md` section 2: its "remittance rule" does not work. No migration, no change to how a remittance or a transfer posts, nothing written to v1.

## Counted on Lipa's real records (read-only, 1 Oct to 26 Dec, 86 sales days)
- 168 transfers, none voided, no fee. 160 are handovers: 76 cash (75 to the office cash, 1 to an office online account) and 84 online (82 to an office online account, 2 to the office cash). The other 8: 6 from the office cash to the drawer, 2 from the office cash to an office online account.
- The day's `actualRemittanceCash` equals the sum of its cash handovers on every day, and `actualRemittanceOnline` equals its online ones on every day. Three days have 2, 3 and 6 cash handovers.
- `cashDestAccountId`, `remittanceDiscrepancyCash`, `remittanceRefNo` and the shortage fields are on NO day. So the built `remittance` kind refuses every day ("names no destination account"). The destination is only on the transfer.
- 16 days have a drawer below zero: no cash handed over, all the online takings handed over, and `remittedAt` set.
- 1 day handed over more than it owed, with no difference recorded. 2 days not handed over yet.
- A handover is made 0 to 9 days after its day. `viaRemit` cannot be used to tell them apart (28 handovers lack it, one says false).
- Every one of the 168 has the same 15 fields (`id, storeId, businessDate, sourceAccountId, sourceAccountLabel, targetAccountId, targetAccountLabel, amount, feeAmount, feeAccountId, feeAccountLabel, reason, status, createdAtMs, createdByUid`) and 139 also `viaRemit`. `businessDate` is text, `createdAtMs` a number, no amount has a fraction of a centavo, and a day's online handover is always one transfer from one wallet.

## Rulings (BOSS)
1. **Two kinds.** The built `remittance` kind (label "Handovers") moves to order 65 and is reworked; a new `cash_transfer` kind (label "Transfers", order 70) takes the rest. Both read `stores/{s}/transfers` by the text field `businessDate`. Neither is in DEFAULT_REPLAY_KINDS.
2. **What a handover is, in one shared function both kinds call:** a posted transfer whose source is `cash__cashier` or a linked account the cashier holds in v2, whose target the office holds in v2, on a day that has a v1 sales report. `viaRemit` and `reason` decide nothing.
3. **`remittance` kind.** One v2 remittance per v1 day, with one line per handover, cash and online, each to its own transfer's target. The document handed to `land` carries only the day's remittance fields and that day's transfers, so the content hash notices a changed transfer. A day is listed when v1 says it was remitted, or when any transfer that day leaves the drawer or an online account.
   - The cash lines must add up to `actualRemittanceCash` and the online ones to `actualRemittanceOnline` (absent counts as zero). A difference refuses the day with both figures.
   - No handover and both figures zero: skipped grey, "no money moved in v1".
   - `cashDestAccountId` is no longer read. The shortage charge code stays as it is.
4. `settleThrough` is the day itself; `remittedOn` is the Manila day the last of its transfers was made (`createdAtMs`). When that is after the run's last day, the day waits: amber, never red.
5. The replay never declares an overage. More handed over than v2 says is owed, or less with no difference recorded in v1, is refused with both figures. The first cause is an expense or payment of that day that has not landed yet, so the sentence says to run the other kinds first. If it stays, a person records that day by hand in v2 (what is owed as a handover, the rest as a transfer); one day in 86 was like this.
6. Oldest day first. A day that cannot settle alone because an older one still owes is refused naming that older day, as today.
7. **`cash_transfer` kind.** Everything that is not a handover lands through `createMoneyTransfer`: `amountIn` = amount, `amountOut` = amount + fee, notes = reason, dated `businessDate`, `requestId` from `unspentReplayId`. A handover is skipped grey, "belongs to the handover of its day"; a voided one is skipped grey. An account with no link refuses, naming the account's kind, never its label or number.
8. **December's last cash.** The opening count of 31 December still holds cash handed over in January. A transfer whose `businessDate` is on or before the store's opening balance date, made after it, lands as a plain transfer on the day it was MADE; its v2 days owe nothing. The list looks 31 days further back than the run to find them (`shortcut:` comment). One made on or before the opening date is skipped grey, "the opening balance already holds it". A store with no posted opening balance refuses such a transfer with a plain sentence.
9. **Match.** `v2Totals` of the remittance kind gives `cash` and `online` beside `amount` and `variance`; `actualRemittanceCash` and `actualCash` compare with `cash`. `actualRemittanceOnline` keeps its comparison with the tender rows. A transfer's cell compares per date, on the date it landed.
10. A wipe reverses the remittance (as built) and voids the plain transfer (`voidMoneyTransfer`), only when the replay made it. A second replay after a wipe lands everything again.
11. Field check: a transfer field map beside the other ones in `packages/etl/src/replay/`; an unknown field refuses the record by name. `runFieldCheck` covers both kinds.
12. An unlinked or inactive account, a day not verified, and a closed month stay the domain's own refusals.

## Tests, each shown to fail first
One made-up week through all kinds, days verified: an ordinary day; a day with the drawer below zero and all the online money handed over; a day with three cash handovers; a day handed over before an older one; online money handed over in cash; an office top-up; an office deposit to a bank account; a December handover made in January. After it: every day settled, no open variance, and the drawer, each wallet and each office account hold v1's figure. Wipe, check the accounts are back, replay again, same figures. Then each refusal: sums that differ, handed over more, handed over less, an unlinked account, an unknown field, a day not verified, an older day owing, handed over after the run's last day. Mutants: drop the online lines; date the handover on the day itself; skip the 31-day look back; land a handover as a transfer too.

## Docs
The replay README, `docs/ops/cutover-runbook.md` (order of kinds and "run until nothing new lands"; set the drawer float after the replay; handovers of the last January days made after 31 January are recorded in v2 only; ruling 5's day by hand), `777-replay-r1c.md` section 2 marked replaced.

Commits, tests first: spec; the shared "what is a handover" function with its field map; the reworked `remittance` kind; the `cash_transfer` kind; match and wipe; docs, then `npm.cmd run toc` and `node scripts/build-ask-knowledge.mjs`. Run every existing replay, remittance and money transfer test before you finish. Give each mutant's failing sentence.
