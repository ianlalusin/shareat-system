# T-735 — Nightly "what changed in v1" check for replayed days

Status: SPEC (BOSS, 16 Dec 2026). Plan agreed by Ian with ADVISOR on 16 Dec ("go" on the nightly check; a live v1 watcher was declined). Next-morning notice is accepted. No auto-posting.

## Goal (bible §1.2d)
Every v1 record the replay copies into v2 (T-725/T-726/T-732) is copied once. If staff edit, add or delete a v1 record **after** it was copied, v2 must not silently disagree with v1. By the next morning, the replay page shows a per-store, per-day "needs replay" list for each record:
- added in v1 since the last check;
- edited in v1 since it was copied;
- deleted in v1 after it was copied.

A person then re-runs or corrects through the existing replay path. Lipa's last v1 day is **31 Jan 2027** (Ian, 16 Dec), so this matters most for January 2027.

## What already exists (verified on main, 16 Dec)
- `packages/domain/src/replay/run.ts`: each landed record has a `v1_replay_links` row with `v1_hash`, the canonical content hash of the v1 doc when it was judged (`packages/db/schema/v1-replay.ts:100`). Re-running a replay over a range already flags a hash mismatch as **`changed in v1`** (red on the match page) and lands nothing.
  - **New** v1 docs in a range are judged on a re-run, so they land or are refused.
  - **Deleted** v1 docs are NOT detected today. A link whose v1 doc no longer exists is never looked at.
- The v1 reads go through the `V1Lister` port (`kind.listV1(lister, store, from, to)`), read-only.
- The nightly scheduler is `runJobForOrg` / `listOrgsToRun` in `packages/domain/src/scheduler/`, the pattern the POS day-import job uses (`packages/domain/src/pos/day-import-job.ts`, `trigger: 'cron' | 'manual'`, `scheduler_runs`). It runs in the app on the server: nothing is built there (DEF-238).
- `packages/etl/src/dual-run` (the store-week snapshot) is NOT used here. ADVISOR suggested it, but the replay links already hold a per-record hash, which is a finer and cheaper baseline. No snapshot files need storing.

## Rulings (BOSS)
1. **Baseline = the replay links, not a stored snapshot.** Each night, list v1 for the window and compare against `v1_replay_links`:
   - **added**: a v1 doc with no link;
   - **edited**: the hash differs;
   - **deleted**: a link (landed or refused) whose v1 path is absent from the listing.

   A missed night is covered automatically: the next run compares against the links, not against "last night".
2. **Check only. It lands nothing and posts nothing.**
   - It writes one `v1_drift` row per finding and updates `last_checked_at`; edited findings also set the existing `changed in v1` flag.
   - Landing added docs and fixing edited or deleted ones stays a human step: Replay → run, or wipe and re-run, through the owning domain path.
   - Deleted docs need a decision: void the v2 document or keep it. The check reports it and never voids.
3. **Window:** for each store with a live v1 link, from `max(today − N days, the store's first replayed date)` to `min(yesterday, the store's "Last day on v1")`.
   - N is a business setting, `replay.drift_window_days` (default 42, unit days, range 7–92), with an ERP door per the no-hard-coded rule.
   - Kinds = the replay kinds already landed for that store (`sales_day`, `remittance`, and the T-732 kinds once merged).
   - The check runs for a store until 7 days after its "Last day on v1", catching late edits to the final week, then stops on its own.
4. **Schedule:** nightly at 02:30 Manila through the existing scheduler, using the same run/lock/`scheduler_runs` record as the day-import job.
   - Off by default: `replay.drift_check_enabled` (flag, default false). The admin turns it on.
   - The page gets a manual "Check now" with capability `run_replay`, or whichever capability the replay page already uses.
   - Manual "Check now" is NOT gated by `replay.drift_check_enabled` (BOSS ruling, 16 Dec): a person pressed the button, so it always runs. Only the nightly job honours the switch.
   - Known benign race: a landing that races the listing can give a one-run false "deleted" for that record; it clears itself on the next run.
5. **Where it shows:** a "Changed in v1" panel at the top of the replay match page, filterable by store.
   - Columns: date, kind, v1 record (receipt no. / doc id), change (added / edited / deleted), first seen.
   - Clearing: a finding clears itself when a later check finds the v1 doc matches the link again (re-run or wipe-and-re-run). A person can also dismiss it with a reason; that is audited, and only allowed for `deleted`.
   - The ERP home shows a count badge for `run_replay` holders. No push or SMS (Ian accepted next-morning notice).
6. **Read cost and safety:**
   - S0 measures the Firestore reads of one 42-day window per store, as docs read.
   - If one night exceeds 50,000 reads org-wide, the default window drops to 28 days and the setting's max is lowered; this is recorded in the spec.
   - It uses the read-only v1 key already used by the replay. It never writes to v1.

## Slices
- **S0 (Haiku, read-only):** count the v1 docs per kind per store for the last 42 days with the replay's own lister, reporting reads and wall time. Confirm where `v1_replay_links` records the first replayed date. Report ≤10 lines into this file.
- **S1 (Sonnet):**
  - Migration (next free number at build time, hand-authored per ADR-012): table `v1_drift` with org_id, store_id, kind, v1_path, business_date, change (`added|edited|deleted`), first_seen_at, last_seen_at, cleared_at, cleared_by, clear_reason, unique (org_id, kind, v1_path) where cleared_at is null. RLS and classification are registered like the other replay tables.
  - Two seeds in business_rule_values: `replay.drift_window_days` and `replay.drift_check_enabled`.
  - Domain `checkV1Drift(actor, { storeIds?, today })` reuses `kind.listV1` and the canonical hash from run.ts; do not copy the hash code.
  - Scheduler job `v1-drift-job.ts`.
  - Tests (real Postgres, injected lister):
    - added, edited and deleted are each detected;
    - a missed night is still caught;
    - the window stops at Last day on v1 + 7;
    - nothing is landed, voided or posted (row counts of every replay target table are unchanged);
    - the flag off means no reads;
    - a refused link whose doc was deleted shows as deleted.
- **S2 (Sonnet):**
  - The panel on the replay page and the home badge.
  - "Check now" and dismiss-with-reason, audited, with a capability test for each ✗.
  - The ERP door for the two settings, on the existing business-rules screen.
  - House rules: actionErrorMessage catch, SubmitButton, compact table on desktop with cards on phone, no arrows on buttons.

## Done when
On a scratch DB with an injected v1 lister holding a replayed week:
- editing one receipt, adding one and deleting one in the fake v1, then running the job, shows exactly three findings;
- re-running the replay clears the edited and added findings;
- the deleted finding stays until dismissed with a reason.

The flag is off in production until Ian or an admin turns it on after S0's read count is known.

## Not in scope
- A live, always-on v1 watcher (declined 16 Dec, see the goal).
- Same-hour alerts for specific events such as a voided receipt (a separate ask if Ian wants it).
- Loyalty kinds: these are org-wide and `mutable` (T-734 ruling 13); their own re-sync handles change.

> Needs V1_POS_FIRESTORE_KEY_PATH: read-only (Cloud Datastore Viewer) key for shareat-hub-v2 on the droplet.
