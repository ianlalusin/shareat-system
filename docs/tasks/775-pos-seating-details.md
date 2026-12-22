# T-775 — Seating details on the POS, like v1 (T-671 S10 + S13)

> **Status:** SPEC READY 23 Dec 2026 (BOSS). Migration 0358 (hand-authored, ADR-012 §5; check the number is still free). Sonnet builder; Sonnet audit (migration + offline sales path).
> Ian, 2 Dec 2026: "everything v1 does is how actually we run resto you can copy that". Ian, 4 Dec: S13 added ("yes add them to T-671").

## Goal
When a cashier seats a party, the kitchen learns how many rice and cheese to bring and any special request, and a business customer gets their name, TIN and address on the receipt. v1 does all of this in `POS/src/components/cashier/start-session-form.tsx` (read-only reference). v2's sheet (`apps/erp/src/app/pos/_orders/OrderDialogs.tsx`) has none of it. Initial flavours are already live (T-529, T-643, T-653): nothing to do there.

## v1's rules
- Rice and cheese counts start equal to the head count and follow it until the cashier changes them (each one separately). Whole numbers, 0 or more.
- The counts reach the kitchen as text in the session note ("Rice: 4, Cheese: 4"). In v1 the cashier must tap a button to add them, and can forget. **Improve:** v2 always sends them.
- Free seating note, optional.
- Name, TIN and address of the customer. v1 requires the name for every table. Ian's slices S10/S13 rule for v2: **take-out name required; dine-in name, TIN and address optional.**

## Build
**Data.** `table_sessions` gains nullable `seating_note` (≤ 200), `seating_counts` (jsonb: array of `{label, qty}`, at most 4, qty 0-999), `customer_name` (≤ 60), `customer_tin` (≤ 20), `customer_address` (≤ 200), each with a CHECK in the style of its neighbours (trimmed, not blank). `pos_sales_receipts` gains the three customer fields, copied at payment, so a reprint never changes. A paid or voided session stays frozen: extend whichever guard triggers list columns. Update the trigger registry, catalogue, RLS registry and classification tests as the build demands. Personal data: say in the migration header how the columns are covered by the existing purge/retention rules, and check `packages/db/src/cutover/classification.ts`.
**What is counted is a setting, not code** (Ian, 5 Nov: no hard-coded business settings). Reuse the company list the POS already carries for reasons (`reasonsOf`, T-741): one more list, "Seating counts", default Rice and Cheese, at most 4, edited on the same ERP screen under the same capability and audit. If that list cannot hold a non-reason cleanly, STOP and report rather than building a second mechanism.
**POS sheet (seat).** After Heads: one stepper per count (44 px targets, following heads until touched, with the same "following" behaviour as v1). Then a closed "Details" row that opens Note, Name, TIN, Address. Seating must take no more taps than today when nothing changes. A lobby party or reservation pre-fills the name (v1 does; the reservation's `customerName` is in `_reservations/logic.ts`).
**POS sheet (take-out).** Name becomes required, Send stays disabled with a plain hint until it is filled.
**Offline.** The fields ride on the existing seat and take-out events (`payloads.ts`, `packages/domain/src/pos/inbox.ts`) as OPTIONAL fields. ⛔ An event queued by the old app without them, including a take-out with no name, must still be accepted by the server: the name rule is the screen's, never the inbox's, or a sale is lost. The offline projection shows them before sync.
**Later edits.** The cashier can correct the name, TIN, address and note while the table is open (one new event kind, `record_sale`, audited, last write wins, refused after payment). The counts are fixed once sent: extra rice is a refill.
**Kitchen.** The first ticket of the table shows the counts and the note, on the kitchen screen and on the printed outage ticket. If a store has no counts set, nothing is printed.
**Receipt.** Name, TIN and address print when present, in the place v1 prints them (check v1's receipt component). No "official receipt" wording is added.

## Tests (red first)
- Unit: counts follow heads until touched, each alone; take-out blocked without a name; the event carries the fields; an old-shape event is accepted; projection; kitchen ticket and receipt text with and without the fields.
- Integration: seat → pay → receipt holds the copy; editing the session after payment is refused; an edit is audited; the person without `record_sale` is refused (the ✗ case); CHECKs refuse an oversize note; the replay of the same event twice writes once.
- Offline round trip: queued seat with fields syncs identically.
- Census, spacing and touch-target ratchets stay green without raising a baseline.

## Out of scope
Loyalty by name, a customer record, senior/PWD fields, changing the flavour step.
