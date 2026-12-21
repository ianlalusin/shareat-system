# T-766: one tablet list. Link by QR with approval; each tablet has a POS switch and a Clock switch

**Status (21 Dec 2026):** S1 and S2 shipped, PRs #605 and #606. QR linking was proven on a real tablet by Ian on 21 Dec. **Earlier:** SPEC, waiting for AUDIT's design review. Replaces T-765 (its scanner idea is reused; its bigger token QR is dropped).
Owner's words (Ian, 20 Dec 2026): "on erp i will generate qr and a tablet with installed pos apk will scan it. on erp the new device will be waiting for approval once approved ... the tablet will be a pos automatically." Then: "a table of the tablets, like id, name and 2 toggle pos and clock so any tablet can be dedicated as pos and/or clock terminal."

## Goal
One list of a store's tablets in the ERP (Settings > Tablets). A tablet is linked ONCE, from a laptop, with no typing on the tablet. Each row: No., Name, **POS** switch, **Clock** switch. Any mix is allowed: POS only, Clock only, both, neither. Several tablets per store may have either switch on.

## What exists (origin/main 1cbb5e87d), and is kept
- A linked tablet = a row of `pos_tablet_pairings`, known by an httpOnly cookie whose keyed hash is stored (`packages/auth/src/pos-tablet.ts`). Many live tablets per store; live names unique per store (migration 0310). Rename exists (`renameStoreTablet`). Dead after 30 days unused.
- A clock terminal = a row of `clock_terminals`, known by a Firebase device sign-in with claims `{deviceId, storeId, orgId}` (`packages/domain/src/attendance/terminals.ts`, `firebase/firestore.rules:23-26`). No limit per store. No rename. No link to a pairing row.
- Today's two ways in stay as fallbacks: `/tablet-setup` (a manager signs in on the tablet) and the pasted clock token (Attendance > Terminals).
- The POS app (`apps/pos-shell`, Capacitor 6) loads the live site in a WebView and already declares the CAMERA permission. No new APK is expected.

## Design
### Data (hand-authored migration; next free number on the builder's base; classification.ts + rls/registry.ts)
1. `pos_tablet_pairings` gains `pos_enabled boolean not null default true` and `tablet_no integer not null` (1, 2, 3 per store in link order; unique (store_id, tablet_no); never reused; existing rows numbered by paired_at). This row IS "the tablet"; the table is not renamed.
2. `clock_terminals` gains `pairing_id uuid null`, same-org composite FK to the pairing row, and a partial unique index: one LIVE clock terminal per pairing.
3. New `tablet_link_requests`: id, org_id, store_id, code_digest (keyed hash of the QR secret), created_by, created_at, expires_at, claimed_at, device_digest (keyed hash of the tablet's new cookie secret), match_code (4 digits, not secret), device_note (trimmed user-agent family, 80 chars), decided_at, decided_by, decision (approved / declined / cancelled), pairing_id. Org RLS like its neighbours. Rows older than 7 days are deleted by the existing housekeeping job.

### Linking a tablet
1. ERP, Settings > Tablets, a store's **Add tablet** (capability `pair_pos_tablet` at that store): the server makes a request and the page shows a QR. The QR holds an opaque string `shareat-tablet:<request id>.<32 random bytes, base64url>`: NOT a URL, so a phone camera opens nothing and the secret never rides in an address. It works for 5 minutes (`TABLET_LINK_CODE_SECONDS = 300`), then the page hides it. A new request for the same store by the same person cancels their earlier open one. QR rules from T-765: error level L, 4-module quiet zone, up to `min(480px, 100%)`.
2. Tablet: the "this tablet is not set up" state of `/sign-in` gets **Scan code** (camera, back camera first, **Flip camera**, **Cancel**; `BarcodeDetector` when present, else a bundled JS decoder so it does not depend on the WebView). The scanned string goes to a server action in the request BODY. Shape check first (prefix, uuid, 43 base64url chars); anything else is refused unread.
3. Claim (no session; the code is the proof): digest matches, not expired, not claimed, not decided. FIRST CLAIM WINS, atomically. The server makes a fresh 32-byte device secret, stores its keyed hash on the request, sets it as the tablet cookie (same name and attributes as today's pairing cookie), stores a random 4-digit match code and the device note. The tablet shows "Waiting for approval" and the match code, large, and asks the server every 3 seconds (cookie-authenticated, read-only). No pairing row exists yet, so the cookie opens nothing.
4. ERP: the same panel now shows "A tablet is waiting", the match code and the device note. The manager checks the code against the tablet in their hand, edits the name (pre-filled "Tablet <no>"), sets the two switches (POS on, Clock off by default) and presses **Approve**, or **Decline**. Approve: `authorize(pair_pos_tablet)` at the store (and `provision_clock_terminal` if Clock is on), store row FOR UPDATE, insert the pairing row with `cookie_digest = request.device_digest`, audit `pos_tablet.paired` (via: qr, request id). Approval must come within 10 minutes of the claim (`TABLET_LINK_APPROVE_SECONDS = 600`).
5. The waiting tablet sees "approved" and goes to `/sign-in` (POS on) or `/clock` (Clock only). Declined or timed out: it clears its cookie and says so in one sentence.
The code is single-use, short-lived, never in a URL, a log, storage, history or the clipboard. The match code is what stops a photographed QR from getting someone else's device approved.

### The switches (Settings > Tablets becomes a table on desktop and tablet widths; stacked rows on a phone)
Columns: No. · Name · POS · Clock · Last used · actions (**Edit**: name and printer paper together; **Remove**).
- **POS** (capability `pair_pos_tablet`): off = cashier sign-in on that tablet is refused ("This tablet is not set as a cashier tablet. Ask a manager.") and its open cashier sessions end (`endAllForDevice`). On again: nothing else needed.
- **Clock** (capability `provision_clock_terminal`; the switch is shown disabled with the reason to anyone without it): on = `provisionTerminal` with `pairing_id` and the tablet's name; off = `revokeTerminal` with reason "Switched off in Tablets" (a new switch-on makes a new terminal row). Both audited as today.
- No token is ever shown for a linked tablet. `/clock` on a linked tablet with no device sign-in calls `POST /api/clock/device-token`: authenticated by the tablet cookie (`resolvePosTablet`, a deliberate new entry in the auth door's caller list), same-origin check, finds the pairing's live clock terminal, mints the SAME custom token as today (same uid rule, same claims; rules untouched), the page signs in and calls the existing activate step. No live clock terminal for that tablet: "This tablet is not set as a clock terminal. Ask a manager."
- Rename: `renameStoreTablet` also renames the linked live clock terminal in the same transaction.
- Remove tablet: also revokes its live clock terminal.
- 30-day rule: stamping a clock terminal's `last_seen_at` also stamps its pairing's `last_used_at`, so a clock-only tablet in daily use does not go dead.
- Both switches on: `/sign-in` shows **Clock in** (goes to `/clock`) and `/clock` shows **Cashier sign-in**. One switch on: the tablet opens straight to that screen and the other button is absent. Both off: "This tablet is linked but has no job yet. Ask a manager."
- Old clock terminals with no pairing stay listed in the read-only line under the table, as today.

## Slices
- **S1** link by QR with approval; table with No., Name, POS switch; migration. Done = an unpaired browser profile scans a QR shown by another profile, is approved, signs a cashier in; a declined and an expired request open nothing.
- **S2** Clock switch, the cookie-to-token exchange, rename and remove reaching the clock terminal, the two cross buttons, the 30-day stamp. Based on S1 and on T-761's clock page (after T-761 b).
- Owner's test: Ian links his two tablets by scanning, makes one POS + Clock and one Clock only.

## Tests that must exist (each shown red by removing the line it guards)
A second claim of one code is refused; an expired code; a code of another org; approve without the capability; approve at another store; approve after the window; the claimed cookie opens nothing before approval and nothing after a decline; POS off refuses sign-in and ends sessions; Clock switch without `provision_clock_terminal` refused; `/api/clock/device-token` with no cookie, a revoked pairing, a 30-day-dead pairing, a cross-site origin, a pairing with no clock terminal: all refused; a minted token carries exactly today's claims; rename reaches the terminal; remove revokes it; source guard: the QR secret and the device secret never reach a URL, console, storage or audit payload.

## Not in this task
Deleting the paste path or `/tablet-setup`; a typed short code; kiosk-mode changes in the APK; POS screens.

## Open questions for AUDIT
1. Is the match code enough against a photographed QR, or should the claim also be bound to the store's network?
2. Unauthenticated claim endpoint: which existing limiter (per IP) is the right one, and what number?
3. A pairing that went 30-day dead still has a working Firebase device sign-in for its clock terminal until someone removes it. Acceptable, or must the dead pairing revoke the terminal?
4. `resolvePosTablet`'s caller list grows by one route. Any objection to that route minting a token from a cookie (sameSite lax, httpOnly, POST only)?

## Review conditions (AUDIT, 20 Dec 2026: GO with these; they are binding and win over the text above)
- **Q1 match code.** Showing it on both screens is not enough. (a) Approve requires the manager to TYPE the 4 digits read off the tablet in their hand; the server compares; 3 wrong = the request is cancelled. The ERP panel never displays the code. (b) A second claim of an already-claimed code marks the request **contested**: Approve is disabled and the panel says "Another device tried this code. Make a new one."; the losing tablet says "This code was already used. Ask the manager for a new one." Tests for both.
- **Q2 limiter.** The existing per-IP public limiter, 10 claims a minute per IP, with the T-760 A rule (no x-real-ip header = one shared bucket, never unlimited). Shape refusal comes before any database read. The 3-second poll is cookie-authenticated, does not count against the claim bucket, and returns only waiting / approved / declined.
- **Q3 a 30-day-dead pairing must revoke its clock terminal.** The housekeeping job revokes the live terminal of a dead pairing (reason "Tablet unused 30 days", audited). Test. (S2.)
- **Q4 the cookie-to-token route.** POST only, same-origin check, `Cache-Control: no-store`; uid and claims come from the pairing's linked live terminal row, never from the request; refuse when the pairing is dead or removed or the terminal is revoked; per-pairing limit of 10 an hour; the token is never logged. The auth door's caller list says why this caller mints. (S2.)
- **C1** `pos_enabled` is enforced centrally: `resolvePosTablet` returns it and EVERY POS caller refuses when it is off, not only cashier sign-in. Only the poll and the clock-token route ignore it. Test one POS route that is not sign-in.
- **C2** Approve: the request row FOR UPDATE; it must be claimed, undecided, not contested, same store. A double Approve makes one pairing (test). `cookie_digest` comes only from `request.device_digest` and stays unique.
- **C3** Clock switch on: `provisionTerminal` returns a custom token today; the switch action drops it and never sends it to the page (source guard). (S2.)
- **C4** The QR secret lives only in the server action's result and in page memory; hidden at 5 minutes; never shown again after a reload (a reload = make a new one).
- **NIT** `device_note` is tablet-supplied text: rendered as text only, 80 characters, no links.
