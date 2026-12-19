# T-742 — W-01 S2: post-sale refunds approved remotely from ERP (migration 0352)

> **Status:** live — PR #589 (1c37955f0), 19 Dec 2026. Later W-01 slices (remove POS buttons + PIN, deposit-void UI) still owed.

Ian's rulings: wiring audit 14 Dec finding 1, Option A (post-sale approvals move to ERP, approve from anywhere, capability-gated, audited);
18 Dec 2026: "A, remote approval" — the cashier starts the refund on the POS, a manager approves in ERP from any device, the cashier then pays it out at the till (cash leaves the drawer where it is counted).

Base: W-01 S1 (`feat/w01-s1-pos-fixes-erp`, the ERP `/pos-fixes` page). Migration numbers on open branches: 0350 (T-741 S2), 0351 (DEF-1033); this one is 0352 (renumber to the next free one at merge time if needed).

## Scope
Kinds: `refund` (recordRefund, packages/domain/src/pos/refund.ts:222), `deposit_refund` and `deposit_keep` (closeReservation's money-held resolution, reservations.ts:466 -> refundDeposit :390 / keepDeposit :424). NOT in scope: tender correction (S1 already gives ERP its door), deposit void (no UI calls it), removing the POS PIN (a later slice, after Ian sees this).

## Table `pos_approval_requests` (migration 0352, hand-authored per ADR-012 §5; classify in cutover/classification.ts and rls/registry.ts)
id uuid pk default gen_random_uuid(); org_id; store_id (fk stores); kind text CHECK in ('refund','deposit_refund','deposit_keep');
request_id uuid NOT NULL — the POS document's own idempotency id (refund requestId / deposit eventId); UNIQUE (org_id, kind, request_id);
subject_id uuid NOT NULL (receipt id or reservation id); payload_hash text NOT NULL (sha256 hex of the canonical input, below);
summary jsonb NOT NULL — what the approver sees: { amount, receiptNo | reservationName, lineCount, tenderNames[], reason } (no person names, no card numbers, row 353);
status text CHECK in ('pending','approved','declined','used') default 'pending';
requested_by uuid fk persons NOT NULL, requested_at timestamptz NOT NULL default now();
decided_by uuid fk persons, decided_at timestamptz, decline_reason text;
used_at timestamptz;
CHECKs: pending => decided_* null and used_at null; approved|used => decided_by, decided_at not null and decline_reason null; declined => decided_by, decided_at, decline_reason not null; used => used_at not null.
RLS org policy like the other pos_* tables; grants: shareat_app SELECT, INSERT, UPDATE (status, decided_by, decided_at, decline_reason, used_at); no DELETE. Copy the lock_timeout / RESET pattern of 0349/0350.

## Domain (packages/domain/src/pos/approval-requests.ts, exported from the barrel)
1. Canonical input + hash. Extract the input normalisation recordRefund already does (lines, payments with resolved own-tender, cents, refundCharges) into one function used by BOTH recordRefund and the request, so the hash can never drift: canonical = JSON of { receiptId, lines sorted by lineId, payments sorted by paymentId+tenderId with cents as string, refundCharges }. Deposit: { reservationId, choice, tenderId|null, amount (held, as string), eventId }. hash = sha256 hex.
2. `requestPostSaleApproval(tx, actor, { storeId, pairingId, kind, input })` — authorize record_sale; requireContext(..., phoneOk=false) (a request comes from the till); validate the input with the same normalisation (a bad refund refuses here, not at the manager); insert pending (idempotent on (kind, request_id): same hash -> return the existing row; different hash -> RECORDED_DIFFERENTLY). Audit `pos.approval_requested`.
3. `listPendingApprovals(tx, actor, { storeId })` — authorize approve_pos_correction; pending rows with no Z since requested_at (a Z after the request makes it stale; stale rows are not shown and cannot be used).
4. `decidePostSaleApproval(tx, actor, { storeId, id, decision: 'approve'|'decline', reason? })` — authorize approve_pos_correction at the store; lock the row FOR UPDATE; must be pending and not stale (stale -> "This request is from a closed day. Ask the cashier to start again."); decline requires a reason (POS_REASON_RULES). Audit `pos.approval_approved` / `pos.approval_declined`.
5. `getApprovalStatus(tx, actor, { storeId, kind, requestId })` — record_sale; returns { status, declineReason } for the POS to poll.
6. Consumption: `postSaleApprover(tx, actor, storeId, pin, remote?)` (tender-correction.ts:74). New optional `remote: { kind, requestId, payloadHash }`. Order: if actor can approve_pos_correction -> actor (unchanged). Else if remote: lock the request row FOR UPDATE by (org, kind, requestId); must exist, same store, status 'approved', same payload_hash, not stale; set status 'used', used_at now(); return decided_by. Else the PIN path unchanged. The refund/deposit input gains `approval?: { pin?: string; remote?: true }` — when remote, the domain computes the hash from the input itself (never trusts a hash the device sends). Lock order: the request row is locked where postSaleApprover runs today (before the Z lock); confirm no path takes the Z lock then a request row.
   The refund / deposit audit `after` gains approvalRequestId when remote.
7. Audit catalogue: the three new actions (money, normal for requested, high for approved/declined); bump the t402-s1b and t453 pins.

## POS (apps/erp/src/app/pos/...)
RefundReceipt.tsx and the reservations Settle sheet (_reservations/Reservations.tsx saveSettle): when the person cannot approve, next to the PIN field show button "Ask manager". It POSTs to a new route /api/pos/approval-requests (session + tabletPairing, as the refunds route does) with the same body the refund would send. The dialog then shows "Waiting for a manager" and polls GET /api/pos/approval-requests?kind=&requestId= every 5 s while open (stop on close). Approved -> button "Complete" sends the original refund/close with approval { remote: true } and the SAME requestId/eventId. Declined -> show the manager's reason; the dialog stays editable (a changed refund is a new requestId). The PIN path stays as is.

## ERP (/pos-fixes, from S1)
New first section "Waiting approvals" (busiest first): kind in words (Refund / Deposit refund / Deposit kept), receipt no or reservation, amount, reason, requested at; buttons "Approve" (confirm modal) and "Decline" (modal with reason, the reason-in-modal rule). Server actions in pos-fixes/actions.ts calling decidePostSaleApproval; refusals as results. Empty state "Nothing waiting."

## Tests
Domain integration t742-remote-approval.test.ts: request -> approve -> refund completes with approver = decided_by and the request 'used'; a second completion with the same request refuses (used) unless it is the idempotent replay of the same refund (requestId replay returns wrote:false before the approver is judged — keep that); changed lines after approval -> refused (hash mismatch); declined -> completion refused; stale after a Z -> decide and complete refused; a cashier cannot decide; a manager at another store cannot decide; deposit_refund and deposit_keep happy paths; two concurrent completions of one approved request -> exactly one refund. ERP DOM test for the section; route tests for the new POS route (pairing required, store from pairing). Guards: route-capability, domain-actions-have-callers, cutover classification + rls registry, audit catalogue pins, touch-target census, G8 labels, t411, t450, production-caller baseline, migration journal.
