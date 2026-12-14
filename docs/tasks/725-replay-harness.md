# T-725 — Replay R0: the v1 → v2 replay harness and the match page

Plan: docs/plans/customer-v2-january-plan.md (decisions 7-10, "Replay build track" R0). Ian, 14 Dec 2026: in January every store keeps using v1; ALL v1 records (incl. logs) are replayed into the LIVE v2 to prove every record has a home and a proper form; wipe and replay as often as needed until the last week of January; February resumes on v2.

R0 builds the frame only, plus ONE real kind end to end (sales days) to prove it. R1-R5 add kinds.

## Rules
1. Read-only on v1, always. v1 is read with the existing read-only key (`V1_ERP_FIRESTORE_KEY_PATH`, T-707 reader pattern: `.get()` only, key never logged). Never write to v1.
2. Every v1 record of a replayed kind ends in exactly ONE state: `landed` (a v2 document was made, its id kept) or `refused` (a plain reason: no v2 home, bad data, missing master link…). No third state; a crash mid-record leaves no half state (one transaction per record).
3. Replay creates v2 documents THROUGH THE V2 DOMAIN functions (the same ones the screens use), as a system actor "v1 replay" (a dedicated principal/person row, flagged so screens show "From v1 replay"; the actor is identified by the id stored in `v1_replay_settings.actor_person_id`, NEVER by display name, and every run or wipe is refused while that person has any live credential, PIN or session, or is not active), so every v2 rule, posting and audit applies. Where a v2 domain function refuses, that is a `refused` with the domain's sentence — never bypassed. If the domain needs a small "replay" allowance (e.g. a past date inside an open period, the v1 author's name kept as text), add it explicitly, audited, only for the replay actor.
4. Idempotent: re-running a day replays only records not yet landed (keyed by kind + v1 document path + v1 content hash). A v1 record whose content changed since it landed is reported `changed in v1` (red) — not silently re-landed.
5. Wipe: an admin-only command removes everything the replay created for a date range (in reverse dependency order, through domain voids/deletes where they exist, else direct delete of replay-created rows only, identified by the link table) and clears its links. It refuses to touch any row not created by the replay.
6. Per-store scope: a store is replayed only for business dates on or before its "Last day on v1" (T-724) when that is set; null = replay continues.

## Data (migration, next free number)
- `v1_replay_runs`: id, org_id, started_by, started_at, finished_at, kinds text[], store_ids uuid[], date_from, date_to, mode (replay|wipe), status, counts jsonb.
- `v1_replay_links`: id, org_id, run_id, kind, store_id null, business_date null, v1_path text, v1_hash text, state (landed|refused), v2_table text null, v2_id uuid null, reason text null, v1_amount numeric null (centavos, from v1, for the match report), created_at. Unique (org_id, kind, v1_path).
- Classify both (cutover classification: these are migration-tooling tables — follow how etl_* tables are classified and purged; RLS registry org column); FK exemptions for v2_id (polymorphic) in same-org-fk-exemptions.ts + t398 pins.

## Code
- packages/domain/src/replay/: `ReplayKind` interface {kind, label, listV1(store, dateFrom, dateTo) → v1 docs, v1Amount(doc), v1BusinessDate(doc), land(tx, actor, doc) → {v2Table, v2Id} | refusal, v2Totals(store, date) → {count, amount} for the match}. A registry of kinds. `runReplay`, `wipeReplay`.
- First kind `sales_day` (R0 proof): every v1 `stores/{id}/salesDays/{date}` field → the v2 sales day (figures, tenders, channels, remittance, verify state, short/over, notes). Use the existing POS day-feed import where it already maps a field; anything v1 holds that v2 has no field for is a `refused` with "no v2 home for <field>" (that is the point: find gaps). Map v1 stores/people via v1_master_links and the store links.
- npm script `npm run replay -- --kinds=sales_day --from=YYYY-MM-DD --to=YYYY-MM-DD [--store=…] [--wipe]` (runs on the server like other jobs; never builds).
- ERP page `/replay` (new capability `run_v1_replay`, BUILT AS `run_legacy_replay`: the capability-matrix parser allows no digit in a name, admin/owner only; CAPABILITY-MATRIX + denial test): a table per store × day × kind: v1 count, v1 amount, v2 count, v2 amount, refused count, state green (equal count AND amount to the centavo, zero refused) / red; click → the refused/changed records with reasons and the v1 path. Buttons: "Replay these days" and "Wipe these days" (confirm dialog, audited). Compact table, no arrows.

## Tests
State machine (landed/refused only, one transaction per record); idempotent re-run; changed-in-v1 detection; wipe removes only replay rows and refuses others; store Last-day cut-off; sales_day mapping (each v1 field → v2 field or a named refusal); match math (count + amount, green only when both equal and zero refused); capability denial; the v1 reader is injected (no test touches Firestore). Usual guards (migration/RLS/classification, t398, audit ceilings t402-s1b/t453, t440 guards, t343, domain-actions-have-callers, censuses, toc). Bible §13 next free row.
