# T-721 — Diner app C1: table join (code + QR) on Postgres

Plan: docs/plans/customer-v2-january-plan.md (slice C1). Rulings: BOSS 14 Dec 2026 under Ian's decisions 1-3 (customer app = diners only; POS = shift staff; all control in ERP; copy v1's rules, improve).

## Goal
A diner at an open dine-in table joins that table's session from their phone by typing a 6-character table code or scanning a QR, exactly as in v1, but on v2's Postgres. Nothing of v1's Firebase is used.

## Rules (copied from v1, with the v2 improvements marked NEW)
1. A code is issued only for an OPEN `table_sessions` row with mode `dine_in` (never take-out). (v1: dine-in/package only.)
2. Code: 6 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, unique among LIVE codes of the org. QR (T-805): `{DINER_BASE_URL}/join?t=<the 6-character code><8 characters of signature>`, the signature being the first 40 bits of HMAC-SHA256 over `diner-join-qr2:<code>`, written in the code alphabet, keyed by a new env secret `DINER_JOIN_SECRET` (≥32 chars). `DINER_BASE_URL` is env (a host, not a business value).
3. Life: a code expires at issue + the store's `customer.join_code_hours` (business rule, ERP "Customer app" group, default 2) OR when the session stops being open, whichever first. NEW: closing/voiding the table ends it at once.
4. Re-issue (POS "New code") bumps the session's join `version`, expires the old code, and revokes every participant (they must re-join). The old slip's QR carries the old code, which is no longer live, so it answers "ended" (T-805).
5. Seat limit = the session's billed heads (`billedHeads`, greatest of cashier/server heads). A device re-joining keeps its slot. A full table is refused: "This table is full. Ask your server."
6. A participant = one device (HMAC of a device cookie). Diners have no person row.
7. Wrong-code limits (security constants in ONE file, not business values): 40 wrong tries per 10 min per IP (/64 for IPv6), 30 per 10 min per code value. Only wrong codes count.
8. NEW: the store's `customer.app_enabled` (business rule per store, default false) must be on, AND `pos_stores.mode` must be test or live; otherwise join refuses "Ordering from your phone isn't on at this store."
9. Purge (NEW, privacy): 24 h after a session closes, participant device hashes and IP data are nulled (extend the lobby purge job; rows kept for counts).

## Data (migration 0323, hand-authored per ADR-012)
- `diner_join_codes`: id uuidv7, org_id, store_id, session_id → table_sessions, code text, version int, issued_by person, issued_on_pairing_id null, issued_at, expires_at, ended_at null, end_reason (reissued|session_closed|expired|cleared). Partial unique (org_id, code) where ended_at is null; one live code per session.
- `diner_participants`: id uuidv7, org_id, store_id, session_id, join_version, device_hash text null, ip_hash null, joined_at, revoked_at null, purged_at null. Unique (session_id, device_hash) where revoked_at is null.
- `table_sessions` gets nothing new; version lives on the code row (max version per session).
- New DB role `shareat_diner` like `shareat_lobby` (0225): SELECT on stores, pos_stores (mode only via a view if needed), table_sessions (id, store_id, stand_id, status, heads), pos_stands (label), diner_join_codes; INSERT/UPDATE on diner_participants. No other grants. `withDinerPrincipal(orgId, fn)` beside `withLobbyPrincipal`.
- Classify both tables (cutover classification + RLS registry; org RLS + FORCE like neighbours); same-org FKs.
- Business rules: `customer.app_enabled` (per store, boolean, default false), `customer.join_code_hours` (int 1-12, default 2), group "Customer app", audited setters, plain labels/help. Seed-pin tests: follow how `daily_review.*` was handled (reader fallback, no seed) or seed, whichever the registry pattern requires.

## Where each part lives
- POS (apps/erp/src/app/pos, cashier/server shift action, capability `record_sale`): on an open dine-in table, a "Table code" button shows code + QR + expiry, with "Print slip" (thermal, via the existing pos-print path; slip = store name, table label, code, QR, "Scan to order", expiry time) and "New code" (re-issue, confirm dialog). Domain: `issueDinerJoinCode`, `reissueDinerJoinCode` in packages/domain (authorize first, audit `diner_join.issued` / `diner_join.reissued`).
- Lobby hand-off (fixes DEF-1019 / W-07): when a lobby entry is seated to a dine-in session and the store's app is on, its `handoff_url` = that session's QR join URL (instead of null).
- Customer (apps/customer): `/` PIN pad and `/join?t=` call new route handlers `/api/diner/join-code`, `/api/diner/join-qr` (pattern of src/server/lobby: device cookie `diner_dev` Path=/api/diner HttpOnly Secure SameSite=Lax 32 random bytes, server stores only the HMAC; `x-real-ip` only; LOBBY-style 503 when env missing). Success sets a signed session cookie `diner_sess` (session id, participant id, version, expiry) and goes to /menu. Every later diner call re-checks: participant not revoked, version current, session open, code not ended.
- The `CustomerData` real implementation gets `joinByPin` and `joinByQr`; the other methods stay on fixtures until C2/C3.
- NEW production guard (fixes DEF-1026 / W-14): in production the fixture provider is never used; a screen with no real data shows "Not available yet" instead of made-up prices.
- ERP: the two business rules appear in Settings > Business rules "Customer app". (Code list/clear page is C6, not here.)

## Plain refusals (all user-facing text)
Wrong code: "That code doesn't match an open table. Check the slip or ask your server." Expired/ended: "This table's code has ended. Ask your server for a new slip." Too many tries: "Too many tries. Wait a few minutes, then try again." Full: rule 5. Off: rule 8.

## Tests (each must fail if its rule is removed)
Issue refused for take-out / paid / voided / app off / POS mode off; code format + uniqueness among live codes; expiry at hours and at session close; re-issue revokes participants and the old QR; seat limit = billed heads, re-join keeps slot, full refused; wrong-try limits per IP and per code (only wrong tries count); diner role cannot read table_session_lines or any other table (RLS/grant test); purge nulls device/IP 24 h after close; lobby hand-off URL set; production guard never returns fixture data; capability: a person without record_sale cannot issue. Migration/RLS/classification guards; t398 FK census; seed pins; audit catalogue ceilings (t402-s1b, t453); t440 live-check + t440-s9 auth-first; spacing/touch/form-grid censuses.

## Bible
§13 next free row, 6 pipes, `npm run toc`.
