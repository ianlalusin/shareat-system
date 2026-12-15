# Customer app v2: the plan to switch Lipa over in February 2027 (ERP + POS + Customer together)

Status: DRAFT for Ian, 14 Dec 2026 (BOSS). Supersedes the Customer timing in `pos-customer-v2-phase-plan.md` (which put Customer v2 in P3, May-Jun 2027).

## Ian's decisions (14 Dec 2026)
1. Lipa moves ERP v2, POS v2 and the customer app at once, (month: see 6).
2. The new customer app copies v1 CUSTOMER and improves it.
3. The customer app is purely for diners. POS is for cashiers and servers only. ALL control (setup, settings, approvals, reports) lives in ERP. (Same as bible row 307; a manager PIN tap inside a live order on POS stays.)
4. (14 Dec) Loyalty: MOVE the v1 Sharelebrator members and their points into v2; members keep redeeming at the POS. Adds slice C8.
5. (14 Dec) Games, guest photos and TV ads stay OFF at Lipa after the switch; revisit later.
6. (14 Dec) Lipa switch moves to FEBRUARY 2027 (ERP books still start 1 Jan). Exact day picked after the Lipa test day.

7. (14 Dec) JANUARY = REPLAY. Every v1 transaction (POS v1, ERP v1, CUSTOMER v1) is replayed into v2 through January to prove every record has a place and a proper form in v2, so nothing is lost. Last week of January: final data cleanup and adjustments. February: v2 resumes cleanly from the replayed data (the switch).

8. (14 Dec) In JANUARY everyone keeps using v1 (POS and back office) for every store; v2 is filled only by the replay. From FEBRUARY, ERP v2 is the real back office for ALL stores; Lipa also switches POS + customer app; Malvar and Davao POS stay on v1 and keep feeding v2 (day feed until each store's "Last day on v1", T-724). Supersedes the "ERP v2 live 1 Jan" back-office date; books still START 1 Jan (January is replayed in).
9. (14 Dec) Replay scope = EVERYTHING in v1, including logs: build v2 homes for checklists, staff infractions, absences, oil logs, manager daily reports and the v1 activity history.
10. (14 Dec) The replay goes into the LIVE v2 (no real data yet), after the 1 Jan clean start; January can be wiped and replayed as often as needed until the last week of January.

## The January replay (how we know nothing is lost)
- Sources: POS v1 day feed (exists), v1 ERP platform totals (T-707, exists), the rest of v1 ERP (expenses, wastage, settlements, inventory, attendance, payroll, cash advances...) and v1 CUSTOMER (loyalty, feedback) through packages/etl + the replay harness.
- Every v1 record ends in exactly one of: landed in v2, or listed as refused with a plain reason. No third state.
- A daily match report per store and per kind: v1 total vs v2 total (sales, cash, expenses, wastage, payroll...), green when equal to the centavo, red with the difference.
- A gap is fixed in v2 (its import, its schema, its rules) and the day is replayed again. v1 is never changed.
- Switch day: v1 entry stops at a cut-off time, one last replay, the match report all green, set the store's "Last day on v1" (Settings > Old POS link, T-724) so the bridge and day feed stop, then v2 is live and v1 is read-only.

## Why "copy" means copy the screens and rules, not the code
v1 CUSTOMER talks to POS v1's Firebase: table PINs in `pinRegistry`, the menu in `catalogCache/main`, diner orders as kitchen tickets POS v1 reads. Once Lipa runs POS v2, nothing writes or reads those, so a copied v1 app would show a stale menu and its orders would go nowhere (row 523 forbids that mix). v2 already has the screens as a skeleton (apps/customer: join, menu, cart, orders, bill, feedback, account) on fixtures, and the lobby is live on Postgres. So: copy v1's look, flow and rules screen by screen into apps/customer, and give it a real Postgres back end that POS v2 (ERP `/pos`) shares.

## What January needs (in order; each slice merges on its own)
| Slice | What | Lands in |
|---|---|---|
| C1 | Table join: POS v2 table screen issues a table code (6 digits) + QR for an open table; diner enters it or scans; seat limit; cashier can close/renew it. Diner session + participants on Postgres (customer principal already exists in RLS). Old codes purged by a nightly job. | POS (issue), Customer (join), DB |
| C2 | Live menu for the diner: the store's menu, prices (its price list), photos, sold-out, from ERP menu tables. Read-only API. | Customer, ERP data |
| C3 | Diner orders: add-ons and refills from the phone land in POS v2 as a pending ticket; server confirms; billed at confirm (Ian 14 Dec; v1's bill-on-serve not copied). Server re-prices; no double orders on a retry. Refill cooldowns and first-serving rule as ERP business rules. | Customer, POS, ERP settings |
| C4 | Order status + running bill on the phone (no payment from phone); "Call staff" / "Add griller" requests show on POS. | Customer, POS |
| C5 | Feedback: one per PHONE per table visit (Ian 15 Dec: a table can send several reviews, each device only one; keyed on the T-721 participant/device);  1-2 stars alert the manager on POS; 4-5 stars offered the Google review link; ERP feedback report. | Customer, POS alert, ERP report |
| C6 | ERP controls for the app: on/off per store, seat limit, cooldowns, promo banner (v1 flash ads), feedback report. | ERP |
| C8 | Loyalty: copy the v1 members (phone, name, consent, points, reward history) into v2, read-only from v1, AND keep them current through January as a replay kind (Ian 15 Dec: "add the points to replay so our v2 updates as well as points are added to v1 loyalty"): every v1 member, points earn/redeem and reward change lands in v2 with the rest of the replay, wiped and redone with it, so on switch day v2 balances equal v1; member sign-in on the diner app; redeem code applied by the cashier at bill-out on POS v2; points earned on paid bills; rewards and earn rate set in ERP; 3-year inactive delete job. Before C7. | Customer, POS, ERP, DB |
| C7 | Ship: order.shareat.net, the Android app (net.shareat.order), lobby hands over to the table app after seating, Lipa test day with real phones, then the switch per `docs/runbooks/pos-lipa-switch.md` (customer app added to its checklist). | Ops |

## Where v1 CUSTOMER's 13 admin screens go (ERP unless a cashier/server does it with the diner there)
| v1 screen | Goes to | v2 today |
|---|---|---|
| Issue a table code/QR + print slip | POS (in-shift) | missing, C1 |
| Answer "call staff" / griller requests | POS floor (in-shift) | missing, C4 |
| Table codes list / clear / cleanup | ERP + nightly job | missing, C1/C6 |
| Guest feedback | ERP report (+ low-star alert) | missing, C5 |
| Flash ads (promo banner) | ERP | missing, C6 |
| Menu categories | ERP | EXISTS (Menu > Categories); app reads it |
| Diner preview | ERP | drop (ERP menu covers it) |
| Privacy cleanup | nightly job | missing, C1 |
| Staff login / "000000" shortcut | ERP sign-in | exists; shortcut dropped |
| TV ads, games on/off, recipe moderation, ghost hunt, guest photos | ERP, later | missing; off at Lipa (decision C) |

## Customer-facing motion (Ian, 15 Dec 2026)
"add a nice animation to all customer facing ux": every diner screen (join, menu, cart, orders, bill, feedback, banner) gets smooth, short motion: screen and sheet transitions, add-to-cart feedback, status changes, success states. Rules: 150-300 ms, ease-out, transform/opacity only (no layout jank), respects prefers-reduced-motion, never delays a tap. Each C-slice builds its own screens with motion; one shared motion kit in apps/customer (no new dependency unless the app already has one).

## Not in January (proposed)
- Pay from phone, push notifications, reservations (never planned).
- Games (flip-it, recipes, ghost hunt), guest photo sharing, TV ads screen: stay off at Lipa after the switch; revisit after.

## Decisions Ian still owes
- The exact February day, after the Lipa test day.

## Still open from POS v2 (not this plan, but blocks the same day)
Printing check on the real Lipa tablet (T-532 S5) and the camera check; 24h soak on two tablets (runbook).

## Build plan
C1-C3 are the critical path (about 3 weeks). C1 first (it adds the tables). C2 and C6 can run beside C1. C4-C5 after C3. Each slice: spec in plan mode, Sonnet builder (BIBO or local), Sonnet audit, CI, merge, deploy.

## Replay coverage (research 14 Dec, read-only, v1 ERP counted live)
v2 today imports only: POS day totals (day feed + T-707 Grab/Foodpanda), master data (items, suppliers, staff, AR customers), and a journal-level ETL for sales days + expenses (no v2 documents). Everything else in v1 ERP has NO importer: expenses as documents (12,383), supplier payments (89), supplier receipts (2,922), deliveries (939), channel settlements (1,163), AR (1,221 + 782 collections), cash transfers/remittances (907), stock transfers (1,296), inventory/usage ledgers (~48k), counts (54), production (360), wastage (40), attendance (2,822 + breaks 525 + OT 499), salary advances (1,565), cash requests (83), loans (3), recurring expenses (208). NO v2 HOME: staff infractions (166), absentee (15), checklist reports (4,123), oil days (774), manager daily reports (4), v1 activity log history. v1 POS per-receipt detail and v1 CUSTOMER (loyalty, feedback) are in a separate Firebase project (not counted).
Conflicts to rule: bible rows 106/379(3)/ADR-005 ("2027 is year one", no history load), the 1 Jan purge (T-119), row 523 (remove the day feed at go-live), and the 2026-12-31 hard stops (being fixed by T-724).
Full map: scratchpad count2.json / counts.json (14 Dec).

## Replay build track (BOSS, 14 Dec)
- R0 harness: one importer interface per v1 kind (read v1 read-only for a date range -> create the v2 document through the v2 domain as a system actor "v1 replay" -> post as v2 would); `v1_replay_links` (kind, v1 path, v2 table, v2 id, landed|refused, reason, run id); idempotent re-run; "wipe January replay" command; ERP page /replay: per store, per day, per kind: v1 count + amount vs v2 count + amount, green/red, refused list with reasons.
- R1 money: sales days (all v1 fields incl. verify/remit/short-over), expenses as documents, supplier payments, supplier receipts (with proof photos), channel settlements, AR charges + collections, cash transfers/remittances, recurring expense records.
- R2 staff: attendance sessions, breaks, overtime, absences, salary advances, cash requests, loans, payroll.
- R3 stock: deliveries, usage (inventory + meat), counts, production, stock transfers, branch orders, wastage, supplier returns. Compared by counts and quantities; cost will differ by design (v1 periodic vs v2 perpetual).
- R4 new v2 homes: checklist reports, staff infractions, oil days, manager daily reports, v1 activity history (read-only archive view).
- R5 v1 POS receipt detail + v1 CUSTOMER (feedback; loyalty = C8): needs a read-only key for the POS/customer Firebase project (shareat-hub-v2) — Ian action, same as the ERP key.
- Bible rows 106 / 379(3) / ADR-005 / 523 / T-119 purge timing are superseded for this and get new §13 rows.
