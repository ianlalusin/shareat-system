# T-723 — Diner app C3: ordering add-ons and refills from the phone

Plan: docs/plans/customer-v2-january-plan.md (C3). Depends on T-721, T-722. Rulings BOSS 14 Dec 2026.

## Rulings
1. A diner never writes a bill line. The diner sends a REQUEST; a server or cashier confirms it on the POS; the confirm calls the existing `addLines` / `requestRefill` (so price, kitchen route, audit, idempotency and every POS rule stay in one place). Billing (Ian, 14 Dec 2026): billed AT CONFIRM, like any staff-entered line. v1's bill-on-serve is not copied.
2. NEW staging table `diner_order_requests` (id uuidv7 = the diner's clientRequestId, org_id, store_id, session_id, participant_id, kind addon|refill, status pending|confirmed|declined|expired, lines jsonb {variantId, optionValueIds, qty}, created_at, decided_by person null, decided_at, decline_reason, confirmed_line_ids uuid[]). Diner role: INSERT + SELECT own rows only. Same clientRequestId with the same content = no-op; different content = refused.
3. Server-side checks at request time (under the diner principal, never trusting the phone): session open, participant valid (T-721), store app on, items diner-orderable + store-orderable + not sold out (T-722 rules), option min/max, and the SAME per-line quantity and lines-per-order caps `addLines` enforces for staff (reuse its constants or business rules; never a second copy).
4. Refills (copy v1, hard limits for diners): only on a package table, only that package's refills; per meat one at a time (qty 1); sides up to `pos.refill_side_max`. Pacing per participant uses the store's existing settings (pos_stores 0304: refill_cooldown_seconds 60, refill_kitchen_minutes 10, refill_first_serving_minutes 20) and is HARD for diners (refused with "Your next refill can be asked in N min."), advisory for staff as today.
5. POS: a "From phones" queue on the table screen and a badge on the floor view (polled with `state_version`). Each request shows lines, table, time; actions Confirm (→ addLines/requestRefill with `added_by` = the confirming staff, the request id carried on the lines) and Decline (preset reason list from ERP — reuse the reason-list home created by the wiring cleanup; until then a free-text reason). Capability: whatever `addLines` / `requestRefill` already authorize (a server's `request_pos_refill` may add add-ons and refills today) — do NOT add a stricter gate; servers must be able to confirm.
6. Pending requests expire after 15 min unconfirmed (business rule `customer.request_expiry_minutes`, default 15) and when the table closes.
7. Phone shows each request's status: Waiting for staff / Confirmed / Declined (reason) / Expired.

## Build
Migration (next free): table + grants + classification + RLS. Domain: `submitDinerRequest`, `confirmDinerRequest`, `declineDinerRequest`, expiry in an existing nightly/minutely job (or checked on read). Customer: `/api/diner/requests` POST/GET; `CustomerData.placeOrder/getOrders` real; /cart and /orders screens copy v1's layout. POS UI as rule 5.

## Tests
Request refused for each rule-3 check; idempotent replay; different-content replay refused; refill pacing hard for diners (each of the three gates) and still advisory for staff; confirm writes lines via addLines with correct price from the server menu (phone price ignored); confirm of a paid table refused; decline/expire paths; a diner cannot read another participant's requests (RLS); capability denials (diner cannot confirm; a person with neither record_sale nor request_pos_refill cannot confirm). Usual guards.
