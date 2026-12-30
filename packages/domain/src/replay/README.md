# The v1 replay

Copies what the old ERP holds into v2 through the live domain functions, so the two can be compared. Spec: `docs/tasks/725-replay-harness.md`.
A record ends `landed` or `refused` with a plain reason. A wipe takes back only what the replay made, highest order first.

| Kind | Order | What lands | Runs by default |
|---|---:|---|---|
| `sales_day` | 10 | v1 sales days | yes |
| `supplier_invoice` | 30 | supplier invoices | no |
| `cash_request` | 35 | cash request floats: release and return | no |
| `expense` | 40 | expenses | no |
| `supplier_payment` | 50 | supplier payments | no |
| `advance` | 55 | salary advances and staff charges | no |
| `advance_repayment` | 58 | cash paid back on advances | no |
| `remittance` (Handovers) | 65 | a day's cash and online handovers, as one v2 remittance | no |
| `cash_transfer` (Transfers) | 70 | every other v1 transfer | no |
| `loyalty_*` | own | the loyalty programme, org-wide | no |

Before a replay of cash requests, link each asker once: `scripts/replay-requesters.ts` (v1 names them by login). Expenses, supplier payments and advances paid from a float wait until its request has landed.

The field names, dates and lists are v1's real ones (T-777 WO-28): invoice dates are timestamps, supplier payments are read from each supplier's own records (the `paymentsIndex` summary only proves none was missed), and where a payment left comes from `paymentSource`. `scripts/replay-field-check.ts` checks a month of them before a replay.

**Handovers and transfers (T-777 WO-30).** A handover is a posted v1 transfer from the drawer or a cashier account into an office account, on a day with a v1 sales report (`handover.ts`; `viaRemit` and the reason decide nothing). The `remittance` kind lands each day's handovers as one remittance, oldest day first: they must add up to v1's cash and online figures, it never declares an overage, and a handover made after the run's last day waits. Every other transfer is a `cash_transfer`. A transfer dated before the store's posted opening balance but made on or after it lands on the day it was made (the list looks 31 days back); one made earlier is already in the opening count. Run all kinds, then run again until nothing new lands.

After a replay of salary advances, `scripts/replay-advance-balances.ts --org= --store= --on=` compares each person's balance, v1 against v2 (read only).
