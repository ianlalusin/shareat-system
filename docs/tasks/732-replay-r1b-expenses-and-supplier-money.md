# T-732 — Replay R1b: supplier invoices (with proof photos), expenses as documents, supplier payments

Builds on T-725 (harness) and T-726 (R1a: `sales_day` + `remittance`, the four-class rule, `v1_checks`, the Gaps tab). Plan: docs/plans/customer-v2-january-plan.md, "Replay build track" R1. Ian, 14 Dec 2026: every v1 record is replayed into the LIVE v2, wiped and redone as often as needed through January, and February resumes on v2.

R1a left three promises open: the sales day saves v1's `less.cashierExpense`, `less.onlineDeductionsByAccount` and `less.apPaymentsCashier` as `v1_checks` and shows them **amber "waiting for expense / ap_payment"** (packages/etl/src/replay/v1-sales-day-fields.ts:172-174). R1b keeps those promises and adds three kinds: `supplier_invoice`, `expense`, `supplier_payment`.

## ⚠️ Read this first — what this spec could and could not verify
The v1 repo (`ERP-rebuild`) is **not on the machine this spec was written on**, so no v1 source file was opened for it. Every v1 field below is cited to the place that already evidences it: a discovery doc, an earlier task spec that read v1 on Ian's instruction, or v1 code already copied into this repo (`packages/etl/src/convert.ts`, `scripts/lib/v1-expense-export.ts`). A field with no such evidence is marked **TO CONFIRM** and is **not** invented. **Slice 0 (below) closes every TO CONFIRM by reading v1's types and counting live data before any code is written** (rules §1.2d: study → goal → count → design).

Also: v1 is read-only. Nothing here writes to, branches or runs git in it.

## What the v1 data is (counts, `docs/plans/replay-v1-counts-2026-12-14.json`, all dates, 14 Dec)
| v1 collection | Lipa | Malvar | Davao | Banay | PG | Notes |
|---|---:|---:|---:|---:|---:|---|
| `stores/{s}/expenses` (by `dayKey`) | 6,283 | 4,605 | 1,495 | 1,989 | 0 | 14,372 over the whole year; the plan's 12,383 is the January-window figure |
| `stores/{s}/receipts` (by `receiptDate`) | 1,418 | 503 | 1,001 | 537 | 0 | 3,459 whole year; plan's 2,922 is windowed |
| supplier payments (`paymentsIndex`, by `dayKey`; the file's `supplierPayments` key has the identical numbers) | 67 | 11 | 11 | 2 | 0 | 91 whole year; plan's 89 |
| `apLedger` | 0 | 0 | 0 | 0 | 0 | the legacy ledger is empty — nothing to replay from it |
| `recurringExpenseRecords` | 134 | 71 | 3 | 8 | 0 | the recurring job's own records; the expenses they made are in `expenses` |
| `supplierReturns` | 3 | 0 | 0 | 0 | 0 | R3 (stock), not this spec |

Expenses : receipts is about 4 : 1, supplier payments are rare (91). So the mass of the work, and of the refusals, is `supplier_invoice` + `expense`.

## The four classes (inherited from T-726, applied to the three kinds)
1. **OWN** — the v2 document stores it. The kind lands it. A mismatch is a refusal.
2. **CHECKED BY another kind** — another v2 record owns the fact. The kind does NOT refuse; the value goes in the link's `v1_checks` and the match page compares it once that kind has run (amber "waiting for <kind>" until then).
3. **KEPT** — a non-money fact with no v2 column. It stays in the replay record (the whole v1 document is already in the replay audit row). Not a refusal.
4. **GAP** — money v2 has no place for. Non-zero → refused "no v2 home for <field> (₱x)"; listed on the Gaps tab. Any v1 field **not** in a table below → refused "unknown v1 field <name>", so a new v1 field is never silently dropped (same rule as T-726).

## The three kinds, order and dependencies
| kind | order | v1 source | v2 domain function that lands it | needs first |
|---|---:|---|---|---|
| `supplier_invoice` | 30 | `stores/{s}/receipts/{id}` | `recordInvoice` (+ `uploadFile` for the photo; see Photos) — packages/domain/src/ap/index.ts:484 | the v1→v2 supplier link (`v1_master_links` entity `supplier`, T-391) |
| `expense` | 40 | `stores/{s}/expenses/{id}` | `createExpense` (draft) then `approveExpense` when the invoice is verified; in one step `recordExpenseForInvoice` — ap/index.ts:1005, expenses/create.ts, expenses/approve.ts:523 | its `supplier_invoice` landed; money-account / person links; `cash_request` kind (R2) for float-funded cash |
| `supplier_payment` | 50 | `stores/{s}/suppliers/{sid}/payments/{pid}` (listed through the collection-group `paymentsIndex`) | `recordPayment` — ap/index.ts:1096 | every allocated `expense` landed AND posted |

- Run order = `order` ascending; **wipe order = descending** (payment, expense, invoice, then the existing remittance, sales day) so a record is removed before what it depends on (harness rule: run.ts:268).
- **Default kinds stay `['sales_day']`** (packages/domain/src/replay/constants+kinds.ts). All three new kinds run only by an explicit `--kinds=` choice and the ERP button does not offer them until Ian approves, exactly like `remittance` (audit 16 Dec: remittance replay is OFF by default). Reason: they post to the ledger and draw on money accounts.
- The replay actor is the T-725 principal ("v1 replay (system)", role `manager`, packages/domain/src/replay/actor.ts). It already holds `record_supplier_invoice`, `verify_supplier_invoice`, `void_supplier_invoice`, `create_expense`, `approve_expense`, `void_expense`, `record_ap_payment`, `transfer_funds` (packages/auth/src/capabilities.ts:990-1101). It does **not** hold `verify_own_supplier_invoice` (admin only, capabilities.ts:1256) — that matters, see "Verification".

## Harness additions (the three kinds cannot work without these)
1. **A lister that filters by a field, not by document id.** T-725's `V1ErpDocLister.list(collectionPath, fromId, toId)` (packages/domain/src/pos/v1-erp-feed.ts:157) ranges over the document **id**. Sales days are keyed by date, so it worked; expenses, receipts and payments have auto-ids. Add `listByField(collectionPath, field, from, to)` (`.where(field, '>=', from).where(field, '<=', to).get()`, still `.get()` only) and `listGroup(collectionGroup, field, from, to)` for `paymentsIndex`. The v1 fields: `dayKey` for expenses (scripts/lib/v1-expense-export.ts, via `normaliseBusinessDate(e.dayKey)`), `receiptDate` for receipts (counts file, `receipts receiptDate`), `dayKey` for `paymentsIndex`.
2. **Date normalisation.** A v1 date field can be a string or hold odd values; reuse `normaliseBusinessDate` (packages/etl/src/dual-run/week.ts). A document whose date does not normalise is refused "date is not a real date", never guessed.
3. **`v1_checks` readers on the match page** (below) and `v2Totals` repo functions, one per kind, shaped like `v1ReplayRepo.remittanceTotalsOfLinks`.
4. **Two small, audited replay allowances** in the domain, each usable only by the replay actor (identified by the stored id, not the name — T-725 rule 3), each writing an audit row: (a) `requireItemised:false` on the expense (v1 receipts have no item lines; v2 refuses an invoice with none unless the caller says so — expenses/create.ts:110 and :194; the same flag the recurring job already uses); (b) the verification allowance, **only if Ian approves it (Open question 1)**.

## Kind 1 — `supplier_invoice` (v1 receipt → v2 supplier invoice)
Glossary warning: v1 `ReceiptPlain` is a **supplier invoice**, not a sales receipt (docs/GLOSSARY.md:171). v2 never says "receipt" for it.

### Field table (authority) — v1 `ReceiptPlain`
| v1 field | evidence | class | v2 home / checked by |
|---|---|---|---|
| `supplierId` | docs/tasks/130-accounts-payable.md:48 | OWN | `supplier_invoices.supplier_id` via `v1_master_links` entity `supplier` (store-level link wins, org-level `''` is the fallback — `accountLinkFor` rule, replay/sales-day.ts:46). Unlinked → refuse |
| `receiptNo` (optional in v1) | 130:48,260 | OWN | `invoice_no` (nullable). `recordInvoice` only WARNS on a duplicate (ap/index.ts:623); the warning is saved on the link, not a refusal |
| `receiptDate` | 130:49 | OWN | `invoice_date`; and it forces every linked expense's business date (receipt-date authority) |
| `totalAmount` | 130:49; 01-data-model.md:351 | OWN | `total_amount` (> 0; from a v1 float via `moneyFromLegacyFloat`) |
| due date | **TO CONFIRM** (v1 field name) | OWN if present | `due_date`; absent → the supplier's terms, as `recordInvoice` already does (ap/index.ts:603) |
| `vatType`, `vatAmount`, `vatExclusiveAmount`, `vatRate` | 130 (VAT "real and active on v1's receipt") | OWN (type, amount); `vatRate` KEPT | `vat_type`, `vat_amount`. v2 stores **no rate** and refuses one that is sent (ap/index.ts:573: "A VAT rate isn't recorded on a bill"), so the replay never passes `vatRate`; v1's rate is KEPT in the replay record. VAT is a label (bible row 75) |
| `deliveryFee`/`otherFees` | **TO CONFIRM** (v1 has none known) | OWN if present | `delivery_fee`, `other_fees` |
| `status` = `pending` | 01-data-model.md:201 | OWN | v2 `pending` |
| `status` = `verified` | same | OWN (see Verification) | v2 `verified` only through the Verification rule below; otherwise `pending` and the verified fact is CHECKED (below) |
| `status` = `voided` (+ `rejectionReason`, written only by the void path — bible row 170) | same | KEPT | **refused "voided in v1"** — v1 voided it, v2 keeps no live document for it (same rule as T-726's voided sales day). Counted as an *expected* refusal (grey on the match page), not a gap |
| `recordingStatus`, `recordedAmount`, `unrecordedAmount` | 01-data-model.md:201, 130:66-70 | CHECKED BY expense | v1 caches these; v2 stores none (130, "not stored"). The match compares v1's `recordedAmount` with the sum of the replayed non-voided expenses on the invoice (`v1_checks.recordedAmount`) |
| the proof photo (v1 stores it on the receipt; the field name is **TO CONFIRM** — v2 task 130:268 calls it `receipt_photo_url`, "relocated" from v1's `expenses.receiptPhotoUrl`) | 130:74, :172, :268 | OWN | see Photos → `supplier_invoices.receipt_file_id` |
| who created / verified, when (names and ids) | **TO CONFIRM** | KEPT | the replay audit row as text ("verified in v1 by <name> on <date>"); `created_by` is the replay actor (T-725 rule 3) |
| `isOfficialReceipt` | **TO CONFIRM** (v1 may not have it) | OWN if present, else the supplier default | `is_official_receipt` |
| any v1 field not listed | — | GAP | refuse "unknown v1 field <name>" |

### Photos (the "proof")
v2 takes evidence ONLY as a brokered file id: `recordInvoice({ receiptFileId })`, "the ONLY accepted form of evidence" (ap/index.ts:463). The replay therefore **copies** the v1 photo through the broker, never links the v1 URL:
1. Read the bytes from v1's storage **read-only**. The existing v1 key is a *Datastore Viewer* key (v1-erp-feed.ts header); reading Storage needs a further read-only role — **Open question 2**. Until then every invoice lands with no photo and says so.
2. `uploadFile(tx, actor, { purpose: 'receipt_photo', storeId, contentType, bytes })` — governed by `record_supplier_invoice` (files/index.ts, `PURPOSE_CAPABILITY`), allowed types jpeg/png/webp/pdf, 8 MB, magic-byte sniffed, EXIF stripped.
3. ⛔ **The app-wide image ceiling is 1 MB** (files/limits.ts:71, enforced at files/index.ts:149). Phone photos are usually larger. The replay re-encodes an oversize **image** (never a PDF) down to under 1 MB with the broker's own image helper before upload; if it cannot, the invoice is refused "photo too large to store (x MB)". The original is never kept anywhere else.
4. v1 had no photo / the URL is dead (404, no permission) / the type is not allowed → the invoice still lands **without** a file and the link records `photo: missing|dead|type` (class KEPT-with-flag). v2's `verifyInvoice` will refuse such an invoice later ("receipt photo required", ap/index.ts:821) — that is the correct, visible consequence, not a replay bug. The match page counts "landed without photo" in its own column.
5. v1 photo path + sha256 of the bytes are saved in `v1_checks.photo` so a re-run does not upload the same bytes twice; the uploaded `files` row is linked to the invoice by the domain. A wipe leaves the file row to `sweepOrphanedFiles` (files/index.ts:432), which already deletes unclaimed uploads.

### Verification — the one real design problem
v2 refuses self-verification: `verifyInvoice` throws when the actor created the invoice, unless the actor holds `verify_own_supplier_invoice` (ap/index.ts:797); it also requires four human attestations (supplier, invoice, items, price) and a photo. The replay actor creates everything, so it can verify nothing — exactly the situation T-726 met with sales days ("the replay does not verify days: that posts revenue and needs a second person"). And v2 expenses cannot POST until their invoice is verified (`approveExpense`), and a supplier payment can only allocate to POSTED expenses (ap/index.ts:1164). So without a decision the chain stops at the invoice for **all 3,459 receipts**: no posted expense, no payment, nothing for the till checks to compare.

**Default behaviour of this spec (no allowance):** a v1-verified receipt lands as a v2 `pending` invoice; its expenses land as **drafts** (a legal, designed state — bible row 170: "an unverified supplier invoice may carry a draft expense"); a payment against them is refused "waiting for the invoice to be verified in v2". Every v1 fact about the verification (who, when) goes to the audit row. A person then verifies in v2, and `verifyInvoice` posts the drafts oldest-first in the same transaction (ap/index.ts:837).

**Recommended (Open question 1):** a narrow, audited replay verification — only the replay actor, only for a receipt v1 shows as `verified`, only when the photo copied: it flips the invoice to `verified` with `verified_by` = the replay actor, **claims no attestation** (audit row `ap_invoice.verified_by_replay`: "verified in v1 by <name> on <date>"), and posts the drafts through `approveExpense` as `verifyInvoice` does. This is a controlled relaxation of a segregation-of-duties rule, so it is Ian's call and lives behind a setting that is OFF until he says yes.

### Refusals (kind `supplier_invoice`)
| Refusal sentence | Why |
|---|---|
| "voided in v1" | expected class; nothing to carry |
| "supplier <name> is not linked to a v2 supplier" | master link missing; fix the link, re-run |
| the domain's sentence for an inactive supplier | `recordInvoice` refuses an inactive supplier (ap/index.ts:501); v1 allowed it, so this is a v1-vs-v2 finding, not silently bypassed |
| "date is not a real date" / "total must be greater than zero" | domain parsers |
| "VAT: <the domain sentence>" | e.g. VAT fields on a non-VAT supplier (vatCheck) — v1 also refused this server-side (130, `receipt.actions.ts:283-325`) so a hit means bad v1 data |
| "photo too large to store" | see Photos |
| "unknown v1 field <name>" | the GAP rule |

### Idempotency, wipe, match
- Key: kind `supplier_invoice` + v1 path `stores/{s}/receipts/{id}` + content hash (T-725 rule 4). A landed invoice whose v1 doc changed since → `changed in v1` (red), never re-landed.
- Wipe: `voidInvoice` (ap/index.ts:918) — it cascades its live expenses through `deleteExpenseDraft` (draft) or `voidExpense` (posted), reusing the primitives (the cascade comment documents why). Only if `created_by` = the replay actor; any other invoice → "left alone".
- `v1Amount` = `totalAmount`. `v2Totals` = count and sum of `supplier_invoices.total_amount` per store and invoice date for replay links, excluding `voided`; `extra`: `{ verified, pending, noPhoto }` counts.
- Green = equal count and amount to the centavo, zero refused (voided-in-v1 not counted as refused), and — only for the `recordedAmount` check — v1 recorded = v2 expenses' sum.

## Kind 2 — `expense` (v1 expense document → v2 expense)
Decision 170's timing and T-130's rule both apply: **a v2 expense must name a supplier invoice** (`supplierInvoiceId NOT NULL`, packages/db/schema/expenses.ts:157). v1 did not require it (`expenseData.receiptId` is OPTIONAL in v1; docs/tasks/130-accounts-payable.md:63-65). This is the biggest gap in R1b; see "No receipt".

### Field table (authority) — v1 `ExpenseV2Plain`
Evidence: `ExpensePaymentSplit` / `ExpenseDoc` (packages/etl/src/convert.ts:60-95, a copy of what v1 holds), scripts/lib/v1-expense-export.ts (the live reader), docs/discovery/01-data-model.md §2.6 and §3.

| v1 field | evidence | class | v2 home / checked by |
|---|---|---|---|
| `dayKey` | convert.ts:76; v1-expense-export.ts | OWN | `business_date` — but v2 **always** takes it from the invoice's `invoice_date` (receipt-date authority, expenses/create.ts, ported from v1 `expense.actions.ts:179-197`). If `dayKey` ≠ the receipt's date the expense is refused "v1 dated this <dayKey> but its invoice is dated <date>" (01-data-model.md:§2.6 records a real two-month case). Census (slice 0) counts them; expected tiny |
| `totalAmount` | convert.ts:78 | OWN | `total_amount` = sum of payments, computed by v2, never accepted (create.ts header). `sum(payments) ≠ totalAmount` in v1 → refused "payments (₱x) do not add up to the total (₱y)" (the same inconsistency convert.ts:458-463 already quarantines) |
| `payments[]` — `method`, `amount` | convert.ts:62-68 | OWN | `expense_payments.method`, `.amount`. Methods: `cash`, `online`, `credit`, `reimbursable` land; `other`, `ar_collection` see Refusals |
| `payments[].accountId` (online) | convert.ts:62-68; 01-data-model.md:§2.6 | OWN | `moneyAccountId` via `v1_master_links` entity `money_account`. Online with no `accountId` → refused (v2 needs the wallet, ADR-010) |
| `payments[].accountId` = `'office'` (cash) | convert.ts:376-380 (`accountId === 'office'` → 1130) | OWN | the store's office cash money account (`instrument='cash'`, custodian office). Zero or more than one such account → refused naming how many |
| cash with no `accountId` and no `cashRequestId` — **the cashier till** | convert.ts:376-380 | OWN | the store's single cashier cash account (same lookup and same "has N accounts, cannot tell which" refusal as remittance.ts:97-98) |
| `payments[].cashRequestId` (also v1 `cashRequestIds[]`, plus legacy singular `cashRequestId`) | convert.ts:62-68; 01-data-model.md:§3 | OWN | `expense_payments.cash_request_id` + the store's staff cash account (1120), via the **replayed** cash request (kind `cash_request`, R2). Not replayed yet → refused "cash request not replayed yet" (not a gap, an ordering wait). An expense drawing on several requests: v2 takes one request per payment; v1's `payments[]` split already carries one `cashRequestId` per split, so each split lands on its own — a split with two ids → refused |
| `payments[].staffId`, `staffName` (reimbursable) | convert.ts:62-68 | OWN | `expense_payments.staff_id` via entity `person`; unlinked → refused |
| `payments[].otherType` | convert.ts:71 | KEPT | only meaningful for retired `other`; see Refusals |
| `supplierId`, `supplierName` | convert.ts:80; 01-data-model.md:§3 | OWN | `supplier_id`, the supplier link — **must equal the invoice's supplier**. v1 *overloads* `supplierId` for channel-settlement expenses (it holds an `arCustomers` id, 01-data-model.md:§3): a supplier id with no supplier link but with an AR-customer link → refused "channel-settlement expense: belongs to the channel_settlement kind" (CHECKED BY channel_settlement, R1c) |
| `receiptId` | 01-data-model.md:§3; 130:171 | OWN | `supplier_invoice_id` through the **replayed invoice link** (`v1_replay_links` kind `supplier_invoice`, v1 path `stores/{s}/receipts/{receiptId}`). Absent → "No receipt" below; present but not landed → refused "its invoice is not replayed yet" |
| `expenseEntryGroup` (`COGS/OPEX/CAPEX/PERSONAL/OTHERS`), `category`, `subCategory`, `expenseEntryId` | convert.ts:85-90; v1-expense-export.ts; 08-expense-categories.md:250 | OWN (group+category), KEPT (subCategory, entry id) | `category_id`: v2 resolves by exact `(group, category)` to `expense_categories` (the seed's crosswalk, packages/db/seed/expense-categories.ts; not v1's 132 free-text entries). No match → refused "category <group>/<category> is not in v2". The v1 group is a snapshot frozen at posting (08:250) and is what the match compares. Group `OTHERS` has no v2 group → refused |
| `particulars` | convert.ts:94 | OWN | `particulars` (required non-blank by `createExpense`; blank in v1 → refused with the domain sentence) |
| `assetId` (CAPEX) | convert.ts:95, 482-495 | CHECKED BY the fixed-asset register | v2 capitalises a CAPEX expense **itself** at approval (`capitalizeApprovedExpense`, approve.ts import) and decides by the v2 threshold; v1's `assetId` is saved in `v1_checks` for the later `asset` kind (R-other) to match, so the replay never creates the asset twice |
| `ownerId` / who a PERSONAL expense is a drawing against | **TO CONFIRM** (v1 `staffName` only, convert.ts:86) | OWN | v2 needs an owner for PERSONAL (blocks at approve, not at draft). There is no owner master link today (`V1_LINK_ENTITIES` has none, packages/db/schema/v1-master-links.ts:17). → lands as a DRAFT; approval refused until an owner is named — see Open question 5 |
| `status` posted | 01-data-model.md:§2.6 | OWN | v2 `posted` (if its invoice is verified) else `draft` |
| `status` `voided`, `deleted`, `isDeleted` | v1-expense-export.ts (`voided: e.status === 'voided' \|\| e.deleted === true \|\| e.isDeleted === true`) | KEPT | **refused "voided in v1"** (expected class, grey) |
| `createdByUid`, `updatedByUid`, `localActorId`, `localActorName`, `staffName` | convert.ts:82-86 | KEPT | audit row text ("recorded in v1 by <name>"); `created_by` is the replay actor |
| `deliveryId` | 01-data-model.md:§3 | CHECKED BY delivery (R3) | saved in `v1_checks.deliveryId`; v2 links a delivery to an expense itself when R3 lands |
| per-expense photo (pre-T-130 `receiptPhotoUrl`, 130:172) | 130:172 | KEPT | v2 retired it; if the receipt has no photo the expense's photo is used for the invoice (Photos). Field name **TO CONFIRM** |
| `recurring`/system flags on recurring or depreciation expenses | **TO CONFIRM** | KEPT | see Refusals |
| any v1 field not listed | — | GAP | refuse "unknown v1 field <name>" |

### The "cash source" for the till check
The expense's cash source is the money account chosen above; what is CHECKED against the sales day is *cash paid from the cashier till*, *online per account*. So the v2 figures the match uses are:
- `less.cashierExpense` ← Σ `expense_payments.amount` where `method='cash'`, the payment's money account is the store's cashier cash account, the expense is `posted`, store + `business_date` = the day (R1a field table, row `less.cashierExpense`).
- `less.onlineDeductionsByAccount` ← the same sum per `money_account_id` for `method='online'`, compared per account against `v1_checks`.
A **draft** expense is not in these sums (it has posted nothing); the cell shows amber "n draft expenses wait for their invoice to be verified", not red.

### No receipt (the big question)
v1 allowed an expense with no `receiptId`; v2 cannot hold one. How many there are is not known from the counts file — **slice 0 counts them** by store, method and group. Behaviour in this spec: **refused "no supplier invoice: v1 recorded this spend without one"** and listed on the Gaps tab (field `receiptId`, store, date, amount). This is deliberately NOT papered over with a synthetic "no paper" invoice — bible row 170 keeps evidence UNCONDITIONAL ("paperless spend gets a signed voucher, photographed, which is a document"). **Open question 3** asks Ian for the rule once the census gives the count.

### Refusals (kind `expense`)
| Refusal sentence | Why |
|---|---|
| "voided in v1" | expected, grey |
| **retired payment method `other`** — "'Other' is no longer a payment method…" | bible row 277 (T-367 A1 FINAL, DEF-054, migration 0182): v2 retired it; the domain's own sentence is the reason (`assertLivePaymentMethod`, expenses/routing.ts:58-69). v1's 322 `other` rows were all system-written — **depreciation 297, amortization 23, disposal 2** (row 277) — and v2 makes those itself (depreciation/prepaid jobs), so they are marked "re-made by a v2 job" (grey, expected), not a gap. A v1 `other` row that is NOT one of those three system kinds is a **real** refusal and goes to the Gaps tab; Ian decides it by hand (row 277: "no tool") |
| **retired payment method `ar_collection`** — "That payment method is no longer used. A platform fee is recorded on the channel settlement." | row 277: an `ar_collection` leg is only ever a copy of a channel settlement's fee line. CHECKED BY `channel_settlement` (R1c): the fee reappears there. Marked grey "belongs to the channel settlement" when `channelSettlement`-linked, red otherwise |
| "no supplier invoice" | see above |
| "its invoice is not replayed yet" / "cash request not replayed yet" | ordering waits (amber) |
| "supplier differs from its invoice's supplier" | v2 expense supplier = invoice supplier |
| "category not in v2" / group `OTHERS` | no category row |
| "v1 dated this … but its invoice is dated …" | receipt-date authority |
| "payments do not add up" | convert.ts:458-463 shape |
| the domain's own sentences at create/approve: amount exceeds what is left on the invoice (`amountWithinRemainingCheck`), supplier inactive, **credit with a supplier who has no terms** (DEF-492, bible T-361), money-account balance would go negative for an office/online account (drawer check, approve.ts), **closed or missing fiscal period for the invoice date** (`periodRefusal`) | never bypassed. The replay actor has no period override. A closed month is a precondition the run page checks first and names |
| reimbursable with no linked person | convert.ts:409-410 shape |

Draft-vs-refuse rule: `createExpense` always lands a **draft** (legal). If the invoice is `verified`, `approveExpense` runs in the same transaction; **a refusal from approve rolls the whole record back and is the record's refusal** (the domain's sentence). If the invoice is only `pending`, the expense stays a draft and that is `landed` (not a refusal): "waiting for verification".

### Posting
The replay does not choose a posting; it calls `approveExpense`, which routes through `routeExpense` + `postEntry`, idempotency key `expense:{id}:post`. The posting patterns the result must equal (docs/POSTING-PATTERNS.md, 41 verified examples — look up, do not decide):
- one cash payment → **`expense.cash.simple`** (Dr category account, Cr 1110/1130)
- several methods in one expense → **`expense.split.cash-online`** (one entry, several credit lines; 1140 carries the wallet as `money_account` party)
- credit → **`expense.credit.ap`** (Dr category, Cr 2110 with the supplier as party)
- reimbursable → **`expense.reimbursable`** (Cr 2130, employee party). Its later settlement is `reimbursement.payout` / `.payout-cross-store`, a separate v1 record (`reimbursementPayouts`: 0 rows in every store, counts file) — nothing to replay
- cash from a float → the 1120 leg carries the cash request as party (see `ap_payment.from_float` for the shape; the rule is stated under "the 1120-party rule" in POSTING-PATTERNS.md)
- a CAPEX over the threshold also capitalises (fixed-asset entry); under it, posts to 6510 (DEF-891) — the v1-vs-v2 threshold difference is a finding, not a failure (rules §1.3).
v1 itself posts only the funding legs and never the classification leg ("bible §16.0's diagnosis", POSTING-PATTERNS.md:166-168), so v1's journal can NOT be the comparison for the classification side; the comparison is the document (count, amount, group, payment mix).

### Idempotency, wipe, match
- Key: kind `expense` + `stores/{s}/expenses/{id}` + content hash.
- Wipe: `posted` → `voidExpense` (reversal; both entries stand — expenses/void.ts:40); `draft` → `deleteExpenseDraft` (expenses/delete.ts:33). Only if `created_by` = the replay actor and the row is not already voided. A wipe of an expense a **payment** allocates to is blocked until the payment is wiped (wipe order does this; if a person-made payment allocates to a replay expense, the wipe says so and leaves it).
- `v1Amount` = `totalAmount`; `v2Totals` = count and Σ `total_amount` of replay-linked expenses (draft + posted, not voided) per store and `business_date`; `extra`: `{ posted, draft, cashierCash, online, credit, reimbursable }` pesos. A **draft** counts toward green (it landed) but shows the amber chip "n drafts".
- Group comparison: per store-day, Σ by v1 `expenseEntryGroup` vs Σ by v2 category group. A mismatch is red.

## Kind 3 — `supplier_payment` (v1 supplier payment → v2 AP payment)
v1 writes a payment under `stores/{s}/suppliers/{sid}/payments/{pid}` and mirrors it into the collection group `paymentsIndex` (01-data-model.md:90; 03-business-logic.md:40 "suppliers (+ payments subcollection)"). Posting = up to three legs: funding account out, `ap__{supplier}` out for the allocated part, `supplier_advance__{supplier}` in for an overpayment (130:111-114, "already POSTING-PATTERNS").

### Field table (authority) — v1 payment document
Evidence: docs/tasks/130-accounts-payable.md:116-120 (`payment.actions.ts`), 03-business-logic.md:40,267, 13-capabilities-financial.md:73-74. Names marked TO CONFIRM are the names slice 0 must read from v1's payment type (the repo is not here).

| v1 field | evidence | class | v2 home / checked by |
|---|---|---|---|
| payment id (`pid`) | 03-business-logic.md:267 | OWN | the **v2 payment id** = a deterministic UUID derived from the v1 path (uuid v5 over a fixed replay namespace). `recordPayment` takes `requestId` as the row's own id and journals `ap_payment:${requestId}:post` (ap/index.ts:1105-1113, DEF-778), so a re-run is a safe replay, not a double post |
| the supplier (`sid` in the path) | the path | OWN | `supplier_id` via the supplier link; unlinked → refused |
| date | **TO CONFIRM** (`paymentsIndex.dayKey` is the indexed field, counts file) | OWN | `business_date` |
| `amount` | 130:116 | OWN | `amount` = the TOTAL handed over (allocated + unallocated) |
| `allocations[]` = `{ apId (an expense id), amountApplied }` | 130:116-118 | OWN | `allocations[{ expenseId, amountApplied }]` through the **replayed expense links** (v1 `apId` → v1 path `stores/{s}/expenses/{apId}` → v2 id). Any allocated expense not landed, or landed but **still a draft** → the whole payment is refused "<n> expense(s) not yet posted: verify their invoices first" (v2 allows only POSTED, open items — ap/index.ts:1164, "no partial apply") |
| unallocated / overpayment part | 07-chart-of-accounts-inventory.md:65; 130:113 | OWN (derived) | v2 books `amount − allocated` to 1240 Advances to suppliers (`ap_payment.overpayment`). v1's own unallocated figure must equal it, else refused naming both |
| funding account (`accountId`) | 130:111 | OWN | `moneyAccountId` via entity `money_account` (cashier till = the single cashier cash account, same lookup as above) |
| `cashRequestId` (cash-request funded) | 13-capabilities-financial.md:73 | OWN | `cashRequestId` (kind `cash_request`, R2; not replayed → amber wait). Required by v2 whenever cash leaves a staff cash account; named for any other → refused |
| credit applied from a supplier return | — (v1 has none; v2-only, bible row 166) | OWN = 0 | `creditApplied` is always 0; the 3 Lipa `supplierReturns` are R3 |
| reference / notes | **TO CONFIRM** | OWN | `referenceNo`, `notes` |
| voided state (`voidPaymentTransaction`, full reversal) | 03-business-logic.md:40; 13:74 | KEPT | **refused "voided in v1"** (expected, grey) |
| edits (`updatePaymentTransaction`) | 13:74 | KEPT | the CURRENT figures land; history stays in the replay record |
| branch→commissary mirror `bpay_${paymentId}` (v1 writes a SECOND doc in the commissary's books) | 03-business-logic.md:267 | CHECKED BY ar_collection (R1c) | when the supplier is a commissary mirror (`counterpartyStoreId` set), the commissary-side document is that kind's job; saved in `v1_checks.mirrorId = 'bpay_<pid>'`. Whether v2's `recordPayment` also posts the other store's side itself is **TO CONFIRM in slice 0** (read `recordPayment`'s inter-store handling before building) |
| any field not listed | — | GAP | refuse "unknown v1 field <name>" |

### Posting
Through `recordPayment` (ap/index.ts:1096), posting:
- allocated exactly → **`ap_payment.simple`** (Dr 2110 supplier party, Cr cash/wallet)
- paid from a float → **`ap_payment.from_float`** (1120 leg names the request)
- more than owed → **`ap_payment.overpayment`** (Dr 2110 allocated, Dr 1240 the rest, Cr funding for the whole)
- a different store's account → the cross-store shape described under `reimbursement.payout-cross-store` (needs `transfer_funds`, which the replay actor holds).

### Refusals (kind `supplier_payment`)
| Refusal sentence | Why |
|---|---|
| "voided in v1" | expected |
| "expense(s) not replayed yet" / "not posted yet" | ordering wait (amber); resolves when the invoices are verified |
| "supplier not linked" / "money account not linked" | master links |
| "v2 would settle ₱x but v1 allocated ₱y to <expense>" | allocation does not fit (`outstanding` smaller than v1's amount: e.g. v1 let a payment exceed the open balance within its ₱1 tolerance) — the domain's own "has only ₱x still owed" sentence |
| the domain's drawer sentence (account would go negative) / closed period / inactive money account | never bypassed |
| "unallocated differs: v1 ₱x, v2 ₱y" | the overpayment must agree |
| "cash request not replayed yet" | R2 order |

### Idempotency, wipe, match
- Key: kind `supplier_payment` + v1 path + content hash; the deterministic `requestId` makes the domain itself idempotent (a double run returns the first result, "a replay with other figures is refused" — ap/index.ts:1105-1113).
- Wipe: `voidPayment` (ap/index.ts:1493) with `voidOn` = a date in an open month when the payment's own month is no longer open; only if the replay actor created the payment.
- `v1Amount` = payment `amount`; `v2Totals` = count and Σ `ap_payments.amount` per store and `business_date` for replay links; `extra`: `{ allocated, unallocated, cashFromCashier }`.
- `cashFromCashier` is what the sales day's `less.apPaymentsCashier` is checked against.

## Match page
- A cell per kind per store-day: `sales_day`, `remittance`, **`supplier_invoice`, `expense`, `supplier_payment`**. Same colours as T-726: green = equal count and amount, no refusals, no unresolved checks; amber = landed but a check waits for a kind not yet run **or** the day has draft expenses; red = refused or a check mismatch (v1 value vs v2 value shown).
- **Expected refusals are grey, not red**: "voided in v1" (all three kinds), `other`/`ar_collection` rows marked "re-made by a v2 job" or "belongs to channel settlement". They are counted and listed, and they never turn a cell red, because v2 is *meant* not to carry them. Anything else refused is red. (This is a new rule on the match page; Open question 6.)
- **The R1a checks go live.** For a store-day, `less.cashierExpense`, `less.onlineDeductionsByAccount` (per account) and `less.apPaymentsCashier` stop being amber once a finished run of the matching kind has covered that store and date, and become green or red against the v2 sums defined under each kind. "Has run" = a `v1_replay_runs` row with that kind in `kinds`, the store in `store_ids`, the date in `[date_from, date_to]` and a finished status.
- A new column on the store-day row: "landed without photo", "drafts waiting", "waiting on cash request".
- **Gaps tab** gains: `receiptId` (no supplier invoice), non-system `other` rows, unknown categories/groups, `OTHERS`, photo-too-large. Each row: field, store, date, amount, v1 path.
- A **preflight card** above the Run button for these kinds: fiscal periods open for the whole range; suppliers and money accounts linked; Storage read access present (photos); whether the verification allowance is on. Each item green/red; a red blocks the run with the sentence.

## Slices
- **S0 — read-only census (script on Ian's machine, no repo writes).** For the window: v1 `ExpenseV2Plain`, `ReceiptPlain`, payment type definitions (names and file:line, closing every TO CONFIRM); counts by store of: expenses with/without `receiptId`; by `method` incl. `other`/`ar_collection` and their `otherType`; by `expenseEntryGroup` incl. `OTHERS`; with `assetId`; with `deliveryId`; with `cashRequestIds`; with 2+ cash requests; with `dayKey` ≠ receipt date; receipts by status; receipts with/without a photo; photo size distribution (how many > 1 MB); payments with `bpay_` mirrors; payments by funding account; unallocated amounts. Output: a short doc in docs/discovery/ and the counts that Open questions 3, 4 and 5 wait on. Models: Sonnet.
- **S1 — harness additions** (field lister, `listGroup`, `v2Totals` repo functions, the allowance flag plumbing) + `supplier_invoice` kind + photos + match cells + preflight.
- **S2 — `expense` kind** + the R1a checks going live + Gaps rows.
- **S3 — `supplier_payment` kind** + `less.apPaymentsCashier`.
Each slice: spec in plan mode, Sonnet builder, Sonnet auditor (money/ledger code is always Sonnet-audited), CI.

## Tests
- **Classification is total** per kind: every v1 field in each table has a class; a field not in the table → refused "unknown v1 field"; every GAP refuses only when non-zero.
- `supplier_invoice`: lands pending with and without photo; voided → refused "voided in v1" (grey); unlinked supplier; inactive supplier (domain sentence); VAT on a non-VAT supplier; oversize image is re-encoded under 1 MB and stored; unreadable/dead photo lands without a file and is flagged; unsupported type; idempotent re-run; `changed in v1`; wipe voids the invoice and cascades drafts/posted expenses and only for replay-created rows.
- `expense`: one cash (till), one office-cash, one online, one split cash+online, one credit, one reimbursable, one float-funded — each lands and its journal entry equals the named POSTING-PATTERNS pattern; `other` and `ar_collection` each refused with the exact row-277 sentence; system `other` marked grey vs a non-system `other` red; no receipt → refused and on the Gaps tab; receipt not replayed → amber wait; supplier ≠ invoice supplier; unknown category / `OTHERS`; `dayKey` ≠ invoice date; payments ≠ total; PERSONAL without owner lands as draft; invoice pending → draft; invoice verified → posted in one transaction; an approve refusal (closed period, overdraft) rolls the record back and is its refusal; CAPEX over threshold capitalises once and a re-run does not make a second asset; idempotent; wipe of draft vs posted; wipe blocked by a person-made payment.
- `supplier_payment`: simple, from float, overpayment (1240), cross-store; deterministic `requestId` (re-run returns the first result, changed figures refused); allocation to a draft/unlanded expense refused as a wait; unallocated mismatch refused; voided in v1 grey; wipe via `voidPayment` only for replay rows.
- Match: the three R1a checks amber → green and amber → red (mismatch shown v1 vs v2) once the kind has run; draft chip; grey expected refusals never turn a cell red; Gaps rows.
- Ordering: wipe runs payment → expense → invoice; run order obeys `order`.
- Default kinds stay `['sales_day']`; the three kinds are absent from the ERP button's list.
- v1 reader injected (no test touches Firestore or Storage); no write to v1 anywhere (static test as in T-725).
- Usual guards (migration/RLS/classification if a column or table is added, t398, audit ceilings, t440 incl. any new field rule, t343, domain-actions-have-callers, production-caller-ratchet, toc). Bible §13 next free row. Migration only if S1 needs a column (`v1_replay_links` already has `v1_checks` from T-726; no other schema is expected — the verification setting, if approved, is one boolean on `v1_replay_settings`).

## Files this spec lets the builders touch
packages/domain/src/replay/{supplier-invoice,expense,supplier-payment,kinds,constants}.ts (new/edited), packages/domain/src/pos/v1-erp-feed.ts (field + group listers), packages/etl/src/replay/ (field tables, like v1-sales-day-fields.ts), packages/db/src/repo/v1-replay.ts (totals), packages/domain/src/replay/match*.ts and the `/replay` page, plus the two allowance flags in packages/domain/src/{expenses/create.ts,ap/index.ts} **only if Ian approves**, and tests. The bible is NOT in scope (rule 14).

---

# Open questions for Ian (plain language, each with my recommendation)

1. **Who verifies the old supplier bills in v2?** v2 will not let the replay "verify" a bill it created itself, and an expense cannot post, nor a payment be made, until its bill is verified. Without a decision, all ~3,400 old bills land as *waiting* and nothing posts. *Options:* (a) a person verifies them by hand — thousands of clicks; (b) allow the replay robot, and only the robot, to mark a bill verified when the old system already shows it verified, with the old verifier's name and date written in the log and no "I checked the paper" ticks claimed. **Recommend (b), switched off by default, you turn it on.** It relaxes a two-person rule, so it is yours to decide.
2. **Can the old system's photos be read?** The key we use today can read data but probably not files. The bill photos live in files. We need read-only file access on the old project (or a one-time export of its photo folder). **Recommend: add the read-only "Storage Object Viewer" role to the same key.** Without it every old bill lands with no photo and v2 will refuse to verify it.
3. **Old spending recorded without a bill.** The old system let staff record an expense with no bill attached; v2 never does. The census will say how many. **Recommend: don't invent fake bills — refuse them, list them on the Gaps tab, and you decide per batch after seeing the count** (e.g. "attach to a monthly catch-all bill per store" or "leave out").
4. **Old photos over 1 MB.** v2 stores photos under 1 MB. **Recommend: the replay shrinks each photo to fit and keeps no original** — the paper is the real evidence, and the shrunk copy stays readable. Alternatively raise the limit for the replay.
5. **Personal spending by an owner.** v2 needs to know *which owner* took it; the old system recorded no owner. **Recommend: land them as drafts, and you (or the bookkeeper) pick the owner in v2 afterwards** — they show in the amber "drafts" count until then.
6. **Grey "expected" refusals.** Should "voided in the old system", "depreciation/amortization made by a v2 job instead" and "belongs to the channel settlement" show **grey** (explained, not counted as a problem) instead of red? **Recommend yes** — red should mean "something is really missing".
7. **Should these three kinds be on the Replay button by default?** **Recommend no**: sales days only by default, the money kinds only when someone types them, like remittance — because they post to the books and move account balances.
8. **Are all of 2026's months open in v2?** The replay cannot post into a closed month and has no override. **Recommend: confirm, or open them for the replay window** — the preflight card will check this and block the run with a clear sentence.
9. **One expense dated differently from its bill.** The old system occasionally let an expense keep a different date from its bill; v2 always uses the bill's date. **Recommend: refuse these and list them (the census will say how many; expected a handful)** rather than silently move a date.

## FOR IAN
Planner-researcher job, docs only. The spec adds three replay kinds (supplier bills with photos, expenses, supplier payments) in the same shape as R1a, wires the R1a "waiting for expense / supplier payment" cells to turn green or red, and names every refusal — including the retired `other` / `ar_collection` methods (row 277). Two limits to know: (1) the old system's source code isn't on the machine this was written on, so v1 field names that no document already evidences are marked **TO CONFIRM** and Slice 0 reads them first; (2) the real blockers are your answers to questions 1 (who verifies old bills), 2 (photo access) and 3 (spending with no bill).

## Ian's rulings, 16 Dec 2026 (BOSS recommendations accepted)
- **Q1 — (b).** The replay actor, and only it, may mark a replayed supplier bill verified when v1 shows it verified; the v1 verifier's name and date are written in the replay log; no "checked the paper" ticks are claimed. Behind a `v1_replay_settings` boolean, default OFF; Ian turns it on. Built in S2, not S1.
- **Q3.** Expenses with no bill are refused and listed on the Gaps tab with counts; Ian decides per batch after seeing the count. No invented bills.
- **Q4-Q9** as BOSS ruled (shrink photos, keep no original; owner spending lands as draft; grey expected refusals; money kinds off the button by default; preflight checks open months; date-mismatch expenses refused and listed).
- **Q2 photos — probe 16 Dec:** the ERP read key (`CAPTURE_ERP_SA_KEY_FILE`, service account `shareat-system@studio-7300228488-a394e`) reads Firestore but gets **403 on Storage** (bucket `studio-7300228488-a394e.firebasestorage.app`). Ian must grant that service account **Storage Object Viewer** on that bucket. Until then invoices land without photos, flagged.

## Open LOW notes after merge (AUDIT, 16 Dec 2026; #526 merged d53574715)
- A payment voided by a person can be landed again after a wipe + re-run of that day (the person-void block covers the wipe of the same run only).
- A v1 payment with no `method` still falls back to cash when the store has a cash account (refused only when no account resolves).
- Expense/payment amount edge cases (sub-centavo and zero-amount lines) are covered by refusals but not by a dedicated test each.
None blocks January; fix in the next replay slice.
