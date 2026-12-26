# WO-30 (T-777 S2): January's handovers and transfers. Facts and rulings, not yet a build order

Replaces the `cash_transfer` part of `777-replay-r1c.md` section 2: its "remittance rule" does not work. WO-29 is live. Ian answered DEF-1103 on 26 Dec 2026 (all the online money is handed over); WO-32 builds that and comes first.

## Counted on Lipa's real records (read-only, 1 Oct to 26 Dec, 86 sales days)
- 168 transfers, none voided, no fee. 160 are handovers: 76 cash (75 to the office cash, 1 to an office online account) and 84 online (82 to an office online account, 2 to the office cash). The other 8: 6 from the office cash to the drawer, 2 from the office cash to an office online account.
- The day's `actualRemittanceCash` equals the sum of its cash handovers on every day, and `actualRemittanceOnline` equals its online ones on every day. Three days have 2, 3 and 6 cash handovers.
- `cashDestAccountId`, `remittanceDiscrepancyCash`, `remittanceRefNo` and the shortage fields are on NO day. So the built `remittance` kind refuses every day ("names no destination account"). The destination is only on the transfer.
- 16 days have a drawer below zero: no cash handed over, all the online takings handed over, and `remittedAt` set.
- 1 day handed over more than it owed, with no difference recorded. 2 days not handed over yet.
- A handover is made 0 to 9 days after its day. `viaRemit` cannot be used to tell them apart (28 handovers lack it, one says false).

## Rulings (BOSS)
1. One v2 remittance per day, with one line per v1 handover, cash AND online: v2 adds the drawer and the cashier's wallets into what a day owes. An online handover landed as a plain transfer would leave its day unpaid, and every later day would then be refused.
2. A handover is a transfer from `cash__cashier` or an `online__` account the cashier holds to one the office holds, on a day that has a v1 sales report. Everything else, and a handover on a day with no report, lands as a plain transfer. The sums in point 2 above are checked per day; a day that differs is refused with both figures.
3. The kind runs AFTER everything that touches the drawer (order 65, after the salary repayments; plain transfers after it): what a day owes is only right once its expenses are in. Before that it refuses, naming what v2 says is owed and what v1 handed over. The runbook says how many runs a month takes.
4. `settleThrough` (WO-29) = the day itself; the handover date = the Manila date the last of its transfers was made.
5. More handed over than owed, with no difference in v1: declared as an overage, so it stays visible as an open item. At a store with a drawer float it is refused with both figures; the runbook says to set the float after the replay.
6. The match compares the day's cash with cash and online with online. WO-28's field check gets both kinds.
7. Proof: one made-up week, days verified, then all kinds: a day below zero, a day with three cash handovers, one handed over out of order, a top-up. Every day settled, no open item, drawer, wallets and office equal to v1. Then wipe and do it again.
