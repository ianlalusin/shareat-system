# T-733 — C4 Diner order status, running bill, "Call staff" and "Add griller"

**Plan:** `docs/plans/customer-v2-january-plan.md` row C4. **Owner rulings:** Ian 14 Dec — the customer app is
for diners only, ERP holds control, POS is cashier/server work; no payment from the phone. Ian 15 Dec — C4
reuses the POS **GrillerConfirm** (`apps/erp/src/app/pos/_payment/GrillerConfirm.tsx`, the griller confirm
modal with the configurable price); every customer-facing screen gets short motion.

Stacked on T-723 (C3, PR #524) — build on its branch.

## v1 requirements (read as REQUIREMENTS) — CUSTOMER repo
`src/app/api/customer/request-griller/route.ts`, `src/components/customer/AddGrillerModal.tsx`,
`src/lib/griller-visibility.ts`, `src/lib/server/customer-request.ts`, `src/app/dashboard/page.tsx`. If the CUSTOMER
repo is not on this machine, the C:\Users\ianla\webapps\CUSTOMER copy is not needed: the rulings below are enough.

## Rulings (decided)
1. **Order status on the phone**: the diner sees each of their table's requests (T-723) and lines with a
   status: *sent → confirmed → served* or *declined (reason)*. Live via the existing diner polling/state_version
   mechanism from T-723 (no new transport).
2. **Running bill on the phone, read-only**: the table's current bill as POS computes it (same totals function
   POS uses for the bill — never a second calculation): lines, package heads, discounts already applied,
   service charge/VAT as POS shows, total. No payment, no tip, no split from the phone. Shows "Ask your server
   to bill out" text.
3. **Call staff**: one tap sends a "call staff" request for the table with an optional preset reason
   (water, utensils, bill out, other). A table can have at most ONE open call; a second tap says
   "Staff has been called." Server acknowledges on POS (Server screen / floor queue next to "From phones");
   acknowledge closes it; audit.
4. **Add griller**: diner requests a griller; on POS it opens the existing **GrillerConfirm** flow (server
   confirms → the griller charge line at the configured price lands exactly as when staff add it today).
   Decline with a reason. Visibility rule from v1 `griller-visibility.ts` (when the button shows) is a
   business rule if it is a value; follow the existing griller price business rule.
5. Pacing/limits: open requests per table follow `customer.max_pending_requests` (T-723). No new constants;
   any new value is a business rule with an ERP door.
6. Motion on all new diner screens (150–300 ms, transform/opacity, prefers-reduced-motion).

## Slices
- **S1 DB + domain**: `diner_service_requests` (id, org, store, session, participant, kind `call_staff`|`griller`,
  reason, status open|acknowledged|confirmed|declined, created_at, handled_by/at, decline_reason). RLS like
  T-723's request table; one open `call_staff` per session (partial unique). Domain submit/ack/confirm/decline;
  griller confirm calls the SAME domain function GrillerConfirm uses. Migration: next number after 0330 at build
  time (0331; renumbered at merge). Bible row next free.
- **S2 Customer app**: status list, running bill sheet, Call staff button + reason sheet, Add griller button.
- **S3 POS**: requests appear in the "From phones" queue on the till and Server screen with a per-table badge;
  call → Acknowledge; griller → opens GrillerConfirm prefilled → confirm/decline.
- **S4 tests + guards**.

## Tests
Integration: bill on phone equals POS bill totals for a table with package + à la carte + discount; one open
call per table; ack capability ✓/✗ (server/manager vs kitchen/none, other store ✗); griller confirm lands the
same line as staff-added griller (price from the rule); decline reason shown to diner; RLS (diner cannot read
another table's bill/requests). Customer unit: status mapping, motion reduced-motion.

## Done when
A diner sees their orders move from sent to served, sees the running bill, taps Call staff and the server
acknowledges it on POS, and requests a griller that the server confirms through GrillerConfirm, adding the
griller charge to the bill.
