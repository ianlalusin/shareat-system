# T-726 — Replay R1a: complete the sales_day kind, add the remittance kind

Builds on T-725 (replay harness, PR #501). Plan: docs/plans/customer-v2-january-plan.md, replay track R1. Field map (discovery 14 Dec, v1 `SalesDayPlain` ERP-rebuild/src/types/index.ts:1270-1510 vs v2 schema) is reproduced below and is the authority for which field goes where.

T-725's live scan found that only 3 of 756 v1 days can land, because the sales_day kind refuses a day for every field v2 has "no home" for. That was right for finding gaps. It is wrong as a final rule: most of those fields are facts that v2 keeps on ANOTHER record (the remittance, the expense, the till count), or rebuilds from other records. R1a sorts every field into one of four classes and acts on the class.

## The four classes (rule for every v1 sales-day field)
1. **OWN** — the v2 sales day stores it. The sales_day kind lands it. A mismatch is a refusal.
2. **CHECKED BY another kind** — another v2 record owns the fact (remittance, expense, AP payment, AR collection, cash request, advance, till count, correction). The sales_day kind does NOT refuse for it. It saves v1's value in the link's new `v1_checks` jsonb (`{field: value}`), and the match page compares it with v2's figure once that kind has landed for the day. Until then the cell is **amber "waiting for <kind>"**, not red.
3. **KEPT** — a non-money fact with no v2 column that we keep without inventing a column: it stays in the replay record (the full v1 document is already in the replay audit row), and text facts are also written into the day's new note (rule below). Not a refusal.
4. **GAP** — money that v2 has no place for. If the value is non-zero the day is refused with "no v2 home for <field> (₱x)"; zero or absent lands normally. These are the real gaps the business must decide on; the match page lists them together.

## Field table (authority)
| v1 field | class | v2 home / checked by |
|---|---|---|
| sales figures, tenders, channels incl. `salesChannelBreakdown.branch_sales` | OWN | sales_days, sales_day_tenders, sales_day_channels (branch-sales channel) |
| `actualOnlineBreakdown`, `actualRemittanceOnline`, `onlineDest*` | OWN | sales_day_tenders by money_account_id (compare sum per account) |
| `remittedAt`, `remittedByUid`, `actualRemittanceCash`, `remittanceRefNo`, `remittanceDiscrepancyCash`, `cashDest*`, `shortageCharges`, `shortageChargeVoid*` | CHECKED BY remittance | remittances, remittance_lines, remittance_allocations, remittance_variances |
| `expectedCash`, `actualCash` | CHECKED BY remittance | v1 compares actualCash to actualRemittanceCash; compare to the landed remittance |
| `less.cashierExpense`, `less.onlineDeductionsByAccount` | CHECKED BY expense (R1b) | expenses by money_account_id |
| `less.apPaymentsCashier` | CHECKED BY ap_payment (R1b) | ap_payments |
| `less.cashRequestReleasedCashier`, `plus.cashRequestReturnToCashier`, `coverageEvents`, `coveredCash` | CHECKED BY cash_request (R1b) | cash_requests postings |
| `plus.arPaymentsCashier` | CHECKED BY ar_collection (R1b) | ar_collections |
| `plus.vendorRefunds` | CHECKED BY supplier_return (R1b) | supplier returns / ap |
| `less.salaryAdvanceCashier` | CHECKED BY advance (R3) | salary advances |
| `hasAdjustments`, `adjustmentCount`, `lastAdjusted*`, `preAdjustmentSnapshot` | KEPT | the replay lands the CURRENT v1 figures; the history stays in the replay record |
| `reportNotes`, `notes` | KEPT + note | new `sales_days.note` (below) |
| `flaggedAt/ByUid/flagReason` | KEPT + note | appended to the note: "Flagged in v1: <reason> (<name>, <date>)" |
| `openingBudget`, `plus.openingBudget` | KEPT | v2 float is a drawer target, not a day fact |
| VAT fields (`vatableSales`, `vatExemptSales`) | KEPT | v2 VAT is a label (bible row 75); kept in the replay record |
| `coveredOnline` | KEPT | never populated in v1 |
| `plus.voidCashRetained`, `plus.otherCollections`, `otherPayments`/`otherPaymentSales`/`otherPaymentBreakdown`, `remittanceDiscrepancyOnline` | GAP | refuse only when non-zero |
| any field NOT in this table | GAP | refuse "unknown v1 field <name>" (so a new v1 field is never silently dropped) |

## The day note
Add `sales_days.note text null` (≤1000 chars, plain text; migration next free). Editable on the sales day's existing Edit (same capability as the day's other edits, audited, field rule max 1000). The replay writes `reportNotes`, then `notes`, then the flag line, joined by a blank line, clipped at 1000 with "…".

## The remittance kind (new)
v1's remittance facts live ON the sales day (v1 has no separate remittance document for a normal day). The remittance kind reads the same v1 salesDays docs and, for each day with `actualRemittanceCash` or `remittedAt`, lands a v2 remittance through the v2 remittance domain function (the one the Remittance screen uses): date = date of `remittedAt` (business date if absent), from the cashier account to `cashDestAccountId` mapped via v1_master_links (refuse if unmapped), amount = `actualRemittanceCash`, reference = `remittanceRefNo`, allocation to the replayed v2 sales day, variance = `remittanceDiscrepancyCash` (status from shortageCharges: charged to the mapped person when a non-voided charge exists, else open), created_by the replay actor with "remitted by <v1 name>" kept in the audit row. It needs the sales day landed first: if the day is not landed, refuse "sales day not replayed yet" (the run order lands sales_day before remittance).
- Wipe: through the remittance domain's reverse/void, only for replay-made rows (createdBy = replay actor, same rule as T-725).
- v2Totals for the match: count of remittances and sum of cash amount per store-day.

## Match page
- Per store-day, a cell per kind (sales_day, remittance). Green = equal count and amount, no refusals, no unresolved checks. Amber = landed, but a CHECKED BY field waits for a kind not yet run. Red = refused or a check mismatch (show v1 vs v2 value).
- A "Gaps" tab listing every GAP refusal across all days: field, store, date, amount. This is the list Ian decides from.

## Tests
Classification is total (every field in the table and the "unknown field" rule); OWN mismatch refuses; CHECKED BY never refuses and saves v1_checks; amber vs green vs red logic incl. a check mismatch; KEPT text lands in the note (order, clip at 1000); GAP refuses only when non-zero; remittance kind lands through the domain, refuses when the day is missing or the account is unmapped, variance status charged vs open, wipe reverses only replay rows; idempotent re-run. Usual guards (migration/RLS/classification, t398, audit ceilings, t440 incl. the note field rule, t343, domain-actions-have-callers, production-caller-ratchet, toc). Bible §13 next free row.
