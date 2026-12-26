# WO-32 (T-777, DEF-1103): a day the drawer paid out more than it took in still owes all its online money

**Ian, 26 Dec 2026: "yes hand over all gcash".** The cashier hands over all the online takings, and the office puts cash back in the drawer (Top up, WO-12). Bible row 628 amends rows 145 and 157 on this one point.

## Today
A day owes one pooled figure, so a drawer at -5,000 and a wallet at +20,000 owe 15,000, and handing over the 20,000 is refused.

## Rule
**What a day owes = the sum, over the cashier's accounts, of that account's net movement that day, never less than zero per account, minus what posted handovers settled.** Each account stands alone; a shortfall in one never lowers what another owes, on the same day or another day.

1. **One rule in four reads** (`packages/db/src/repo/remittance.ts` `endDayReports`, `endDayReportsForStores`; `findings.ts` `storePositions`; `cashierMovementByAccount`). Movement is first summed per date AND account (the money account a line names, else the GL code), then per date. Share the piece of SQL if it stays readable; otherwise one test holds all four together.
2. `EndDayReport` gets `due` (the sum of the positive accounts) and `shortfall` (the sum of the negative ones, as a positive figure). `movement` stays the net. `owed = due - allocated`. `movement = due - shortfall` always.
3. A day stays in the list when `due`, `movement` or `allocated` is not zero. A drawer at -5,000 with a wallet at +5,000 has movement 0.00 and still owes 5,000: today it would vanish.
4. `cashierMovementByAccount` floors per account PER DATE, then sums the dates. Otherwise the drawer's -5,000 on day 1 lowers what the handover form accepts for day 2's cash. Update the comments there and above check 1 in `createRemittance`: the bound must stay at or above what the account truly owes.
5. `remittanceStateOf` compares `allocated` with `due`, not with `movement`.
6. `tillFloorPosition`: open days keep the net movement; closed days use the new `owed`. So after such a day the float reads short by exactly the drawer's shortfall until the office tops it up, and the page's "below its float" line and Top up button show that amount. No other change there.
7. `allocateFifo`, the variance, the charge, the settle-through choice and every posting stay as they are.
8. **Remittance page.** "Still owed" shows the amount owed; when the drawer or a wallet went below zero, the muted line "Drawer paid out X more than it took in" stands under it (alone when nothing is owed, as today). If the account below zero is a wallet, its own name stands in place of "Drawer". A day whose `owed` is below zero for another reason (an expense typed after the handover) keeps today's words. A mixed day belongs in "Not yet remitted" while it owes, and reads Remitted once all its online money is in. `splitDays`, `isNegativeOwedDay` and the State filter follow. The page description says in one short sentence that each account counts by itself.

Transfers between the cashier's own accounts stay outside a day, as now. One moving wallet money into the drawer on such a day would leave the wallet short of what the day owes. Lipa made none in 168 transfers since October. Mark the limit with a `shortcut:` comment beside `CUSTODY_SOURCE_TYPES`; do not build for it.

No migration, no new setting, no backfill. Days settled under the old rule can show the drawer's shortfall as still owed; v2 holds test data only until the clean start.

## Tests, each shown to fail first
- Drawer -5,000, wallet +20,000, verified: owes 20,000; a handover of the wallet's 20,000 with no declared overage is accepted, no variance, the day reads Remitted.
- The same with 15,000 handed over: a shortage of 5,000 on that day.
- Drawer -5,000, wallet +5,000: the day is listed and owes 5,000.
- Day 1 drawer -5,000 and wallet +20,000, day 2 drawer +30,000: one handover of 30,000 cash and 20,000 online is accepted with nothing declared; one centavo more from the drawer is refused.
- Two wallets, one below zero: the other owes all of its own.
- Cash only, drawer below zero: owes 0.00, reads Nothing owed, the sentence shows.
- A float store: after the wallet handover the float is short by 5,000; an office transfer of 5,000 brings it back on target.
- One store with every shape above: `endDayReports`, `endDayReportsForStores` and the custody findings give the same figures; `movement = due - shortfall` on every row.
- An ordinary day (all accounts above zero) is unchanged to the centavo.
- Mutants: floor after summing the days in point 4; pool the accounts in `storePositions` only; use `movement` in point 5; drop `due` from the "stays in the list" rule.

## Docs
GLOSSARY `owed` (remittance); `docs/ask-erp-manual.md` "Remittance: days below zero and Top up"; the README of the page and the domain folder; DEF-1103 `fixed`. The headers of `repo/remittance.ts` and `remittance/index.ts` that say "net movement".

Commits: spec; tests and the reads; the page; docs, then `npm.cmd run toc` and `node scripts/build-ask-knowledge.mjs`.
When it works, take screenshots from your own scratch database with made-up names: C:/shareat/c28-remittance-1280.png and c28-remittance-390.png, showing a mixed day, a cash-only day below zero, an ordinary day and the Top up line. Look at each yourself first and fix what looks wrong. Port 9008; stop your server when done.
