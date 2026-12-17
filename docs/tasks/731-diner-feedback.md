# T-731 — C5 Diner feedback (one per phone per table visit)

**Plan:** `docs/plans/customer-v2-january-plan.md` row C5. **Owner rulings:** Ian 15 Dec — *"for feedback make
that per device not per session"* (a table can send several reviews, each device only one); *"add a nice
animation to all customer facing ux"*; 14 Dec — the customer app is for diners only, ERP holds control,
POS is cashier/server work.

## v1 requirements (CUSTOMER `src/app/api/customer/submit-feedback/route.ts`, `src/app/admin/feedback`,
`src/app/manager/feedback`) — read as REQUIREMENTS, not design
- rating integer 1–5 (required); suggestion ≤ 1000 chars (optional); name ≤ 80 chars (optional, defaults
  to the session's customer name); accepted for an active OR just-closed session; filed by the Manila day.
- v1 keeps day-chunked Firestore docs; v2 uses one Postgres row per feedback.

## Rulings (decided)
1. **One feedback per device per table visit**: unique `(session_id, participant_id)`; a second submit from the
   same phone is refused in plain words ("You already sent feedback for this visit. Thank you!"). Other phones
   at the same table may each send one. Keyed on T-721 `diner_participants` (the device row).
2. Accepted while the session is open and for **2 hours after it closes** (the closed-session window); after
   that refused ("This visit has ended.").
3. **Low stars (1–2) alert the manager on POS**: a feedback alert on the POS v2 floor/manager view for that
   store (unacknowledged count + list; a manager acknowledges it; audit). No push notifications.
4. **High stars (≥ threshold) offer the Google review link** after submit. *(Superseded by T-738 rule 11: the link is offered at every rating, and the star rule `customer.google_review_min_stars` was removed.)* The URL is a **business setting
   with an ERP door** (no hard-coded settings): `customer.google_review_url` (per store, text URL, https only) — added to Business rules › Customer app
   (the `customer` RULE_GROUP) with field rules, capability `manage_customer_app`, audited like other rules.
   Store-level URL: put it in the store's Customer app settings if the business-rules engine is org-only.
5. **ERP report**: `/reports/feedback` (or under Customer app): date range, store, stars filter; table of
   feedback (date, store, table, stars, suggestion, name); average and count by star; CSV. Capability: the
   one that already guards customer-app reports, else `manage_customer_app`.
6. Privacy: store the participant id, never the device hash; name and suggestion are diner-entered text
   (escape on render, trim, length-limited, no HTML). Retention follows the existing diner purge job: keep
   feedback rows, null the participant link when the participant is purged.
7. **Motion** (plan "Customer-facing motion"): star tap scale, sheet slide-up, success check, Google link
   fade-in; 150–300 ms, ease-out, transform/opacity only, respects `prefers-reduced-motion`; use the shared
   motion kit in apps/customer if one exists, else create a tiny one (CSS only, no new dependency).

## Slices
- **S1 DB + domain** (migration, next free number at build time — renumbered at merge): `diner_feedback`
  (id, org_id, store_id, session_id, participant_id null, rating 1–5 CHECK, suggestion ≤1000, name ≤80,
  created_at, manila_day, alert_acknowledged_by/at). Unique partial `(session_id, participant_id) where
  participant_id is not null`. RLS: customer principal may insert for its own session/participant only;
  staff read by store. Classified in `packages/db/src/cutover/classification.ts` + `rls/registry.ts`.
  Domain `submitDinerFeedback`, `acknowledgeFeedbackAlert`, `listFeedback`.
- **S2 Customer app**: feedback screen (stars, suggestion, name) with motion; after submit: thank-you, and
  the Google review button when rating ≥ threshold and the store has a URL. Already-sent state on reload.
- **S3 POS alert**: low-star alert list + acknowledge on POS v2 (`apps/erp/src/app/pos/*`), manager only.
- **S4 ERP**: business rules (ruling 4) + report (ruling 5).

## Tests (CI is the gate)
Integration: one per device (second refused, other device accepted), closed-window refusal, RLS (customer
can't insert for another session/participant), alert ack capability ✓/✗, report filters. Unit: threshold
logic, URL validation (https only), motion respects reduced motion (class presence).

## Done when
Two phones at one table each leave one review; a 2-star one shows on the store's POS until a manager
acknowledges; a 5-star one is offered the store's Google link; the ERP report lists both with averages.
