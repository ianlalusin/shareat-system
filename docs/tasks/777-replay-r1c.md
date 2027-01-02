# T-777 — Replay R1c: channel settlements, cash transfers, recurring records, AR charges and collections

> **Status:** S1 DROPPED TOO, 26 Dec 2026 (section 11): January's payouts are uploaded in v2, not copied. SCOPE CUT 23 Dec 2026 (BOSS) after the live count, section 9. **Build S1 (settlements, with the platform charge and refund action) and S2 (transfers) for Lipa only. S3, S4 and S5 are dropped:** nothing or almost nothing to replay. Ian verifies the January sales days (bible row 607).

Builds on T-725/726/732. All v2 facts read at `origin/main` ea9fb9fa. v1 facts read from `C:\shareat\v1-erp-src\src` (v1 paths below are relative to it; "act/" = `lib/actions/`). v2 "rep/" = `packages/domain/src/replay/`, "dom/" = `packages/domain/src/`. No live data was read; see "Needs a live count".

## Read this first: five findings
1. **Settlements wait for verified days.** `recordChannelSettlement` needs a `verified` sales day (dom/channel-settlements/index.ts:694); the replay verifies none. Same for remittances already built.
2. **A day with credit sales cannot be verified at all** (dom/sales-days/routing.ts:333). So AR charges, and the settlements and remittances of those days, are blocked (Needs Ian 2).
3. **Every v1 recurring expense is refused today**: v1 writes it with no `receiptId` (act/recurring-expense.actions.ts:357, :762) and rep/expense.ts:140 refuses that.
4. **No production writer of `money_account` links was found**: `insertLink` callers in scripts/lib/master-data-apply.ts:141/265/467 cover items, parties, staff only. Ask live (Q9) before any slice.
5. **Not every transfer is a new movement**: v1 counts ANY cashier-to-office transfer toward the day's remittance (lib/server/remittance-status.ts:77-101), which the `remittance` kind already moves.

## The four classes (726/732)
OWN = v2 stores it, mismatch refuses. CHECKED BY = another record owns it; saved in `v1_checks`. KEPT = no column; stays in the replay record. GAP = money with no v2 place; non-zero refuses. Any field not listed → "unknown v1 field <name>".

## 1. Collections, writers, statuses, v1 effects
| kind | v1 path / date field | writers (shape) | statuses | what v1 changes |
|---|---|---|---|---|
| `channel_settlement` | `stores/{s}/channelSettlements/{id}` / `businessDate` | act/channel-settlement.actions.ts:409 (day payout, id `chsettle_<channel>_<date>` :110, no `type`); act/channel-settlement-batch.actions.ts:360 (`type` `adjustment` or `refund`, :362) | posted (no flag); `isVoided` (:705). Adjustments have no void | Create: receivable paid, fee expense docs (`ar_collection` method, :341), mirror `arCollections/{same id}` (:366), journal dated businessDate, optional loan payment after commit (:473-510). Void (:548): all reversed; refused if a loan was docked. Adjustment: bank out, expense; no receivable |
| `cash_transfer` | `stores/{s}/transfers/{id}` / `businessDate` | act/transfer.actions.ts:132 (no type file) | `posted`; `voided` (:264) | Create: journal at once; may move the sales day to partially_remitted/remitted. Void: reversing legs, day recomputed. No approve step |
| `recurring_record` | `stores/{s}/recurringExpenseRecords/{id}` / `dueDate` | act/recurring-expense.actions.ts:381/:395 (manual), :316/:330 (prepaid), :586-:792 (auto-pay), :500 (skip); act/payroll-staff-payout.actions.ts:877, delete :1370. Type types/index.ts:3215 | `pending`, `paid`, `skipped` (:3165). No void: a voided expense leaves the record `paid` | The record posts nothing. Money: the expense doc (`sourceType:'recurring'`, `sourceId` = template), or in prepaid mode a `prepaidItems` doc and its journal (:256-:332) |
| `ar_charge` | `stores/{s}/arTransactions/{id}` / `businessDate` | act/ar-credit-sale.actions.ts:264 (manual); act/ar-channel.actions.ts:175 (`sourceType:'channel_sales'`); lib/financial/commissary/branch-sale-ar.ts:160 (`'commissary_dispatch'`, ids `bsale_`/`settle_`). Type types/index.ts:2068 | `unpaid`, `partial`, `paid`, `voided`, `written_off` (:1688); channel void reopen writes `open` (channel-settlement.actions.ts:548+) | Create: AR up (journal is AR-in only; revenue comes from the sales day). Edit restates amount. Void (:120) refused once collected. Write-off (:556): AR down, bad debt |
| `ar_collection` | `stores/{s}/arCollections/{id}` / `collectionDate` | act/ar-collection.actions.ts:551 (create), :192 (apply); settlement mirror (channel-settlement.actions.ts:366); lib/financial/commissary/branch-payment-mirror.ts:250 (`bpay_`). Type types/index.ts:2105 | `pending_verification`, `verified`, `rejected`, `applied`, `voided` (:1690) | Create posts NOTHING. Apply posts money + fee and lowers receivables (:91-:192). Platform fee also makes an expense doc (:657, `sourceId` = collection :671). Void (:368): reverses, voids that fee doc |

Land only `applied` collections and posted settlements/transfers. `voided`/`rejected` → grey "voided in v1". `verified`/`pending_verification` collection → "not applied in v1" (grey; re-judged each run, rep/run.ts:217-254).

## 2. Field tables
### `channel_settlement` (v1 = channel-settlement.actions.ts:409-468 unless said)
| v1 field | class | v2 column / function input |
|---|---|---|
| `id`, `storeId` | KEPT | link path; store from the replay store |
| `platform` | KEPT | checked against the mapped channel |
| `channelId` | OWN | `channelId` via `v1_erp_channel_links` (packages/db/schema/pos-v1.ts:395); unmapped → refuse |
| `businessDate` | OWN | `businessDate`, `settledOn`, `salesDayId` (the landed `sales_day` link) |
| `recordedGross` | OWN | `grossAmount` → `gross_amount`. See note |
| `gross` | KEPT | `v1_checks.platformGross` |
| `net` | OWN | `netDeposited` |
| `feeBreakdown.commission` / `.marketing` / `.platformFee` / `.penalty` | OWN | same-named `deductions` |
| `feeBreakdown.vat` / `.wht` | OWN | `vatOnFees` / `withholdingTax` |
| `fees` | OWN check | must equal the sum above |
| `variance`, `settlementGain` | OWN check | v2 derives them; differ → refuse naming both |
| `loan.loanId`, `loan.amount`, `loan.loanStoreId` | OWN | `loanLegs[{loanId,amount,ownerStoreId}]`; needs the `loan` kind (R2) and a loan link that does not exist yet → wait "loan not replayed yet" |
| `loan.loanStoreKey`, `.payerStoreKey`, `crossStore`, `loanStoreId`, `crossStoreLoanStoreId`, `loanPaymentId` | CHECKED BY loan | `v1_checks` |
| `destPaymentAccountId` | OWN check | must link to the channel's configured destination; else refuse |
| `destLabel`, `source`, `createdAt`, `createdByUid`, `voidedAt`, `voidedByUid`, `voidReason` | KEPT | audit row |
| `isVoided` | — | grey "voided in v1" |
| `reference` | OWN | `reference` |
| `receivableId` | CHECKED BY sales_day | the day's channel row must equal `recordedGross` |
| `expenseIds` | CHECKED BY expense | those docs' sum = fees + variance |
| `type`, `amount`, `expenseId`, `subCategory`, `settlementId`, `createdVia` (adjustments, batch.ts:360-368) | GAP | "gap.platform charge" (Needs Ian 4) |

Note on gross: v2 clears `min(channel outstanding, gross)` pooled over all unsettled days (index.ts:453). Passing v1's `gross` would lose v1's shortfall or gain. Passing `recordedGross` makes v2's difference equal v1's. If outstanding < `recordedGross`, refuse.

### `cash_transfer` (transfer.actions.ts:132-153)

> **REPLACED 27 Dec 2026** by `777-wo-30-replay-handovers-and-transfers.md`: the "remittance rule" below does not work (no v1 day names a destination account). Kept for the field table only.
| v1 field | class | v2 |
|---|---|---|
| `id`, `storeId` | KEPT | link path |
| `businessDate` | OWN | `transferDate` |
| `sourceAccountId`, `targetAccountId` | OWN | `fromMoneyAccountId`, `toMoneyAccountId`: `cash__cashier`/`cash__office` = the store's one such cash account (rule of rep/remittance.ts:310-313); `online__<id>` = money_account link; any other prefix → GAP "gap.transfer account" |
| `amount` | OWN | `amountIn` |
| `feeAmount` | OWN | `amountOut` = amount + fee |
| `feeAccountId`, `feeAccountLabel` | KEPT | `feeAccountCode` omitted → default 6870 |
| `sourceAccountLabel`, `targetAccountLabel`, `createdAtMs`, `createdByUid`, `voidedAt`, `voidedByUid` | KEPT | audit row |
| `reason` | OWN | `notes` |
| `viaRemit` | KEPT | used with `reason` to classify (lib/financial/remittance-transfer.ts) |
| `status` | — | `voided` → grey |

Remittance rule. A posted transfer `cash__cashier` → office-owned target on a date whose v1 day holds `actualRemittanceCash > 0`: if all such transfers that date sum to it and all go to `cashDestAccountId` → grey "belongs to the remittance" (CHECKED BY remittance); otherwise refuse all of them "cannot tell which transfers the remittance covers". No remittance on that day → land. **Online-source remittance transfers (`online__…`) are landed here**: rep/remittance.ts:325 moves cash only.

### `recurring_record` (types/index.ts:3215-3230)
| v1 field | class | v2 |
|---|---|---|
| `id`, `storeId`, `recurringExpenseName`, `periodKey`, `notes`, `paidByUid`, `paidAt`, `createdAt`, `updatedAt` | KEPT | audit row |
| `recurringExpenseId` | CHECKED BY expense | equals expense `sourceId` |
| `dueDate` | CHECKED BY expense | equals expense `dayKey` |
| `amount` | CHECKED BY expense | equals expense `totalAmount` |
| `expenseId` | OWN | link `v2_id` = that expense's replayed id |
| `status` | — | `pending`/`skipped` → grey "no money in v1" |
| `prepaidItemId` (written :318, :332, :689; not on the type) | GAP | "gap.prepaid purchase" |

**The expense kind owns the money. This kind posts nothing**; it only points at the landed expense, so nothing can post twice. Expense not landed → wait "its expense is not replayed yet". Voided expense → grey. `payroll__` rows: the expense is a non-cash lump sum owned by payroll (R2) → wait.

### `ar_charge` (ar-credit-sale.actions.ts:264-296)
| v1 field | class | v2 `recordCharge` (dom/ar/index.ts:218) |
|---|---|---|
| `customerId` | OWN | `customerId` via link entity `customer` |
| `businessDate` | OWN | `chargeDate` |
| `creditAmount` | OWN | `totalAmount` |
| `receiptNo` / `referenceNo` | OWN | `referenceNo` |
| `notes` | OWN | `notes` |
| (none in v1) | — | `revenueAccountCode`: TO CONFIRM (Needs Ian 2); `dueDate` null |
| `totalBillAmount`, `amountPaid` | CHECKED BY sales_day | part paid at the till is in the day's cash |
| `collectedAmount`, `outstandingAmount`, `platformFeeApplied`, `settledViaChannelSettlement` | CHECKED BY ar_collection / channel_settlement | match only |
| `writeOffAmount`, `writeOffReason`, `writtenOffAt`, `writtenOffByUid` | GAP | `writeOffCharge` (:845) refuses the charge's own author, i.e. the replay |
| `sourceType` | — | `channel_sales` → grey "belongs to the sales day"; `commissary_dispatch` (+`commissaryOrderId`) → grey "belongs to the commissary order" (R3); null/`manual` → land |
| `channelId`, `sourceRef` | KEPT | channel rows only |
| `id`, `storeId`, `customerName`, `type`, `dayKey`, `paymentAmount`, `cashierLocalUserId`, `cashierName`, `status`, `isVoided`, `voided*`, `created*`, `updated*` | KEPT | audit row (`dayKey` must equal `businessDate`) |

### `ar_collection` (ar-collection.actions.ts:551-592, apply :192-205)
| v1 field | class | v2 `recordCollection` (dom/ar/index.ts:449) |
|---|---|---|
| `customerId`, `collectionDate` | OWN | `customerId`, `collectionDate` |
| `amount` + `platformFee` | OWN | `amount` (GROSS) and `platformFee`; v1 `amount` is the cash received |
| `allocations[].receivableId`, `.amountApplied`, `.platformFee` | OWN | `allocations[{chargeId, amountApplied + fee}]` via replayed charge links |
| `destAccountId` (else `method` + `paymentAccountId`) | OWN | `moneyAccountId`, as for transfers |
| `proofOfPaymentPath`/`Url` | OWN | `receiptFileId`, purpose `ar_collection_proof` (dom/files/index.ts:58); copied as in 732 "Photos". Online with no copy is refused by v2 |
| `referenceNo` (else `receiptNo`), `notes` | OWN | `referenceNo`, `notes` |
| `unallocatedAmount`, `overageAmount`, `overageAsStoreCredit` | OWN check | v2 surplus → 2140; must equal v1 |
| `allocatedAmount`, `linkedReceivableId`, `collectionMode`, `coverage*`, `paymentAccountLabel`, `status`, `isApplied`, `applied*`, `verified*`, `verificationNotes`, `id`, `storeId`, `customerName`, `dayKey`, `isVoided`, `voided*`, `created*`, `updated*` | KEPT | audit row |
| `createdVia:'channel_settlement'`, `settlementId`, `platform`, `feeBreakdown`, `netDeposited`, `settlementGain`, `loanDeduction` | — | whole doc grey "belongs to the channel settlement". **Never post it** |
| `source:'branch_payment_mirror'`, `branch*`, `allocations[].orderId/.branchDeliveryId` | — | grey "belongs to the commissary flow"; whether v2 `recordPayment` settles that side: TO CONFIRM |

## 3. Landing functions, needs, capability, v2 refusals
The actor is `manager` (rep/actor.ts:36). Capabilities in packages/auth/src/capabilities.ts.
| kind | function | requires first | actor holds | v2 refuses what v1 allowed |
|---|---|---|---|---|
| settlement | `recordChannelSettlement` (dom/channel-settlements/index.ts:694) | verified day (hence submitted, verify.ts:156), channel link, destination set on the channel, open month | `record_ar_collection` yes (:1101). `set_channel_payout` NO (:1196, admin): a person sets destinations | unverified day; second settlement per channel-day; difference past tolerance without a person's reason (v1 booked it silently up to the same limit on shortfall); nothing outstanding; non-platform channel receivable |
| transfer | `createMoneyTransfer` (dom/money-transfers/index.ts:71), `requestId` = uuid v5 with wipe generation as rep/supplier-payment.ts:41 | both accounts, open month | `transfer_funds` yes (:1015) | overdraw of the source; same source and target |
| recurring | none (link only) | expense landed | n/a | — |
| charge | `recordCharge` (dom/ar/index.ts:218) | customer link, revenue rule | `approve_buyer` yes (:1086), `override_credit_limit` yes (:1099) | inactive customer; over credit limit (the replay passes NO override reason) |
| collection | `recordCollection` (:449) | every allocated charge landed | `record_ar_collection` yes; `transfer_funds` for another store | no allocation; allocation above outstanding; online without proof; allocation to a `channel_sales` receivable (not a v2 charge) → "paid a delivery day by hand: record it as a settlement" |

## 4. Sales-day and expense checks these satisfy
| waiting check | satisfied by | rule |
|---|---|---|
| day `plus.arPaymentsCashier` (packages/etl/src/replay/v1-sales-day-fields.ts, V1_NESTED_FIELDS) | `ar_collection` | Σ cash collections into the cashier account, by store + date, landed |
| day remittance fields | built `remittance`; `cash_transfer` adds the cross-check above | — |
| day `creditSales` (OWN) | `ar_charge` | add a match check: Σ manual charges of the date = `creditSales` |
| expense refusals "belongs to the channel settlement" (rep/expense.ts:123-129) | `channel_settlement` | compare `expenseIds` sum; show on the settlement cell |
| expense red `ar_collection` rows of manual collections (`supplierId:'SYSTEM'`, `sourceId` = collection) | `ar_collection` | change rep/expense.ts: grey "belongs to the AR collection"; add the prefix to EXPECTED_REFUSAL_PREFIXES |

Not satisfied by R1c: cash request, advance, vendor refund checks.

## 5. Order, wipe, idempotency, totals, refusals
- Order: sales_day 10, remittance 20, **cash_transfer 25**, invoice 30, **cash_request 35**, expense 40, payment 50, **advance 55, advance_repayment 58**, **ar_charge 60, ar_collection 70, channel_settlement 80, recurring_record 90**. Wipe is descending (rep/run.ts).
- Kinds run one at a time over the whole range, so an outflow can be refused before its funding inflow has landed. Refused records are re-judged, so **run twice** and compare; do not bypass the draw rule.
- All run only by `--kinds=` (rep/kinds.ts:66 unchanged).
- Key: kind + v1 path + content hash; landed-then-changed = "changed in v1". Charge, collection and settlement have no request id: the link written in the same transaction is the guard.
- Wipe, only rows the replay created: `voidChannelSettlement` (index.ts:1109), `voidCollection` (ar:732), `voidCharge` (ar:358, after collections), `voidMoneyTransfer` (money-transfers:254), recurring returns `wiped` and touches nothing. Person-made dependants block with their sentence.
- Totals per store and date, live rows only: settlement count + Σ cleared (= v1 `recordedGross`), extra net, fees, variance, loan; transfer count + Σ `amount_in`, extra fees; recurring count + Σ paid amount; charge count + Σ total; collection count + Σ gross, extra cash-to-cashier, fees, surplus. `v1Amount` matches each.
- Every new listing uses `listByField` (dom/pos/v1-erp-feed.ts:164) on the date field above.
- Extend GREY_REFUSAL_KINDS and EXPECTED_REFUSAL_PREFIXES (rep/constants.ts:17,24) with: "belongs to the remittance", "belongs to the sales day", "belongs to the commissary", "no money in v1", "not applied in v1". WAITING_REFUSALS (:33): day not verified, loan not replayed, expense not replayed, charge not replayed. Add the kinds to `loadGaps` (rep/match.ts:81).

## 6. Ledger entries (docs/POSTING-PATTERNS.md; the replay chooses none)
| kind | patterns |
|---|---|
| settlement | `channel_settlement.plain`, `.promo_credit`, `.loan_two_legs`, `.shortfall_acknowledged` (§ Channel settlement, from line 1290) |
| platform adjustment/refund | none fits: `channel_charge.period_fee` (line 1483) credits 1220, v1 paid from the bank. Not posted until Needs Ian 4 |
| transfer | `transfer.cash.simple`, `transfer.cash.with-fee` (lines 594-616) |
| recurring | posts nothing |
| collection | `ar_collection.no-fee`, `.with-platform-fee`, `.cross-store` (lines 699-744) |
| charge | NO pattern heading found. Code posts Dr 1210 (customer) / Cr `revenueAccountCode` (dom/ar/index.ts:132-156). The planner must add the pattern before S4 |

**Double-count risks.** (a) T-707 Grab/Foodpanda totals become the day's channel rows, whose verification raises 1220/revenue: settlements only clear 1220; `channel_sales` charges never land. (b) Settlement fee expense docs and mirror collections: grey, as above. (c) Do not also upload January platform files in v2 (T-511): one settlement per channel-day, and approve can correct the day. (d) Remittances: the rule in section 2. (e) Manual AR charge revenue is already in the day's sales: Needs Ian 2. (f) **v2's nightly recurring job** (dom/recurring-expenses/job.ts:98) drafts its own bill and expense for any active v2 template: keep templates paused until February. (g) Collection platform fee posts once, inside the collection.

## 7. Slices (one PR each; Sonnet builder and Sonnet auditor; order of launch value)
| slice | content | red tests first | mutants to kill |
|---|---|---|---|
| S0 | read-only counts (below); account-link writer if Q9 is empty | a linked `online__` id resolves per store, org link as fallback | store-level link ignored |
| S1 settlement | kind, fields, waits, match cell | verified day lands with v1 variance reproduced while two other days are unsettled; unverified day waits; adjustment refused to Gaps; mirror collection never posts; wipe only replay rows | pass `gross` for `recordedGross`; drop the variance compare; `vat`/`wht` swapped; drop verified check |
| S2 transfer (replaced by WO-30) | kind + remittance rule | cashier→office equal to the day's remittance = grey, no entry; unequal = all refused; online remit transfer lands; fee gives 6870; wipe and re-run posts once | classify by `viaRemit` only; `amountOut` = amount; fixed generation 0; skip wipe author check |
| S3 recurring | record kind; recurring bill rule if Needs Ian 3 yes | paid record links the expense and adds no journal entry; skipped grey; prepaid on Gaps; wipe leaves the expense | record creating an expense; wipe voiding the expense; `pending` treated as paid |
| S4 charges | after Needs Ian 2: posting pattern, day verification change, kind | manual charge + verified day posts revenue once; channel and commissary rows post nothing; over-limit refused | land `channel_sales`; `totalBillAmount` for `creditAmount`; pass an override reason |
| S5 collections | kind, proof copy, expense-kind change, `arPaymentsCashier` check | fee collection equals `.with-platform-fee`; verified-not-applied lands nothing; surplus on 2140; fee expense doc grey | drop fee from gross; post a `verified` one; post a settlement mirror |

Each slice also: classification total (unknown field refuses), idempotent re-run, kind absent from the ERP button, no write to v1, usual guards.

## 8. Needs Ian
| # | question | recommended | if he says nothing |
|---|---|---|---|
| 1 | Who verifies January sales days in v2? | A manager submits and another verifies, weekly; the replay never verifies | Settlements (and remittances) stay amber; 1220 is not cleared |
| 2 | Days with customer credit: v2 cannot post them. Change verification so the day's credit becomes each customer's debt (one revenue posting)? | Yes; planner specs it with the ledger pattern | Those days stay unverified, their settlements wait, manual charges and their collections are not replayed |
| 3 | Recurring expenses have no bill. Let the replay make the same placeholder pending bill v2's own recurring job makes (no invented paper claimed)? This is a `recurring` exception to the 16 Dec "no invented bills" ruling | Yes | They stay refused on Gaps; recurring records wait |
| 4 | Platform charges and refunds taken straight from the bank have no v2 action. Build one? | Yes, only if the January count is above zero | Refused, listed on Gaps with amounts |
| 5 | A settlement past tolerance needs a person's reason. May the replay record "accepted in v1 by <name> on <date>"? v1's own auto limit is the same size, so only forced gains should hit it | Yes, gains v1 explicitly recognised only | Refused and listed; a person records it in v2 |

## Needs a live count (read-only; window 2027-01-01..31, and until January exists run 2026-11-01..12-31 as a proxy)
1. `channelSettlements` by `businessDate`: per store, split by `type` (none/adjustment/refund), `isVoided`, `loan != null`, `crossStore`, `variance > 0`, `settlementGain > max(50, 10% of gross)`, `source`; and the distinct set of field names (agent scripts outside this source may have written other shapes).
2. `arCollections` by `collectionDate`: by `status`, `createdVia`, `source`, `method`, `platformFee > 0`, allocations to ids starting `ch_` / `bsale_` / `settle_`, `unallocatedAmount > 0`. Also: settlements with no mirror collection.
3. `arTransactions` by `businessDate`: by `sourceType`, `status`, `writeOffAmount > 0`; distinct `customerId` of manual rows.
4. `salesDays` by id in range: days with `creditSales != 0`, and whether it equals Σ manual `creditAmount` that date.
5. `transfers` by `businessDate`: by `status`, `viaRemit`, (source prefix, target prefix) pair, `feeAmount > 0`; distinct `feeAccountId`; per date, Σ cashier→office vs the day's `actualRemittanceCash`.
6. `recurringExpenseRecords` by `dueDate`: by `status`, with `expenseId`, with `prepaidItemId`, `recurringExpenseId` starting `payroll__`; `paid` rows whose expense is voided.
7. `expenses` by `dayKey`: `sourceType == 'recurring'` count and sum; `createdVia` = `channel_settlement` / `channel_adjustment`; `supplierId == 'SYSTEM'` with `ar_collection`.
8. `prepaidItems` by `coverageStartDate`: count and sum.
9. v2 (not v1): `v1_master_links` rows by `entity` (is `money_account` empty?); `v1_erp_channel_links` per store; channels with no destination account; active `recurring_expenses` templates.

All-date counts on 14 Dec (docs/plans/replay-v1-counts-2026-12-14.json): settlements 1,665, AR transactions 1,488, collections 1,040, transfers 969, recurring records 216.

## 9. The live count (23 Dec 2026, read-only, Lipa, 1 Nov to 23 Dec, 52 sales days) and what it decides
| what | count | ruling (BOSS) |
|---|---|---|
| Settlements (`type` none) | 59, all with their mirror collection; 29 with a loan; none voided, none cross-store, no variance | S1 |
| Platform charges and refunds straight from the bank (`type: 'refund'`) | 73, more than the settlements | S1 builds the action (section 8 question 4 = yes). Grab and Foodpanda will keep doing this after 1 Feb, so it is a live need, not only a replay one |
| Settlement gain past the limit | 1 | No replay rule (question 5 = no). A person records it in v2 |
| Transfers | 96, all posted, no fee. Online to online 49, cash to cash 44, cash to online 3. Cashier to office equals the day's remittance on 51 of 52 days | S2, with the section 2 remittance rule |
| Recurring expense records | 13, all still pending; no expense made from one | S3 dropped, question 3 not needed |
| Customer credit typed by a person (`sourceType: 'manual'`) | 3 rows, on 3 days (17 more rows are the commissary's own flow) | S4 dropped, question 2 not built. BOSS lists each such January day; how a v2 day with credit gets verified is settled when one appears |
| Collections that are not a settlement mirror | 5, of which 3 are commissary mirrors | S5 dropped. A person types the one or two that remain |
| Prepaid items | 0 | nothing |

Run again for 1 to 31 January before the replay. January is one month, so expect about half of these numbers.

## 10. The rest of January: staff, cash and what v2 leaves out (BOSS, 23 Dec 2026)
Lipa, 1 Nov to 23 Dec, read-only counts. Ian, 23 Dec: "you may decide to improve v1 design if needed drop some features that are covered by other".
| v1 record | count | v2 | ruling |
|---|---|---|---|
| Sales days, remittances | 52 days | built (726) | Ian verifies the days, then the remittance lands. Since 1 June, 33 of 205 days ended with NEGATIVE cash remittance: such a day carries no remittance and must read "nothing to hand over" (grey), not refused |
| "Pay Cashier" on a negative day | 15 office or wallet to cashier transfers since 1 June | covered | **DROPPED as a record.** v1 itself only writes a transfer (`PayCashierDialog.tsx`). v2 already skips a negative day when it adds up what is owed and shows the drawer below its float (`repo/remittance.ts` `floatPosition`, `repo/findings.ts`). They land as plain transfers in S2 |
| v1 day coverage (`coveredCash`) | 1 since 1 June | covered by the cash request | **DROPPED** |
| Expenses, supplier invoices | 1,425 and 304 | built (732) | run and match |
| Cash requests | 13 | home exists, no replay kind | **S6**, before the expenses that name one (732) |
| Salary advances | 281 records, 24 people (33 balance records; about 20 people owe something at each month end) | replay kinds `advance`, `advance_repayment` (WO-26) | **S7**. Each person's balance on 31 January must equal v1's |
| Attendance, overtime | 737 and 158 | home exists | **S8** from the clock's Excel file, not v1's sessions (Ian, 18 Dec). Needed only to check January pay |
| Infractions | 7 (89 in all) | no home | A small staff record page, own task, after launch work. Not replayed: the paper stays in v1 |
| Payroll | 0 records in these months | n/a | Nothing to replay |

**Small screen fix (own slice, S9).** Remittance page: a day with negative cash shows "Drawer paid out ₱X more than it took in", never "still owed", and leaves the "Not yet remitted" list. When the drawer is below its float, one line says by how much, with a **Top up** button that opens the normal transfer form filled in: office to drawer, the amount, today. No new record, no new posting, no link between the transfer and a day.

**S6 (built, `docs/tasks/777-wo-27-replay-cash-requests.md`).** Kind `cash_request` (order 35): release and return land as the screen makes them, the return on `returnedDayKey`. The expenses, supplier payments and advances that name one request land against it; the advances of S7 that waited now land (Cr 1120, party the request). Pending, approved and rejected requests are grey ("no money moved in v1"). The day's two till figures are compared; envelope releases are left out of the release figure, as v1's sales day does. A request v1 calls closed that still holds cash in v2 is amber on the match. v1 day coverage stays dropped.

Build order: S7, S6, S2, S1, S9, S8.

## 11. S1 dropped: January's payouts are uploaded in v2 (BOSS, 26 Dec 2026)
Counted at Lipa, read only, 1 Oct to 26 Dec: 121 payouts (61 Foodpanda, 60 Grab; none voided; every one balances to the centavo; 59 dock the same one Grab loan) and 109 platform charges taken straight from the bank.

- **Payouts are typed 1 to 7 weeks after their day** (104 of 121 about two weeks later or more). A copy made early in February would miss most of January, whatever we build.
- v1 makes these records by reading the Grab and Foodpanda files. v2 reads the same files (Channel settlements, Upload files; T-511, live) and books the fees, the loan, late charges and differences, so the "platform charge and refund action" of section 9 is not needed either: v2 has it (`channel_charge`).
- A copied charge would name a payout id that exists nowhere in v1 (109 of 109), and 17 of them fall on a day with no payout.

**Ruling.** No replay kind for settlements, their charges, their mirror collections or their fee expenses. After Ian has verified the January days, the person who uploads the files in v1 today uploads the January files in v2, once, and from 1 February uploads every file in v2 only, January's late ones too. The replay's match shows January's platform receivable as open until then. That is right, not an error.

**Needed first:** the January days verified; the payout account set on both channels; the Grab loan entered with its opening balance; both channels linked to their platform and store code. All four have a screen.
**Proof owed at the rehearsal:** upload one real Foodpanda file and one real Grab file for January and compare each day with v1's payout.

Build order now: S2 (WO-30), then S8.
