# T-778 — The website on v2, with online orders for Lipa

Owner: BOSS (planner draft, 23 Dec 2026). Auditor: AUDIT (Sonnet; money, auth and schema slices always). Builder: Antigravity (outside AI, cold start; BOSS audits and merges). Migration numbers: BOSS reserves one per migration slice (none reserved yet; work orders say "number from BOSS"). Plan only; no code written.

> **BOSS rulings, 23 Dec 2026. These win over the text below.**
> 1. **The site stays on its present hosting until the last store leaves v1.** No DNS move, no droplet hosting, no switch on Lipa's day: slice 10 is LATER. The copied site keeps the hosting part of `firebase.json` (redirects, headers, `/api/*` rewrites to the v1 functions), so v1 branches work exactly as today, same origin, with App Check.
> 2. **v2 calls go to `https://order.shareat.net/api/site/*`** (the customer app), with cross-origin access allowed only for the site addresses named in the env `SITE_ALLOWED_ORIGINS`. Ian publishes the site himself, as today; the undo is the hosting's own previous version.
> 3. **Delivery is on for Lipa**: Ian said cash on delivery. Ian, 23 Dec: a flat fee of 50 pesos for now, typed on the settings screen, never in code. The fee is needed to switch delivery on. **Radius and minimum order are optional: empty means no limit**, and staff may reject an order that is too far.
> 4. This repo is PUBLIC. Not copied: the old site's `PROJECT-BIBLE.md`, `BRAND_BRIEF.md`, plans, progress files and the raw `assets/` folder (84 MB) unless the build needs a file from it.
> 5. Migration numbers: slice 1 = **0360**.

Verdict: BUILD IT, in slices. Online orders are tiny (see 2); the real job is that the site must keep working when Lipa leaves v1, so most slices rewire, few build.

## Ian's rulings, 23 Dec 2026 (verbatim)
1. "Online order yes paymongo no manual payment cod for now" (the diner app is web only: "dinners use iphone too ... no apk").
2. "We are not doing new website we are copying the existing one and just wiring it to our backend all functions retain".
3. "the online shop ... will now check for online toggle on and online price set from erp menu page now. Only ala carte menu needs this packages refills flvors dont need online order functions".
4. Lipa first (1 Feb 2027); Malvar and Davao stay on v1 that day. Rows 79, 81 (website is in the monorepo), 469 (online settings designed with customer/website v2), 523 (no ERP v2 beside POS v1), 280 (off Firebase) bind this.

## 1. v1, read as requirements (Website repo, POS repo; ERP-rebuild and CUSTOMER searched: no shop code)
Stale docs warning: ONLINE-ORDERING-PLAN.md and PAYMONGO-GOLIVE.md predate the code. `placeOrder` (functions/index.js:2032) takes only `wallet|cod`; PayMongo is dead code (webhook :2620 only; PROJECT-BIBLE "PayMongo is gone from the storefront order path").
Flow: diner (no account) picks a branch (GPS, `getStorefrontStores` :1904, open-now only) -> menu from `getStorefrontCatalog` :1846 (a snapshot POS publishes to `storefrontCatalog/main`; price authority) -> cart in localStorage -> phone or email code (`sendOtp` :1929, `verifyOtp` :1989, 6 digits, 5 min, 5 tries, SMS only Globe/DITO else email) -> `placeOrder`: server re-prices every line and modifier, checks hours, delivery radius (haversine vs `deliveryRadiusKm`), min order, flat `deliveryFee`; writes `stores/{id}/onlineOrders` with `publicToken`; upserts `customers/{phone}` (66 customers, Aug); email + SMS "order placed".
- Pay: `cod` = pay at handover (pickup included). `wallet` = customer sends GCash/Maya to the shown QR/number; order waits `pending_payment`. No proof upload by the customer. Staff check the wallet app (never a screenshot) and press confirm-payment ("I checked the app"; POS route.ts op `confirm-payment`), which moves it to `pending`. Unpaid wallet orders expire after 30 min (`expireStalePendingPayments` :2711, still dry-run).
- States (POS route.ts NEXT_STATES): pending_payment, pending -> accepted -> preparing -> ready -> ready_for_pickup / out_for_delivery -> completed; cancelled / rejected need a reason; expired can reopen.
- Kitchen: on `accepted` the POS writes one kitchen ticket per line to that item's station (design 2026-08-10); order status and ticket status are independent.
- Sale: on `completed` the POS mints a receipt (`sessionMode: alacarte`, `source: online`); a prepaid order cannot complete unless payment is confirmed; COD completion records the cash. Cancel after money: v1 has NO refund state (audit 2026-11-24 item 4).
- Customer sees: order page polls every 6 s, order-bound chat (token), status SMS/email (accepted, ready_for_pickup, out_for_delivery, cancelled, rejected). History = `getCustomerOrders` :2423 by phone, 30-day session token.
- Staff settings (POS, per store): open mode Auto/Open/Closed, pickup/delivery on, fee, min order, prep ETA (plus busy bonus), service note, radius, the flagged wallet QR.
Rest of the site (inventory for the copy) is table A in section 4.

## 2. The goal, and whether the stated reason holds
Goal: a diner orders Lipa food from shareat.net, the shop charges the price the store set for online, the order reaches the kitchen without anyone relaying it, and the money is booked once. Own-channel margin and customer ownership are the business case (plan doc 5 Aug).
Numbers: POS count "3 online orders all-time" (pos-v2-design.md, Nov); Website PROGRESS (25 Sep) says 0 orders and the shop deliberately closed; 66 customers. So volume is near zero: keep the order path minimal and boring. The stated reason holds only partly: orders are a small part; the site's menu prices, reservations, chat and branch pages also read Lipa's v1 hub, which stops being true on 1 Feb. UNVERIFIED: whether the public /shop is open today (build flag `PUBLIC_SHOP_ENABLED` is in a .env I may not read).
Live counts to take before building (read-only, BOSS or Ian): onlineOrders per store, per month, by wallet/cod, pickup/delivery, status; set_reservation orders (Christmas); website reservations per month per store; chat threads and AI replies per month; OTP sends per day by SMS vs email; which stores have `acceptsOnlineOrders` / `acceptsReservations` / `acceptsWebsiteChat` true; Lipa products with `showOnStorefront`; whether grill-at-home / "Sharing Set" (P1,111-5,555) goods are a la carte in v2.

## 3. What v2 already has, and what is missing
Reuse:
- ONE menu projection: `loadStoreMenu` (packages/domain/src/menu/load-store-menu.ts:11) with `channels.online` per variant and option value (project.ts:190, :255); online price rule and batch (online-price-batch.ts, online-price-rule.ts); ERP controls `OnlinePriceCell` / "Not online" (apps/erp/src/app/menu/ItemControls.tsx:50-70). Item types `a_la_carte|package|refill` (db/schema/menu.ts:45); channels `store|online` (:54). Sold out today: pos/sold-out.ts (a fact about the day, not stock). Photos: `menu_item_photos` (T-722). Required-choice rule: `missingRequiredChoice` (order.ts:792).
- Sale path: `openStand` (order.ts:322, mode `take_out`, no stand) -> `addLines` (:369) -> kitchen station tickets -> `completeSale` (sale.ts:204) from the tablet outbox (`session.opened`, `sale.completed`, inbox.ts:126). Tenders are `cash|wallet` (db/schema/pos-v1.ts:49). Charges (pos/charges.ts, T-627/T-776) carry a delivery fee. `voidUnpaidSession` for cancels. Refund path exists (pos/refund.ts).
- Staging pattern: T-723 `diner_order_requests` (request, staff Confirm calls `addLines`, server re-prices). Deposit pattern for money held before a sale: T-628 (pos_reservation_deposits, 2170, applied in `completeSale`) — look up docs/POSTING-PATTERNS.md; do not decide a posting.
- Public guard (apps/customer): in-memory fixed-window limiter by address bucket (`server/lobby/rate-limit.ts`, IPv6 as /64, address ONLY from `x-real-ip` set by Caddy: docs/ops/provision.sh:168-185), capped JSON bodies (`server/lobby/http.ts`, 16 KB), browser-safety headers (T-756), per-phone limits (T-757). Cookie-free public routes are new there; the lobby ones use a cookie.
- Per-store switch: `pos_stores` mode off/test/live with `live_from` (pos/store-mode.ts); "Last day on v1" (pos/v1-last-day.ts, T-724).
Missing (S/M/L = days of builder work): public order tables and API (L); POS Online tab (L); online price on a take-out session (M, money): `addLines` prices on `channels.store` only (order.ts:108, :127, :133); wallet-confirm guard in `completeSale` (S, money); ERP "Online ordering" settings (M); public menu/packages/quote read API (M); website copy builds in the workspace (M); rewiring (L); hosting and CI (M); reservations from the site (M); chat (L, with AI L); SMS/email sender (M); OTP native in v2 (M); Meta CAPI (S).
Read-by-others check: nothing but the ERP menu screens and the projection reads the `online` channel (grep apps + packages/domain/src, no hits in POS or delivery-app code). Bible row 555 ("online prices are for delivery apps") needs one new row, written by the Opus planner, not a builder: the web shop now charges the same online price.

## 4. The site on v2
### A. Inventory: every function of the site, today (v1) and in v2
"Unchanged" = touches no v1 data. Everything else is "rewire" or "missing". Evidence is in the Website repo unless stated.
| # | Function | Reads / writes in v1 today | v2 today | Size | 1 Feb? |
|---|---|---|---|---|---|
| 1 | Static pages: home, about, services, promos, events, branches, privacy, grill-at-home, christmas, 404, sitemap, SEO, GA, Meta pixel, season layer | Astro content (src/content, src/data), no backend | n/a | copy only | Unchanged; needed |
| 2 | /menu price table | build time `scripts/fetch-store-packages.mjs` reads hub `storePackages` for 3 branches with hard-coded v1 store ids; `src/lib/live-prices.ts` lays it over `menu.ts` | `loadStoreMenu` has package prices; no public read | M | Needed (stale Lipa prices, row 383) |
| 3 | Branch list/open badge (hours) | static `branches` content; open-now is client-side | n/a | none | Unchanged |
| 4 | Table reservations /reserve | `getReservationLocations` :400, `createReservation` :498 -> `stores/{id}/reservations`, 5 per 10 min per IP, Meta CAPI | `pos_reservations` + `createReservation` for staff (T-628); no public path | M | Can follow; until then Lipa shows "call the branch" (see C) |
| 5 | Christmas set reservations | `reserveSet` :2307 -> `onlineOrders` kind set_reservation, 50% deposit, cron releases to kitchen; config in functions/set-reservation.js, closes 24 Dec | none | copy only | Not needed: promo ends 24 Dec; copied but switched off by its own end dates |
| 6 | Shop: stores, menu, cart, checkout, order page, history | functions listed in section 1 | menu projection; no orders | L | NEEDED (this task) |
| 7 | Phone/email code (OTP) | `sendOtp`/`verifyOtp` use only the site's own Firebase project (`otpCodes`, secrets OTP_PEPPER, Semaphore, UniSMS, Resend); they sign the 15 min checkout token with CHECKOUT_TOKEN_SECRET | none | none for now | UNCHANGED: keep calling the v1 functions; v2 only verifies the signed token (shared secret seam, see D slice 4). Native v2 OTP can follow |
| 8 | Order messages (placed, status) | Resend, Semaphore (`notifyOrderPlaced` :1791, POS `notify-customer.ts`) | no SMS/email sender in v2 (grep) | M | Can follow; day one = order page status plus branch phone |
| 9 | Order chat (customer <-> cashier), site chat widget, contact capture | `chatResolveForOrder` :954, `chatSend` :1035, `chatContact` :1209, `chatPoll` :1280, `getChatLocations` :721; cashier inbox in POS v1 | none | L | Can follow; hidden for v2 stores |
| 10 | AI chat answers (Claude Haiku) + learning scan, weekly review, log purge | `functions/ai/*`, schedules :2797, :2821, :2843, config `aiChat/config` (off by default) | v2 has an AI hub (packages/domain/src/ai) | L | Can follow |
| 11 | Hidden admin pages /admin (reservation locations) and /admin/ai | browser talks to the site's own Firebase (Auth allow-list, Firestore) | n/a | S | Unchanged while v1 stores exist; /admin retired when stores move (v2 flags live in ERP) |
| 12 | Meta CAPI on order and reservation | `sendMetaCapiSchedule` (hashed phone) | none | S | Can follow, off by a setting |
| 13 | Abandoned-payment sweep | `expireStalePendingPayments` | needed in v2 | S | Needed (inside slice 4/5, 30 min is a setting) |
| 14 | Build scripts: optimize-images, audit-pages, sync-ai-data | local | n/a | none | Unchanged |
| 15 | App Check (reCAPTCHA) on writes | `appCheckOk` | replaced for v2 by token + limits (section 6) | S | Kept only for v1 stores |
| 16 | PayMongo webhook | dead | none | none | Copied code stays, OFF by a setting; webhook not rewired |
Not copied: `.env`, `functions/.env`, any key file, `q_*.json`, `dist`, `node_modules`, `deploy-log.txt`, git history, `.claude`, `price-preview`, `functions/` (v1 keeps serving v1 stores from its deployed copy). Discovery 11 records live secrets in the root `.env`: the builder must never open or copy it; BOSS rotates them.

### B. The thinnest rewire
- ONE public API `/api/site/*` in the existing customer app (apps/customer, port 9010, already behind Caddy; apps may not import each other, so the Astro app calls it over HTTP). Domain logic in a new `packages/domain/src/site/`. Routes: `stores`, `menu` (shop list), `packages` (price feed for /menu), `quote`, `order`, `order-status`, `my-orders`. Same JSON shapes as v1's functions wherever the page already reads them, so page code changes little.
- The copied site gets ONE client file `src/lib/site-api.ts` replacing the `/api/*` calls: it asks "which backend serves this branch?" and sends the call there. v2 -> `/api/site/...` same origin (no CORS). v1 -> the deployed v1 function URL, with App Check as today. The Firebase client loads lazily only when a v1 branch is used.
- Shop items = the store's `a_la_carte` items with a live, unwithdrawn `online` offer (price = that offer; option values need an online offer too). Never packages, refills or flavour lists. Item with a required option group (v1 example: Dip, required) stays only if at least one of its values is online-offered, else hidden; the server enforces min/max again (`missingRequiredChoice`). Sold out today = shown greyed and refused at order. Out of stock: v2 has no stock-on-hand fact on the menu (sold-out is the only switch): UNVERIFIED that an inventory-driven block exists; v1's availability control was the open/closed switch only. No second catalogue, no publish step.
- Hosting: CI builds `apps/website` (static Astro) and uploads the finished artifact; the droplet only receives files (rule 11: no build on the box). Caddy serves `shareat.net` files and proxies `/api/site/*` to 9010 with `header_up X-Real-IP {remote_host}` (provision.sh pattern). January: test on `site.shareat.net` (own certificate). Switch day: DNS for shareat.net and www moves from Firebase Hosting to the droplet (TTL lowered a week before); Firebase Hosting stays up as the rollback until Malvar and Davao have switched. Caddy cannot get a certificate until DNS points here: first load after the flip can be slow; rehearse on the test name.

### C. One site, two backends on 1 Feb
Rule: each branch asks `GET /api/site/stores`, which lists branches whose store is POS-live in v2 (`pos_stores.mode = live` and `live_from <= today`) with their store code, and online/reservation flags from v2 settings. A branch in that list uses v2; a branch not in it uses the v1 function list. No new setting and no deploy: Malvar and Davao flip the day their POS goes live. Branch content gets one added field (the v2 store code) next to the v1 `storeId` it already has. v2 never reads the v1 hub (row 523); the browser merges two lists.
- Lipa open v1 orders on switch night: runbook line for BOSS: Lipa's v1 `acceptsOnlineOrders` is turned off the day before; staff complete or cancel every open v1 online order before the v1 cut-off. Old order links (`/shop/order?orderId&token&storeId`) keep working: a v1 store id in the link sends the call to v1 functions, as long as v1 stays up (Firebase project cannot close until the clock and the last v1 store move; row 280).
- Accounts: there are none to move. Identity is phone/email plus a code, a 15 min token or a 30 day "save my info" token held in the browser. Those tokens keep working because the same signing secret is shared (v1 OTP stays). `my-orders` shows v2 orders from v2 and v1 orders from v1, merged in the page. `customers/{phone}` (name, phone, email; loyalty fields are C8's) is not copied by this task; v2 keeps its own order contact rows.

### D. Slices (each shippable alone; work orders in 778-wo-N.md; order below is merge order; two slices never edit one file)
| # | Slice | Size | Risk | After | 1 Feb? |
|---|---|---|---|---|---|
| 1 | DB: `site_orders` (+ lines, token use, RLS, classification) and `table_sessions.price_channel` | S | high (schema) | - | needed |
| 2 | POS: price a take-out session on the online channel; refuse a sale of an unconfirmed wallet order | S | high (money) | 1 | needed |
| 3 | Site read API: stores, menu, packages, quote; online settings keys | M | med | 1 | needed |
| 4 | Site order API: place order (token, limits, re-price), status, my-orders, expiry sweep | M | high (public input) | 2, 3 | needed |
| 5 | Staff actions: accept (opens take-out + lines + fee), reject/cancel, confirm wallet payment, ready, handed over | M | high (money) | 4 | needed |
| 6 | ERP: "Online ordering" settings, and remove "Online price" from Packages/refills/flavours | M | med | 3 | needed |
| 7 | POS: Online tab on the till (queue, Accept, payment confirm, hand over) | M | med | 5 | needed |
| 8 | apps/website: the copy, building in CI, nothing rewired | M | low | - (merge first, lockfile) | needed |
| 9 | Rewire: site-api.ts, shop pages, /menu feed, per-branch backend, "call the branch" for reservations and chat on v2 branches | L | med | 3, 4, 8 | needed |
| 10 | Hosting: CI artifact, Caddy block, rehearsal runbook, DNS day plan | M | med | 8 | needed |
| 11 | Reservations from the site into `pos_reservations` | M | med | 9 | can follow |
| 12 | SMS/email sender + order messages; native OTP | M+M | med | 9 | can follow (SMS needs telco sender-ID registration, weeks) |
| 13 | Chat and AI chat for v2 | L+L | med | 12 | can follow |
| 14 | Meta CAPI for v2, `/admin` retirement, PayMongo setting off by default | S each | low | 9 | can follow |
Honest sizing: slices 1-7 are the order feature; 8-10 are the site move. Slice 9 is the long pole.
Merge order (no two open slices share a file): 8, then 1; then 2 and 3 together; then 4; then 5 and 6 together; then 7; 9 after 4 and 8; 10 after 8 and after 9's CI edit. Slice 8 and 10 both touch the CI workflow and 8 and 9 both touch apps/website, so those never overlap. Slices 1 and 5 add to the same repo file only in separate steps; BOSS hands out one at a time if in doubt. UNVERIFIED: that one outside builder can finish 10 slices by 1 Feb alongside the January replay: this is the biggest risk.

## 5. The money path (day one)
1. Place: server re-prices from the online channel, delivery fee from the store's settings, never the page. Status `placed` (COD) or `awaiting_payment` (wallet, with the store's wallet name, number and QR from ERP settings).
2. Staff Accept on the till (online-only call, like T-723 Confirm; right `record_sale` at that store, no stricter): opens a `take_out` session whose id is the order id, adds the lines through `addLines` at online prices (slice 2), adds the delivery fee as an existing store charge, routes tickets to the stations. Idempotent on the order id.
3. Wallet: staff tick "I checked the wallet app", type the reference; stored with who and when; unticking needs a reason (v1 had it). COD: nothing recorded until handover.
4. Handover: the cashier takes payment on the normal Pay screen (`completeSale`, cash for COD, wallet tender with the reference for wallet). `completeSale` refuses a session linked to an unconfirmed wallet order. ONE sale path; no second one; offline tablets sell exactly as today (Accept and Confirm need the internet; Pay does not).
5. Cancel or reject before payment: `voidUnpaidSession` + reason. Cancel after money was confirmed: refused; complete the sale and refund on the existing refund path (manager PIN). No new posting; money confirmed but never sold stays out of the books until the sale, as in v1.
UNVERIFIED (builder must check and report, not decide): whether Z close tolerates an open take-out session overnight; whether `completeSale` accepts a session opened server-side from another pairing offline.

## 6. Abuse, personal data, permissions, settings
- Abuse (public form): token from OTP required (signature, expiry, single use: unique token id on the order); per-address limit via the lobby limiter (e.g. 5 orders per 10 min), per-phone limit (open unpaid orders), per-store cap on unpaid wallet orders; 16 KB body, max lines and qty; refuse while the store is closed; honest 429 sentence; no cookie required. All numbers are ERP settings with the stated defaults. UNVERIFIED: v1 SMS code only reaches Globe/DITO numbers; others use email.
- Personal data: name, phone, email, address, map pin, notes live only on the order and the contact row; the address is shown only to staff of that store. Retention setting (default 90 days after the order ends): a nightly job blanks the personal fields, keeps totals. The privacy page text must say this. Hashed phone to Meta only when the CAPI setting is on.
- Permissions: staff acts use `record_sale` at the store (refusal test: person without it, person at another store, diner/anonymous). Settings screen uses a new capability `manage_online_ordering` (admin/manager default; matrix entry; refusal test; audit). No client-side-only gate.
- No hard-coded business settings: open mode, pickup/delivery on, fee, radius, minimum, prep minutes, wallet name/number/QR, unpaid expiry (default 30 min), retention, limits, PayMongo switch (off) each have a DB value, an ERP field, a capability and an audit row.

## 7. Not in this task, on purpose
PayMongo/cards (ruled out; code stays, off by a setting); rider app, rider assignment, distance-priced delivery, OSRM (v1 plan phases 1-2); loyalty on orders (C8); scheduled orders, vouchers; order amendments; push notifications (row 280); new website design (ruled out); closing the Firebase project; photos shoot; the v1 `customers/{phone}` copy; bible edits (planner only; rows needed: online price also feeds the web shop (row 555), site hosted on the droplet, per-branch backend rule).

## 8. Needs Ian (five; all real business choices)
1. Lipa's wallet account name, number and QR, and a phone number to show customers (v1 still ships `09XXXXXXXXX`). Recommend: give them before 25 Jan so the screen is filled before the test day.
2. Does only Lipa take online orders until Malvar and Davao switch? Recommend yes (Lipa first); the others show "ordering soon".
3. Delivery at Lipa on 1 Feb: yes or no, and the fee, radius and minimum. Recommend pickup on day one, delivery on only when you name the three numbers (v1 never had a radius set).
4. Order texts by SMS on day one? Recommend no: on-page status plus phone; start SMS when the telco sender name is registered (needs SEC/DTI, BIR, Mayor's permit; v1's longest wait).
5. Keep customers' contact details on finished orders 90 days? Recommend yes, changeable on the settings screen.

## 9. Tests, red first (each with the mutation that must turn it red)
| Test | Mutant |
|---|---|
| Shop list returns only `a_la_carte` items with a live online offer; packages, refills, withdrawn and store-only items absent | drop the item-type filter / read store channel |
| Order total uses the online price and the server's fee; a page-sent price is ignored | trust the page price |
| Take-out session priced online; a store session still prices on store (slice 2) | `price_channel` ignored |
| `completeSale` refuses an unconfirmed wallet order; accepts COD; accepts after confirm | remove the guard |
| Accept twice = one session, one set of lines; Accept of a closed/cancelled order refused | non-idempotent insert |
| Cancel after confirmed payment refused | allow the void |
| Place order: no token, expired token, reused token, token for another phone each refused; 6th order from one address in 10 min refused (429) | skip the limiter / reuse allowed |
| Closed store, delivery outside radius, below minimum, item sold out today, required group missing: each refused with a plain sentence | any one check removed |
| Capability refusals: no `record_sale`, wrong store, anonymous on each staff op; no `manage_online_ordering` on settings | check moved client-side |
| RLS: a diner/anonymous role cannot read `site_orders`; staff of store A cannot read store B | policy widened |
| Retention job blanks personal fields, keeps totals; idempotent | job skips address |
| Backend choice: a POS-live store uses v2, others v1; flips with `live_from` and needs no deploy | hard-coded branch list |
| Website: copy builds; no `.env`, key or `functions/` in the tree; PayMongo path unreachable with the setting off | secret file present |
| Button labels 1-2 words, no arrows (existing guards) | long label |

## Still without a work order
- The nightly job that blanks the contact details of finished orders after `online.retention_days` days (name, phone, email, address, notes, map pin, wallet reference). Needed before the first real order; small; after WO-5.
