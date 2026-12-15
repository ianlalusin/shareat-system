# T-729 — One-time promo and complaint vouchers (free item, booked as marketing cost)

**Owner request (Ian, 2026-12-15):** a one-time, unique voucher (code or QR) that redeems a free item at
the till, separate from loyalty. *"build it in v2, promos and complaints, count as marketing cost"* —
then *"yes record vouchers as marketing cost"*.

## Rulings (decided — do not reopen)

1. **A voucher gives one free à la carte menu item, once.** Not a peso/percent discount, not a package
   (both are later, separate decisions). Reasons: `promo` or `complaint`.
2. **Accounting: marketing expense at food cost, never revenue.** The item goes on the bill at ₱0, so no
   revenue and no discount is recorded. The FIFO cost of the stock the item uses posts
   **Dr 6650 Marketing and advertising / Cr inventory** — not COGS. Promo and complaint both use 6650;
   the split by reason is reported from voucher records (no new account).
   - **Till comps are unchanged**: bible row 74 stands (comps = contra-revenue 4950).
   - This **narrows bible row 45** ("points and vouchers are contra-revenue"): row 45 now covers loyalty
     points and any future *sold* voucher (2145 stays reserved); free-item promo/complaint vouchers are
     marketing expense. Record as a new §13 row citing Ian's words above.
3. **Expiry is derived, not stored**: a voucher is expired when `now > expires_at` and it is unused.
   Stored statuses: `active`, `used`, `cancelled`.
4. **One code = one use.** Codes are 8 characters from an unambiguous alphabet
   (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`), crypto-random (`randomInt`), unique per org. The QR encodes
   the code text only (a USB scanner types it like a keyboard). Never log or audit the code text in
   full in error messages; audits carry the voucher id.
5. **Unpaid void frees the voucher; a paid bill does not.** Removing the voucher line from an unpaid bill,
   or voiding the unpaid session, returns the voucher to `active`. Once the bill is paid the voucher stays
   `used`, even if the bill is later refunded (the food was served).
6. **Capabilities**: new `manage_vouchers` (org scope) to issue, cancel and see reports — default owner
   only (position-defaults migration like 0146). Redeeming needs only `record_sale` (the code itself is
   the authority). Add to `packages/auth/src/capabilities.ts`, `docs/decisions/CAPABILITY-MATRIX.md`,
   `apps/erp/src/app/admin/capability-list.ts`, `apps/erp/src/lib/route-capability.ts`; every ✅ gets a
   test proving the ✗.
7. Out of scope: customer-app display of vouchers, loyalty linkage, discount-type vouchers, package
   vouchers, sending codes by SMS/e-mail.

## Facts this spec rests on (origin/main, 2026-12-15)
- 6650 Marketing and advertising exists (migration 0006:51). 2145 reserved (0001:74).
- POS v2 lives in the ERP: `apps/erp/src/app/pos/*`, `apps/erp/src/app/api/pos/*`,
  `packages/domain/src/pos/*`. Bill lines: `table_session_lines` (packages/db/schema/pos-v2.ts:269),
  ₱0 `unit_price` is legal; receipt lines `pos_sales_receipt_lines` (:702).
- Cost at sale: `completeSale` → `lowerStockForSale` (pos/sale-usage.ts:124) → `postConsumption`
  (stock/consumption-posting.ts:90). `postWastage` already posts the same shape to another expense
  account via the shared `postRelief` — copy that precedent.
- Unpaid void: `voidUnpaidSession` (pos/sale.ts:65). Refund: `recordRefund` (pos/refund.ts:190).
- Code-issue + QR + audit precedent: `issueDinerJoinCode` (packages/domain/src/diner/issue.ts:98).
  QR rendering: `qrcode-generator` (apps/erp dependency).

## Slices

### S1 — Schema + domain (migration)
Hand-authored migration (next free number; ADR-012 §5), classified in
`packages/db/src/cutover/classification.ts` and `packages/db/src/rls/registry.ts`:
- `voucher_batches`: id, org_id, reason (`promo`|`complaint` CHECK), name (campaign or complaint
  note, required, ≤120), menu_item_id (FK, must be à la carte — trigger or domain check),
  store_ids uuid[] null (null = every store), expires_at timestamptz not null, issued_by, created_at.
- `vouchers`: id, org_id, batch_id, code (CHECK shape `^[A-HJ-NP-Z2-9]{8}$`, unique per org),
  status (`active`|`used`|`cancelled`), used_store_id, used_session_id, used_line_id, used_by,
  used_at, cancelled_by, cancelled_at. CHECK: used fields all set iff status='used' (except they clear
  on free-again).
- `table_session_lines.voucher_id` uuid null FK, unique where not null.
- Domain `packages/domain/src/vouchers/`: `issueVoucherBatch(actor, {reason, name, menuItemId,
  storeIds, expiresAt, count 1–500})`, `cancelVoucher`, `cancelVoucherBatch` (unused codes only),
  `redeemVoucher(actor, {storeId, sessionId, code})` → adds the ₱0 line and marks `used` in one
  transaction, `freeVoucherForLine` called from line removal and `voidUnpaidSession`. All refusals in
  plain words: unknown code, already used (say when and at which store), cancelled, expired (say the
  date), not valid at this store, item not on this store's menu / sold out. Audit every issue, cancel,
  redeem and free.

### S2 — Accounting
- In `lowerStockForSale`, a receipt line with `voucher_id` set routes its relief to **6650** with
  source_type `pos_voucher_usage` (new `postVoucherUsage` beside `postWastage`, via `postRelief`).
- Add a `docs/POSTING-PATTERNS.md` entry `sale.voucher` with a worked example (free Coke, FIFO cost
  ₱38: Dr 6650 38 / Cr 1310 Inventory 38; revenue nothing) and the trap: not 4950, not COGS.
- Shortcut to record in code: when `stock.lower_at_each_sale` is off or the item uses no stock, no
  cost posts for the voucher line (it is absorbed by count variance). `shortcut:` comment + register it.

### S3 — ERP Vouchers page
- `/vouchers` (nav under Sales or Marketing, wherever reports of that kind sit), capability
  `manage_vouchers`. Compact table of batches: name, reason, item, stores, expiry, issued / used /
  expired / cancelled counts, food cost booked (sum of `pos_voucher_usage` postings).
- **Issue** (FormModal): reason, name, free item (à la carte, searchable), stores (all or pick),
  expiry date, how many codes (1–500).
- Batch detail: codes table (code, status, used where/when/by), cancel one / cancel all unused,
  **Print** (sheet of voucher cards: item, code text, QR, expiry, "one-time use") and **Download CSV**.
- Month summary at the top: vouchers used and food cost, split promo vs complaint, by store.

### S4 — POS redeem
- On the open bill, a **Voucher** button opens a small dialog with one input (auto-focused, scanner
  friendly, Enter submits) → `redeemVoucher`. Success adds the line labelled
  "<item> — Voucher <last 4 of code>" at ₱0. Refusal shown in the dialog.
- The line can be removed like any line before payment (frees the voucher, S1).
- Receipt print shows the line at ₱0 with "Voucher".
- Copy-v1 rule does not apply: v1 has no such feature. Keep the dialog consistent with the existing
  POS dialogs.

## Tests (CI is the gate)
- Integration: issue batch (codes unique, count, audit); redeem happy path; each refusal; double
  redeem race (two sessions, one wins); remove line frees; unpaid void frees; paid-then-refund stays
  used; à la carte-only; store restriction; capability ✗ for issue without `manage_vouchers`.
- Posting: a paid voucher line posts Dr 6650 / Cr inventory at FIFO cost and nothing to revenue,
  4900, 4950 or COGS.
- Unit: code generator alphabet/length; expiry derivation.

## Done when
An owner issues 50 promo codes for a free Coke at Lipa, prints them; a cashier scans one on a bill;
the bill shows Coke ₱0; on payment 6650 is debited at the Coke's FIFO cost; scanning it again is
refused with when and where it was used; the Vouchers page shows 1 used and its cost.
