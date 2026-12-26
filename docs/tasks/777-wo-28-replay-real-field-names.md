# T-777 WO-28 — the January replay must read the old system as it really is (DEF-1101, widened)

**Why.** The replay's field tables were written from documents, with many rows marked "TO CONFIRM by the S0 census". The census was never run.
BOSS ran the tables over Lipa's real records on 26 Dec 2026 (read-only, counts only, 1 Oct to 26 Dec). As built, January would be refused:

| Kind | Real documents | Pass the field check today |
|---|---|---|
| sales day | 86 | **0** |
| supplier invoice | 486 | **0**, and the run stops first: `receiptDate` is a timestamp |
| expense | 2,371 (143 voided) | **0** |
| supplier payment | 31 (2 voided) | **0**; the list read (`paymentsIndex`) has no allocations either |
| salary advance | 471 (8 voided) | all |
| cash request | 30 | all |

The values behind the fields are clean: every expense has its invoice's day and supplier, and every expense's payments add up. So this is names, dates and one list. **No posting rule changes.**

Branch `fix/t777-wo28-real-fields` from main **after #708**. No migration. No screen. Change only the files below and their tests.

## Rules
1. A field not in the table still refuses the record. Do not loosen that.
2. Nothing that can open a file or sign anybody in is ever stored: `proofUrl` carries a download token.
3. Fixtures hold made-up values. No real name, id or amount from the old system goes into the repo (it is public).
4. Tests first. Each slice's fixture is the REAL shape listed here, and must fail before the change for the reason named here.

## Slice 1 — sales day (`packages/etl/src/replay/v1-sales-day-fields.ts`)
Kept, note "v1's own subtraction; the actual figures are what lands": `computedRemittanceCash`, `computedRemittanceOnline`, `less.remittanceCash`, `less.remittanceOnline`.
On all 86 days computed = less, for cash and online. They differ from `actualRemittance*` on 21 days, which is the shortage or excess the `remittance` kind already reads from the actual figures. Check that nothing sums the `less.*` map as a whole; if something does, stop and report.

## Slice 2 — supplier invoice (`v1-receipt-fields.ts`, `replay/supplier-invoice.ts`, `replay/preflight.ts`, `pos/v1-erp-feed.ts`)
1. **Date.** `receiptDate` is a Firestore timestamp on all 1,484 invoices, at 14:00 to 22:00 Manila time. `plain()` turns it into epoch milliseconds.
   - New lister method `listByTime(path, field, fromDay, toDay)`: `>=` Manila midnight of `fromDay`, `<` Manila midnight of the day AFTER `toDay`, both as `Date`.
   - `listV1` uses `listByTime` when `sampleFieldType` says `timestamp`, `listByField` when `string`, and refuses as today for `number`, `other` (mixed) or an unreadable type.
   - The invoice day = the Manila business date of the milliseconds (`toBusinessDate` from `@shareat/core/datetime`), else `normaliseBusinessDate` of the text. One function, used by the list, `v1BusinessDate` and `land`. The same for `dueDate`.
   - Preflight: a timestamp is green now. Mixed stays red.
   - `drift.ts` wraps the lister method by method: wrap the new one too.
   - Test an invoice at 23:30 Manila on the last day (in), and at 00:30 the next day (out). A UTC date gets the 00:30 one wrong.
2. **Photo.** `proofPath` (`stores/<store>/receiptProofs/<file>.jpg`, on every invoice) is the photo: add it to the photo fields, first.
   `proofUrl` is the same photo with a download token. New disposition **`dropped`**: known, never stored anywhere, not in `kept`, not in `checks`. It must not count as "two photo fields".
3. Kept: `localActorId`, `localActorName`, `localActorPosition`, `submittedAt`, `submittedByUid`, `reviewedAt`, `reviewedByUid`, `supplierNameSnapshot`, `expenseCount`, `salaryAdvanceCount`, `proofHash`. Dropped: `aiCheck` (v1's machine reading of the photo).
   The refusal sentence that names the supplier reads `supplierNameSnapshot` when `supplierName` is absent.

## Slice 3 — expense (`v1-expense-fields.ts`, `replay/expense.ts`)
1. Kept: `apStatus`, `creditAmount`, `paidAmount`, `outstandingAmount`, `paidAt` ("v2 reads what is owed from its own ledger"); `createdVia`, `platform`, `projectionState`, `refundOf`, `budgetId`, `localActorPosition`, `sourceId`, `sourceType`, `sourcePeriod`; `vatType`, `vatRate`, `vatAmount`, `vatExclusiveAmount` ("VAT sits on the invoice in v2").
2. Payment fields: `account` (the account's name as text, kept as `accountName` is) and `referenceNo` (read where `reference` is read).
3. **Which cash request.** v1 always names the requests on the document as well as on the payment: 177 expenses since June have two or more payments and a request on the document, and in **every one** each request on the document is also on a payment. Today all 177 are refused as "ambiguous". Ambiguous now means: the document names a request that **no payment names**, and there are two or more payments. That refusal no longer starts with `WAIT_CASH_REQUEST` (running the cash requests would not help): "v1 names a cash request on this expense but not which payment used it".
   Real documents name the same request twice, in `cashRequestId` and in `cashRequestIds`; every payment row names one, in `cashRequestId` only. So the document's ids are made distinct before they are counted: otherwise a one-payment expense that names it only on the document reads as "several cash requests".
4. A payment from the float also carries `accountId: 'staff'`; one from the till carries `accountId: 'cashier'`, or nothing. Prove with tests: `staff` + a request lands on the float; `cashier` and nothing land on the till; `office` on the office cash. `accountId: 'staff'` with NO request is refused by name ("paid from a cash request float but names no request"). Today it would silently take the till.
5. **Empty particulars** (2 of 1,661): use "No particulars (old system)". Never refuse a real spend over a missing description.
6. Channel fees and refunds (`ar_collection`, 552) keep today's refusal: they belong to the channel settlement. Checked: all 552 carry a settlement id and a supplier id that is a customer. Add a test with the real shape: `createdVia: 'channel_settlement'` or `'channel_adjustment'`, `platform`, `refundOf`, no `receiptId`, a supplier id that is a customer link. The reason must be the expected (grey) one, not a gap.

## Slice 4 — supplier payment (`v1-payment-fields.ts`, `replay/supplier-payment.ts`)
1. **The list.** `paymentsIndex` is a summary without `allocations`. New `listV1`: read `stores/<s>/paymentsIndex` by `dayKey` with `listByField`, take the distinct `supplierId`s, then read `stores/<s>/suppliers/<sid>/payments` by `dayKey` for each. Proven on real data: 31 in the index, 11 suppliers, 31 full documents.
   The two counts must be equal; if not, refuse the run and say both numbers. An index row with no `supplierId` refuses the same way. Both reads get the text-date proof (`dateTypeProblem`).
   `listGroup` then has no caller: delete it from the lister, `drift.ts` and the test listers.
2. **Fields.** Own: `paymentSource` (`cashier` | `office` | `online`), `paymentMethodCode` (`cash` | `e_wallet`). Kept: `accountLabel`, `allocatedAmount`, `appliedAt`, `appliedBy`, `paymentDate`, `isVoided`; allocation field `id`. `isVoided: true` counts as voided too.
3. **Where the money left.** Money rule, so follow it exactly:
   - Real payments have no `method` field, and `v1FundingAccount` refuses an empty method. The method passed is `'cash'` for `cashier` and `office`, `'online'` for `online`. `paymentMethodCode` only confirms it: `cash` with `online`, or `e_wallet` with `cashier` or `office`, is refused by name.
   - `office` = the office cash (`v1Account: 'office'`, method cash). 15 real payments. By `accountId` alone they would land on the **till**.
   - `cashier` = the till. `online` = the linked `accountId`; no account id is a refusal by name.
   - A source that is none of these is refused by name. No `paymentSource` at all: today's rule.
   - A payment naming a cash request stays as built in #708.
4. `allocatedAmount` must equal the sum of the allocation rows, else refuse naming both.
5. A payment with no allocations stays refused (3 real ones since October). v2 takes no floating payment; it is typed by hand.

## Slice 5 — a check anybody can run before January
`scripts/replay-field-check.ts --org= --store=<v2 store id> --from= --to=`: read-only on both sides. Uses each kind's own `listV1` with the live reader, then the kind's own classifier. Prints per kind: documents listed, voided, passing, and each unknown field, gap or problem **by name with a count**. No amount, person, supplier or id. Exit 1 when any kind has an unknown field or its list refuses.
   - One small map from kind to classifier, in the script. A unit test proves every kind in `REPLAY_KINDS` that reads v1 documents is in it, so a new kind cannot be forgotten.
   - It writes nothing: no link, no run row. Test that with a stub reader.
   - README line in `scripts/README.md`. Runbook line in `docs/ops/cutover-runbook.md`, before the January replay: run it for the whole month, it must say 0 unknown fields.

## Also in this branch (left over from WO-27)
- **Online releases from the till's wallet.** `less.onlineDeductionsByAccount` on a sales day is compared with the replayed expenses only. If v1 adds a cash request released online to that figure, a day with one reads red though both sides are right. Read `src/lib` in the v1 copy (`C:\shareat\v1-erp-src`) to see what v1 adds, then make the comparison the sum of the same things. If v1 does not add it, change nothing and say so in the report.
  Real figures since October: 2 online releases; 2 days have an online deduction, and on one of them it does not equal that day's online expenses; on 13 days there are online expenses and v1 shows no deduction at all. Find out which wallets v1 counts (the cashier's only?) and prove both cases with a test.
- From the audit of #708, both replay only:
  - `requesters.ts` counts a `person` link of ANY store as linked; `cash-request.ts` accepts only this store's link or a `''` one (`accountLinkFor`). Use the same rule in both, with a test where a login equals another store's staff id.
  - A request a person settled by hand (as the amber note tells them to) can no longer be wiped, nor can what was spent from it. That is right: a person built on it. Say so in the note: "settle it on the Cash requests page once the month is final".
  - Add the missing test: a v1 request with `shortageCharge*` fields lands, charges nobody, and keeps the fields.
- Move "T-777 S6: a v1 login uid linked to a person by hand" in `packages/db/src/audit/catalogue.ts` down one line, onto the entry it describes.

## Not in this work
A repayment that names a float (keeps its amber sentence). A person with two open floats after an old spend is voided: accepted, both floats show with their amounts. December. Stores other than Lipa.

## Done means
- tsc clean; every `t732*`, `t726*`, `t777*`, `replay*` unit and integration file green.
- DEF-1101's row rewritten as fixed, with the table above in one sentence.
- BOSS then runs slice 5's script on Lipa's real records: 0 unknown fields in all six kinds. **The PR does not merge before that.**
- That run proves names, dates and lists. It does not prove that a record lands: categories, open months, account balances and photo reading are only proven by the January rehearsal on a production copy. The runbook says so.
