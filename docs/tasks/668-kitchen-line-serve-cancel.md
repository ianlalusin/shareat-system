# T-668 Kitchen ticket: serve or cancel each line, with quantities

BOSS, 30 Nov 2026. MIGRATION 0302. Discovery: v1 C:\Users\ianla\webapps\POS (sev5_advanced) src\components\kitchen\kds-item-card.tsx, src\app\kitchen\page.tsx (handleServeBatch :844, handleCancelRemaining :972); v2 apps/erp/src/app/pos/_kitchen/*, apps/erp/src/app/pos/kitchen/actions.ts, packages/domain/src/pos/order.ts (serveLine :556, cancelLine :570), packages/db/schema/pos-v2.ts table_session_lines, migration 0238 trigger table_session_lines_guard + column grant.

## Ian's words (30 Nov 2026) — record as a bible §13 row in S1
- "on kitchen ticket each line must have a check button for serve and x for cancel. when item is more than 1 serve button will call a qty modal how many is served see v1. im good with a single card with multiple items like on the mock but each items must be able to marked serve separately. retain mark as served but make it mark all served so all items are marked served at once."
- "when a card has 2 pork belly and 1 is served the card will update to 1 pork belly"
- "no need for progressbar like v1"
- Kitchen cancel: "Kitchen staff, reason required" (the store's existing manager-PIN-for-line-actions setting still applies). Partial cancel: "Charge only what was served".

## Behaviour
- One card per table (unchanged). Each line: qty still to serve + name (+ Refill tag, note) and two buttons: ✓ Serve, ✗ Cancel. No progress bar, no Ord/Srv/Cxl header.
- ✓ on a line whose remaining qty is 1 (or a measured/weight item): serves it at once.
- ✓ on a line with remaining > 1: a quantity dialog — default = all remaining; − / + stepper clamped 1..remaining; quick buttons "1" and "All (n)"; confirm "Serve". After a partial serve the line shows the new remaining ("2 Pork Belly" → "1 Pork Belly"). A line at 0 remaining disappears; a card with no lines disappears.
- ✗ Cancel: reason picker (Out of stock / Customer request / Wrong order — reuse the till's CANCEL_REASONS list, `_orders/payloads.ts:30`; free text allowed as today) + confirm "This takes it off the bill". Cancels the REMAINING qty only. If the store setting `pos.require_pin_line_actions` is on, the manager PIN step (gateLineAction) runs exactly as at the till.
- Card button "All out" → **"Mark all served"**: serves every remaining qty of every line on the card.
- Bill: v2 bills at order time. A cancel takes the cancelled qty off the bill; served qty stays charged. A line fully cancelled before any serve = today's whole-line cancel.

## Data (S1, MIGRATION 0302, hand-authored ADR-012 §5, SET LOCAL lock_timeout, journal `when` above main's latest at build time)
- `table_session_lines` + `served_qty integer NOT NULL DEFAULT 0` and `cancelled_qty integer NOT NULL DEFAULT 0`; CHECK `served_qty >= 0 AND cancelled_qty >= 0 AND served_qty + cancelled_qty <= qty`.
- kitchen_status stays: 'queued' while served_qty + cancelled_qty < qty; 'served' when it reaches qty with served_qty > 0; 'cancelled' when cancelled_qty = qty. Backfill existing rows: served → served_qty = qty; cancelled → cancelled_qty = qty.
- Relax `served_shape` and trigger `table_session_lines_guard` (0238): served_qty and cancelled_qty may only INCREASE; still frozen otherwise; cancel still refused once the session is paid or voided. Add the two columns to the column-limited UPDATE grant.
- Billing: every place that prices a line (loadLiveLines `shared.ts:166`, receipts, totals, Z, reports, refunds, conversions) must charge `qty - cancelled_qty` instead of dropping only status='cancelled'. The builder greps every reader of kitchen_status / qty on table_session_lines and lists them in the report; a test proves a partial cancel bills the served part only (money path → Sonnet auditor).
- Audit: pos.line_served {qty served this time, served_qty after}; pos.line_cancelled {qty cancelled, reason, approvedBy}.

## Domain / capability
- `serveLine(tx, actor, { lineId, qty? })` — qty default = remaining; refuse qty < 1 or > remaining in plain words ("Only 1 Pork Belly is left to serve."); idempotent when nothing remains.
- Kitchen cancel: `cancelLineRemaining(tx, actor, { lineId, reason, approval? })` authorized by `serve_pos_ticket` (kitchen staff) OR `record_sale`; allowed from a kitchen browser/tablet (pairingId may be null); runs gateLineAction under the store PIN setting. No new capability word (a new one would force touching log_break_glass_approval in several migrations).
- CAPABILITY-MATRIX row updated: kitchen cancel ✅ serve_pos_ticket, ✗ test for a person with neither.
- Online only (as today's kitchen serve); no new outbox kind. Out of scope: offline kitchen serve/cancel.

## Slices
- **S1** migration 0302 + domain + every billing reader + tests (partial serve, over-serve refused, partial cancel bills served part, cancel after paid refused, PIN setting honoured, ✗ without capability, backfill correct). Mutants: allow decrease; bill full qty after partial cancel; skip PIN gate; accept qty > remaining. FULL integration suite on a fresh gate DB (migration).
- **S2** kitchen UI: ✓ / ✗ per line, quantity dialog, reason + confirm dialog, "Mark all served", remaining qty shown, optimistic hide + un-hide on refusal (keep today's pattern). Touch targets ≥ 44 px (census). Tests: t529 kitchen cards/DOM/actions updated; dialog clamps; Mark all served serves remaining only.

## Out (with reasons)
- Progress bar / serve log on the card: Ian, "no need".
- Bill-on-serve (v1 customer-app tickets): v2 bills at order time.
- Offline kitchen actions: kitchen serve is online-only today; separate task if wanted.
- Refill served-count analytics (v1 servedRefillsTotal): not asked; reports can derive from served_qty later.
