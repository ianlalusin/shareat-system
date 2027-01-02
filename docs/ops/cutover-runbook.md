# Cutover runbook: the v2 clean start (purge and opening, from 1 January 2027), and its rehearsals

> **T-394 S3.** Spec: `docs/tasks/394-purge-and-opening-rehearsal.md` (rulings R1-R13 are cited below as "R#"). Written
> 2026-10-15 against the S1+S2 tooling in the tree and the T-402 S3 audit-log dump on `lane/t402-s3` (NOT yet merged;
> see §0.1). **Durations are `TBD (S4)`** and are filled from the 13 Nov report. Owners are `TBD (t394-q2)` until Ian
> names them. **Updated 23 Dec 2026 for the Lipa-only switch (rows 523, 583) after a full local rehearsal on a made-up database.**
>
> **Signed by Ian:** initials ______ date ______ *(typed by Ian, never by an agent)*

## 0. Read this first

### 0.1 Six rules that have already hurt, or would

| # | Rule | Why |
|---|---|---|
| 1 | **Never build on either droplet (DEF-238).** Production is **`159.223.46.224`** (`erp2.shareat.net`, `shareat-erp`). The old shared box is `159.223.78.207` (ERPNext + POS archive; this project never ran there). No `next build`, no compile, ever. Everything here runs scripts from the finished release or from Ian's PC | A build OOMs a 4 GB box in the middle of the cutover |
| 2 | **Close every psql, Drizzle Studio, DBeaver and pgAdmin window before `verify`.** `verify` reads the app's database role from `pg_stat_activity` and counts *every other session* as "the app". An open admin tool is counted as the app role (a bypass-RLS role makes `app_role` FAIL; a stray session can also make it PASS wrongly). The same open sessions make `start` and `purge` refuse (guard e) | The check proves RLS is on only if the only other sessions are the app's |
| 3 | **`--as-of YYYY-MM-DD` is mandatory with `--apply` and `--rehearse`** (R8, DEF-641). Use the **Manila** business date: `2027-01-01` for the real purge. A dry run may omit it (it then defaults to today's Manila date) | The date decides which tables the purge may touch; the old UTC default was yesterday before 08:00 Manila |
| 4 | **The audit-log dump folder must be locked down, and the purge locks `audit_log`.** `--dump-dir` (or `CUTOVER_DUMP_DIR`) is **required** with `--apply` and `--rehearse` and has no default. The dump holds every audit event (names, actions, ids). Exact ACL commands are in §1.3. While the purge compares `audit_log` to the dump it holds `LOCK TABLE audit_log IN SHARE ROW EXCLUSIVE MODE`: **any writer (the app, `firestore-relay`, any timer) waits or errors**. So the purge runs inside the cutover window with writers off (§3) | A row written after the dump would be erased unrecorded; the purge refuses if the count changed (`dump again, then run the purge`) |
| 5 | **Never run the purge against anything but the database named in the step.** Rehearsal: only `shareat_rehearsal_YYYYMMDD` on the temporary cluster. Production: the production database, typed back with `--confirm-database` | The purge cannot be undone except by restore |
| 6 | **Apply the purge once, and never after the opening is posted.** | The purge now refuses `--rehearse` and `--apply` once any company has a posted opening entry, step C5, or a landed v1 replay record (`packages/db/src/cutover/purge.ts`). There is no flag to override it; the way back is a restore |

✅ **T-402 S3 status.** Merged in release 2026-10-15: `--dump-dir`, the audit-log dump and the `audit_log` lock are in
`scripts/cutover-purge.ts` and `packages/db/src/cutover/purge.ts`, and `cutover:rehearse purge` passes `--dump-dir`
(CUTOVER_DUMP_DIR, else `<REHEARSAL_DIR>/<db>-auditdump`).

### 0.2 Who, and the people rule

Owners are named people, the same on rehearsal day and on the day of the purge (t394-q2 a). **Ian types the purge and the POST.**
No agent signs in for anyone or types a password, PIN or key.

| Role | Does | Name |
|---|---|---|
| Purge operator | Steps P0-P9, the POST (C5) | Ian `TBD (t394-q2)` |
| Opening-figures encoder | C3 money and party figures | `TBD (t394-q2)` |
| Store counters | Stock count per store (C3) | `TBD (t394-q2)`, one per store |
| Checker | `verify` runs, go/no-go tick sheet, evidence folder | `TBD (t394-q2)` |
| Mirror check (DEF-643) | §3.2 step M1 | Ian |
| Who to call | Ian · DigitalOcean support (database cluster) · `TBD` second phone | `TBD` |

### 0.3 The two environments

| | Rehearsal | Production (the clean start) |
|---|---|---|
| Database | `shareat_rehearsal_YYYYMMDD` on a **temporary DO cluster** Ian creates and destroys the same day (R1) | the production database on the production cluster |
| Where commands run | Ian's PC, repo root, `npm run ...` | the box `159.223.46.224`, inside the **release directory** (never `/srv/shareat`, DEF-330), as user `shareat` |
| Tool | `npm run cutover:rehearse` wraps the same `cutover-purge` | `npm run cutover:purge` directly |
| App | `npm run dev` on 9008, sign-in only (§1.2) | `shareat-erp` |
| DB string | `REHEARSAL_DATABASE_URL` (owner role, bypass RLS); the app uses `shareat_app_prod` | purge uses the **admin** string `SYSTEM_DATABASE_URL`; the app keeps its own |

## 1. Preparation (both environments)

### 1.1 Before the day

1. `git` checkout is the merged release; typecheck and CI are green. Do not build on a droplet.
2. T-402 S3 merged (§0.1). Migrations on `main` applied to production; `drizzle.__drizzle_migrations` count equals the journal entry count (ops README "THE CONSEQUENCE THAT WILL BITE").
3. `pg_dump` / `pg_restore` client at major version >= the server (production is 18.x). On the box it is `/usr/lib/postgresql/18/bin` (`PG_BIN_DIR`); on a Windows PC set `PG_BIN_DIR` to the folder that holds `pg_dump.exe`.
4. Every store that will count stock has a default room (`stock_locations.is_default`), every organisation has open fiscal periods (the `start` / `verify` check enforces it; run `npm run fiscal-period-seed` for an organisation that fails).

### 1.2 Rehearsal-only: the copy's app env (R11)

The app on the copy writes only to the copy. The env file the app uses must keep `FIREBASE_PROJECT_ID` and the three `NEXT_PUBLIC_FIREBASE_*` sign-in values, and have these **blank or absent**: `FIREBASE_SERVICE_ACCOUNT_KEY`, `FIREBASE_SERVICE_ACCOUNT_KEY_FILE`, `FIREBASE_STORAGE_BUCKET`, every `POS_API_*`; `SESSION_SECRET` differs from production's; no heartbeat URL. Check it:

```sh
npm run cutover:rehearse -- app-env-check --env-file <path-to-the-app-env-file>
```
Success: `app-env-check: pass (Firebase for sign-in only)`. Failure (exit 2): names the offending variables; blank them and re-run.

⛔ **On the copy: no `/terminal` URL, no device pairing, no PIN sign-in, ever.** The terminal page writes straight to production Firestore with the public config; a test punch would land in production's inbox. `verify` and `report` fail if any `clock_terminals` row changed or any `attendance_punches` row was inserted after `start`.

Give the app its copy `DATABASE_URL` **in the app's own window only**. If `.env.local` or the tool's shell points `DATABASE_URL` at the copy, every rehearsal command refuses (`same host and database as DATABASE_URL`).

### 1.3 The folders (restrictive access). File modes do nothing on Windows

Two folders hold sensitive material: the **audit-log dump** (`--dump-dir`) and, in rehearsals, **`REHEARSAL_DIR`** (journal and full report name people, stores and amounts; it must be outside the repo). The code creates them `0700` and files `0600`, but **on Windows those modes are no-ops, so set the access list yourself, before the run.**

**Windows (Ian's PC, PowerShell)** : only your own account may read or write; inheritance removed:
```powershell
$d = 'C:\shareat-cutover\dump'          # use the same pattern for C:\shareat-cutover\rehearsal
New-Item -ItemType Directory -Force $d | Out-Null
icacls $d /inheritance:r
icacls $d /grant:r "${env:USERNAME}:(OI)(CI)F"
icacls $d                                # must list ONLY your account (and nothing like Users, Everyone, Authenticated Users)
```
Success: the last command lists one line, your account with `(OI)(CI)(F)`. If `BUILTIN\Users` or `Everyone` is still listed, run `icacls $d /remove "Users" "Everyone" "Authenticated Users"` and look again. `SYSTEM` and `Administrators` may remain only if you accept them; the preferred state is your account alone.

**Linux (the box)** : create and lock **before** the run (the code also chmods, but do not rely on it):
```sh
sudo install -d -m 700 -o shareat -g shareat /srv/shareat-shared/cutover-dump
ls -ld /srv/shareat-shared/cutover-dump      # must read drwx------ shareat shareat
```
After the run: `ls -l /srv/shareat-shared/cutover-dump` shows the `.dump` and `.dump.sha256` as `-rw-------`. Copy the folder off the box to the evidence store; never leave the only copy on the box that is being cut over.

Then, in the shell that runs the purge: `CUTOVER_DUMP_DIR=<that folder>` (the rehearsal tool passes it to its purge children as `--dump-dir`; if unset it uses `<REHEARSAL_DIR>/<database>-auditdump`).

## 2. The rehearsal (spec S4/S5; run before the purge)

Run from Ian's PC at the repo root. `<db>` is `shareat_rehearsal_YYYYMMDD`. Every `cutover:rehearse` subcommand needs `--confirm-database <db>`. Exit codes: **0 pass, 1 a check failed (named), 2 refused by a guard.** Time each human step with `mark` (§2.3).

### 2.1 The copy and the environment

| # | Step | Command / action | Success looks like | If not |
|---|---|---|---|---|
| R1 | Create the copy (Ian) | DO panel: **fork** the production cluster (keeps roles; preferred when T-393 is off), or restore the T-393 dump with ops README "Restoring for real" steps 1-5 (grants kept, no `--no-acl`) | A new cluster with a different **host** from production's | A restore with `--no-acl` leaves the app role unprivileged: redo it with grants |
| R2 | Rename the database | from `defaultdb` on the new cluster: `ALTER DATABASE <old name> RENAME TO shareat_rehearsal_YYYYMMDD;` | `\l` lists the new name | Rename fails with "being accessed": close all sessions first |
| R3 | Environment | set in the shell: `REHEARSAL_DATABASE_URL` (owner role, direct port 25060), `REHEARSAL_DIR`, `CUTOVER_DUMP_DIR`, `PG_BIN_DIR`. **Do not** point `DATABASE_URL` at the copy | `echo` shows the three folders; `DATABASE_URL` still names your local DB | A refusal later naming "production database host" or "same host and database" means a URL is wrong: stop |
| R4 | Stop the 9008 app | close the dev server window | no session on the copy | `start`/`purge` refuse with the other session's `application_name`: find and close it |
| R5 | `start` | `npm run cutover:rehearse -- start --confirm-database <db>` | `start: pass (guards, no other session, fiscal periods cover the opening and the seed horizon)` | Exit 2: read the refusal (name pattern, host, typed name, another session, role does not bypass RLS). Exit 1 `fiscal-period coverage is missing`: run `npm run fiscal-period-seed` against the copy for the named organisation, then `start` again |
| R6 | `migrate` (timed) | `npm run cutover:rehearse -- migrate --confirm-database <db>` | `migrate: pass`; child runs `db:migrate` against the copy only | A pre-flight RAISE on real data (e.g. 0194's cross-org check) is the point of the rehearsal: record it, fix in code, re-run from R1 on a fresh copy |
| R7 | `predump` (timed) | `npm run cutover:rehearse -- predump --confirm-database <db>` | `predump: pass (dump and manifest written)`; the dump is under `REHEARSAL_DIR\<db>-predump` | `no manifest`: read the child output (usually `pg_dump` older than the server) |
| R8 | `purge` (timed) | `npm run cutover:rehearse -- purge --by <personId> --confirm-database <db>` | the child `cutover:purge` runs **three times**: dry run, `--rehearse --as-of 2027-01-01`, `--apply --as-of 2027-01-01 --by <id>`; ends `purge: pass (dry run, rehearse, apply; post-conditions hold)` | Child exit 1: read §5 for that child's message. A second session appearing between children makes it refuse (exit 2): close it, then **restore from R1**: a half-run on the copy is not a rehearsal. `--by` takes one person per organisation; for two, pass them comma-separated in the one flag (`--by <id1>,<id2>`). `CUTOVER_PURGE_BY` is not read here, because the tool always passes `--by` |
| R9 | Check the app env | `app-env-check --env-file <file>` (§1.2) | pass | blank the named variables |

> Order used: `start, migrate, predump, purge, app-env-check`. `predump` must precede `purge` (R12). **Do not run `start` again**: it refuses once the journal holds a predump or a purge, because a new journal would lose them.

### 2.2 The opening, in the app, with real people

1. Opening figures must balance (the store's equity figure, 3300, makes 3900 zero; 1110 and 1130 take no party, 1120 and 1140 name their money account). Start the app on the copy: `npm run dev` (port **9008**) with the §1.2 env, from Ian's PC. Each person signs in **with their own credentials, typed by them**.
2. `npm run cutover:rehearse -- mark B3 start --by <id> --confirm-database <db>` ... then the people do the wizard steps; `mark <step> end`.
3. Steps timed: **C3** (opening figures and Lipa's test count; a count typed on the copy never exists in production because `opening_counts` is KEEP), **C3P** (party balances agree with v1's aged lists), **C4** (3900 nets to zero and every register ties), **C5** (trial balance ties, then POST). Mark each `start` and `end`.
4. After C4, **before C5**: `npm run cutover:rehearse -- verify --confirm-database <db>`. Success: `PASS` lines for `fiscal_coverage`, `sequences_reset`, `app_role`, `tie_out`, `terminal_activity`, then `verify: pass`. A `FAIL` prints only a count; the sentences are in the journal file in `REHEARSAL_DIR`. The app must be running and **no other session** (psql, Studio) open (rule 2).
5. Ian POSTs C5. Then `npm run cutover:rehearse -- verify --after-post --confirm-database <db>`. Success: `PASS opening_set`, `c2_c5_recorded`, `freeze`, `tie_out`, `terminal_activity`.
6. Smoke in the app: sales day screen, trial balance, one payroll preview. Mark `smoke start/end`.

### 2.3 Timing a human step

```sh
npm run cutover:rehearse -- mark <STEP> start --by <personId> --confirm-database <db>
npm run cutover:rehearse -- mark <STEP> end   --by <personId> --confirm-database <db>
```
`mark X end` prints the duration in seconds; a step with no end is reported `NOT TIMED`. Step codes: `B3`, `C3`, `C3P`, `C4`, `C5`, `smoke`, `rollback` (1-32 chars, `A-Z a-z 0-9 _ . -`).

### 2.4 Proving rollback, report, destroy

| # | Step | Command | Success | If not |
|---|---|---|---|---|
| R11 | Restore the predump into a **second** database on the temporary cluster (named `shareat_rehearsal_YYYYMMDD`-pattern with a different date digit, so it passes the same guards) | follow ops README "Restoring for real" steps 2-5 with `<REHEARSAL_DIR>\<db>-predump\*.dump` | `pg_restore` exits 0 | missing roles/grants: replay `.roles.sql` first |
| R12 | `rollback-check` (timed `rollback`) | `$env:RESTORED_URL='<url of the second db>'` then `npm run cutover:rehearse -- rollback-check --against RESTORED_URL --confirm-database <db>` | `rollback-check: pass (restored fingerprint equals the dump manifest)` | A named row-count or trial-balance difference: the restore is wrong; **this blocks the clean start**. `--against` that equals the target or fails a guard exits 2 |
| R13 | `report` | `npm run cutover:rehearse -- report --confirm-database <db>` | `report: written`; sanitised file under `docs/reviews/`, full one under `REHEARSAL_DIR` (never committed) | `checks not run: ...` : run the missing `verify` / `verify --after-post` first. `a terminal was touched after start`: **no-go**, find who used `/terminal` |
| R14 | Destroy the copy (Ian) | DO panel: destroy the temporary cluster and the second database; delete `REHEARSAL_DIR` and the dump folder | Ian confirms it is gone; the report records the destroy | The copy holds production PII: it must not outlive the day |
| R15 | Fill durations | copy the report's seconds into the `TBD (S4)` cells below | | |

**Measured 23 Dec 2026 on a made-up local database (not production size):** start 2 s; migrate 1 s (nothing pending); predump 3 s; purge (all three runs) 9 s; restore 9 s; rollback-check 3 s; verify 3 s. The purge alone, with rows in 60 of the purge tables across 338 test companies: dry run 2 s, rehearse 7 s, apply 7 s.

### 2.5 What the purge wipes and what it keeps (all 288 tables are classified)

| Wiped | Kept | Kept, with columns cleared |
|---|---|---|
| ledger and every posting document; sales, expenses, supplier and customer documents; payroll runs, leave, advances; prepaids; stock movements, layers, count sessions; attendance punches and days; POS sessions, receipts, day closes; sign-in sessions and counters, audit log (dumped first), queues; **expense budgets** and **diner banners** | companies, stores, staff, sign-ins, roles, grants, access defaults; chart of accounts; menu, prices, items; rooms; attendance policy; pay, tax and statutory rates; reason lists, business rules; tenders, payment options, charges, discount presets; POS terminals, stands, paired tablets, clock terminals; loyalty; replay links; opening counts and cutover steps | `customers` and `suppliers` (reconciliation anchor), `fixed_assets` (cost and dates: value them again; disposed ones are deleted), `recurring_expenses` (last draft), `stored_files` (link) |

Rows from 1 Jan 2027 also survive in fiscal periods, lobby and POS bridge tables. ⚠️ Expense budgets do not come back by themselves: the reissue job copies an existing budget, and none is left.

### 2.6 Replay practice (T-809): one command, on a copy

It runs the guards, `start`, `migrate`, `predump`, `purge`, opens the missing months, posts a **made-up** opening the day before `--from`, replays every money kind for one store, compares with v1 and replays the first three days again. Run it from Ian's usual checkout; it writes only to the copy and `REHEARSAL_DIR`.

| # | Ian does |
|---|---|
| 1 | Fork the production cluster (DO panel), and rename the database to `shareat_rehearsal_YYYYMMDD` (R1, R2 above) |
| 2 | Make and lock the two folders (§1.3) |
| 3 | In one PowerShell window set `REHEARSAL_DATABASE_URL` (owner role, port 25060), `REHEARSAL_DIR`, `CUTOVER_DUMP_DIR`, `PG_BIN_DIR`, `V1_ERP_FIRESTORE_KEY_PATH`, and for sales days `POS_API_URL` and `POS_API_KEY` (set in the window: `.env.local` is not used for them; the feed is only read). **Do not** point `DATABASE_URL` at the copy. Close every other session on the copy |
| 4 | `npm run cutover:rehearse -- practice --store <v2 store id> --from 2026-12-01 --to 2026-12-31 --by <person id> --confirm-database <db>` (one `--by` per company, comma-separated). Add `--dry-run` first: it prints the guards' answers and the plan and changes nothing. Add `--verify-by <person id>` (a manager of the store's company) unless the `--by` person is a super-admin: the person who submits a sales day may not verify it. No screen shows these ids: read them on the copy with `select id, name from stores` and `select p.id, p.display_name, r.role, r.org_id from person_roles r join persons p on p.id = r.person_id where r.revoked_at is null` |
| 5 | Destroy the cluster and delete the folders (R14) |

After a stop, run the same line again: passed steps are skipped. If the purge committed but its checks failed, start from a fresh copy and an empty `REHEARSAL_DIR`. The screen shows counts and sentences without amounts or names; the full list is `<REHEARSAL_DIR>\<db>.practice-full.json` (private).

**What still refuses on a real copy, and why** (the replay child has no storage or photo settings on purpose):
- invoices land without photos, so they stay unverified, their expenses land as drafts and the payments that settle them refuse;
- a sales day that cannot be verified stays unverified and its handover refuses. The practice verifies for you; **in the real replay a person does this**;
- with `--without-sales` (no POS pair in the window) every sales day and handover refuses;
- a POS key is limited to one store, so another store's days refuse.

When v1 and v2 differ on any day the command ends `FAILED` with a non-zero exit; a kind with no v1 record says `nothing read`. A journal belongs to the copy it was made on: a fresh copy needs an empty `REHEARSAL_DIR`. A rerun cannot start on or before the date of the practice opening already posted.

**Before the real January replay:** on the server, check that `DATABASE_URL` and `SYSTEM_DATABASE_URL` spell the same host and the same database name (and neither carries `database=`, `db=`, `dbname=` or `user=`), or `replay.ts` refuses.

## 3. Production: the v2 clean start, on 1 January 2027 or any later day before the January replay

Times are Manila (`Asia/Manila`). Durations `TBD (S4)`. Evidence goes in one dated folder (screenshots of each success line, the audit-log dump, the pinned backup's key, the three purge reports in `docs/reviews/cutover-purge-2027-01-01.md`).

**What changed (bible rows 523, 547, 583, 596).** Every store stays on v1 until its own switch day. **Only Lipa switches, on Monday 1 February 2027** (`docs/runbooks/lipa-switch-day-2027-02-01.md`), and January is replayed from v1 into v2. v2 has no live users before then. So on the clean start: v1 stays the book of record for every store, no store "opens" on v2, there is no v2 entry freeze, and there is **no 5 January deadline**. The opening is still needed, still **as at the close of 31 December and dated 1 January** (the date is fixed in the code), and it **must be posted before the January replay**: the replay refuses cash that would overdraw an account, and draft figures do not count in a balance.

**Running it on a later day (5 or 10 January) is allowed.** Type `--as-of 2027-01-01` exactly; no check compares it with today. The date only holds back the ETL and dual-run tables (not before 31 Jan) and names the report file. But:

- ⛔ **The purge wipes every purge-class row whatever its date**, including rows that timers or people wrote between 1 January and the purge. Only the date-scoped tables (fiscal periods, lobby, POS bridge) keep 2027 rows. **Purge first, replay after. Never the other way round.**
- ⛔ **Run `--apply` once.** Once any company has a posted opening entry (reversed ones count), step C5 or a landed v1 replay record, `--rehearse` and `--apply` refuse, name what they found and change nothing; the dry run lists the same. Before that, a purge can be repeated, so a failed first try is safe to run again.
- ⛔ **Wipe any practice replay first** (`npm run replay -- ... --wipe`, every kind that was run). The purge keeps `v1_replay_links` and the loyalty tables; a kept link whose document was purged counts as already landed and is never replayed again. The purge refuses while any landed link is left.
- January 2027 must still have an open fiscal period. Do not close January before C5.

**Two companies (Padre Garcia).** The purge covers the whole database, so Ian's company and Padre Garcia (PG) are purged in the same run, with one performer each: `npm run cutover:purge -- --confirm-database <prod-db> --yes-really-not-local --apply --as-of 2027-01-01 --by <Ian's org performer> --by <Ian's PG person> --dump-dir /srv/shareat-shared/cutover-dump` (or `CUTOVER_PURGE_BY=<id1>,<id2>`; the script maps each person to the company they belong to). The apply refuses if either company's `--by` is missing, and nothing is changed. PG stays on v1 for now, so **PG's opening is not part of the Lipa clean start**. When PG does open, it is per company: PG's count, its cash, and what PG owes the commissary, which must equal Ian's opening receivable from PG (both come from the commissary's v1 balance for PG). 3900 = 0 is checked per company, not once. No real inter-entity trade on production before 1 Jan, and none until PG opens: a trade between Ian's company and PG is tried only on a rehearsal copy.

### 3.1 31 December (eve)

| Time | Step | Owner | Command / screen | Duration | Evidence | Checkpoint |
|---|---|---|---|---|---|---|
| `TBD` | **E2** Final nightly backup is green | Checker | `/var/log/shareat/db-backup.log` last line; object under `postgres/daily/<date>/` has `.dump` **and** `.manifest.json` | n/a | log line, key | no manifest = unfinished: run `sudo systemctl start shareat-db-backup.service` and read the log |
| `TBD` | **E3** Pin the cutover-eve dump | Ian | in the DO Spaces panel copy that night's `.dump`, `.manifest.json` and `.roles.sql` to `postgres/pinned/<date>/` (no script does this; `postgres/pinned/` is never pruned, T-393 R4). Note the dump's sha256 from the manifest | `TBD (S4)` | the three keys | keys exist under `pinned/`. If the purge runs on a later day, pin that day's dump too |
| `TBD` | **E4** Last restore drill | Checker | `sudo systemctl start shareat-restore-drill.service`; read its log | `TBD (S4)` | drill report `postgres/drills/<date>.json` | trial balance equals the manifest. **Wizard step C1 is a tick that quotes this report's name (t394-q5 a).** |
| 31 Dec, close | **E5** Lipa's stock count | counters | on paper or a file; typed into the wizard after the purge (a count typed before the purge is kept, so do not type test counts on production) | `TBD (S4)` | the count sheet | every item has a number (an empty shelf is a typed zero) |
| 31 Dec, close | **E5b** Lipa's money and balances as at close | encoder | from v1: see the list in §3.2.1 | `TBD (S4)` | exports and the drawer count sheet | each figure has a source |

The old E1 (v2 entry freeze) and the download of Lipa's December POS v2 data are dropped: Lipa is not on POS v2 in December.

### 3.2 The purge and the opening (1 January or later)

Do P1-P8 as one sitting. The box commands below run **from the release directory**, as `shareat`, with **only** the explicit database string; the purge never uses the app's non-bypass role (it refuses).

```sh
RELEASE="$(ls -1dt /srv/shareat-releases/*/ | head -1)"; echo "$RELEASE"   # eyeball: the release you mean (DEF-330)
cd "$RELEASE"
SYSTEM_DB_URL="$(grep -m1 '^SYSTEM_DATABASE_URL=' /srv/shareat-shared/.env.local | cut -d= -f2-)"; SYSTEM_DB_URL="${SYSTEM_DB_URL%$'\r'}"
export PG_BIN_DIR=/usr/lib/postgresql/18/bin NODE_ENV=production   # NODE_ENV is needed (DEF-634)
```
(`sudo -u shareat env ...` per the ops README pattern when not already that user.) `<prod-db>` below is the production database name taken from `SYSTEM_DB_URL`; `--yes-really-not-local` is required because the host is not localhost. `--by` takes **one person id per organisation** (repeat the flag, or comma-separated, or `CUTOVER_PURGE_BY`).

| Time | Step | Owner | Command / screen | Duration | Evidence | Checkpoint |
|---|---|---|---|---|---|---|
| `TBD` | **P0** No practice replay is left | BOSS | the `/replay` page shows nothing landed; otherwise wipe it first | | screenshot | nothing landed |
| `TBD` | **P1** Disarm the timers (R13) | Ian | §3.3 | `TBD (S4)` | each `is-enabled` = `disabled` | all listed units disabled **and** stopped |
| `TBD` | **P2** Stop the app | Ian | `sudo systemctl stop shareat-erp` ; `systemctl is-active shareat-erp` | | `inactive` | no app session (the purge locks `audit_log` and truncates; any writer waits or errors) |
| `TBD` | **P3** Close every admin session | Ian | close psql, Studio, DBeaver | | | `select count(*) from pg_stat_activity where datname=current_database() and backend_type='client backend'` is 1 (yours) |
| `TBD` | **P4** Dry run | Ian | `DATABASE_URL="$SYSTEM_DB_URL" npm run cutover:purge -- --confirm-database <prod-db> --yes-really-not-local` | `TBD (S4)` | the printed plan + `docs/reviews/cutover-purge-<date>.md` | `**DRY RUN — nothing was changed.**`; read the plan: purge tables, date-scoped, keep-shell, kept tables; deferred `notBefore` list |
| `TBD` | **P5** Rehearse (always rolls back) | Ian | same line plus `--rehearse --as-of 2027-01-01 --dump-dir /srv/shareat-shared/cutover-dump` | `TBD (S4)` | `Audit log dumped: ... sha256 ...` and the Result | `Rehearsal passed. ... nothing was kept.` Fails: §5 |
| `TBD` | **P6** Apply, **once** | Ian | same line with `--apply --as-of 2027-01-01 --by <id1>,<id2> --dump-dir /srv/shareat-shared/cutover-dump` instead of `--rehearse` | `TBD (S4)` (> 15 min means add a maintenance window, spec risk 2) | `Purge committed. All post-conditions passed inside the transaction.` and the dump's sha256 (also recorded in the `cutover.purge` event) | Fails: §5, then §6 |
| `TBD` | **P7** Copy the audit-log dump and the three reports off the box | Ian | see §1.3 | | files in the evidence folder; `.dump.sha256` matches | the dump is not left only on the box |
| `TBD` | **M1** Firestore mirror check (DEF-643) | Ian | Nothing to reset (see §3.6). Re-send what is live, once, then let the re-armed relay publish it: `SYSTEM_DATABASE_URL="$SYSTEM_DB_URL" npx tsx scripts/firebase-move/reseed-mirror.ts` (a dry run: counts only), then the same line with `--confirm` (a second run adds nothing) | < 1 min | the counts it prints | rows queued for roster, badges and settings; after P9 the relay log says `failed 0` |
| `TBD` | **P8** Start the app | Ian | `sudo systemctl start shareat-erp`; `curl -s -o /dev/null -w '%{http_code}' https://erp2.shareat.net/sign-in` | | `200` | sign-in 200. Everyone signs in again (sessions are purged); paired tablets stay paired |
| `TBD` | **P9** Re-arm timers, **except the three in §3.3** | Ian | §3.3 (re-arm) | | each `is-enabled` = `enabled` and `is-active` = `active` | |
| days later is fine | **C3** Enter Lipa's opening balances and count | encoder, counters | wizard `/opening-balances` and `/opening-balances/stock-count`, then **Value the count** | `TBD (S4)` | wizard step state | every figure in §3.2.1 entered |
| | **C3P** Party balances agree with v1's aged lists | Checker | wizard | `TBD (S4)` | | per-party agreement. Attest it again after any party figure changes |
| | **C4** 3900 nets to zero and every register ties | Checker | wizard | `TBD (S4)` | | ties |
| before the replay | **C5** Trial balance ties, then **POST** | **Ian** | wizard | `TBD (S4)` | posted opening entries (figures + one inventory entry per store) | From here the purge refuses to run |

#### 3.2.1 What Lipa's opening still needs (all as at the close of 31 December)

| Figure | Account | Note |
|---|---|---|
| Stock count with a cost per item | 1310 / 1320 / 1330 | typed or imported, then **Value the count** |
| Till, office and wallet balances | 1110, 1130, 1140 (1120 for a float still out) | by store; 1110 and 1130 take no party, 1140 and 1120 name their money account. Needed for the replay: a cash payment or transfer beyond what the account holds is refused |
| Customer balances | 1210, per customer | |
| Platform money not yet paid out for December days | 1220, per channel | December days are not replayed, so their payouts are recorded by hand |
| Supplier balances | 2110, per supplier | a January v1 payment of a December bill cannot be replayed (its expense is never landed); type it by hand |
| Staff advances still owed | 1230, per person | January's advances are replayed (WO-26). Enter each person's balance as at 31 December from v1's Salary advance page. |
| Who asked for January's cash requests | replay links | **Ian, before the January replay of cash requests**: `tsx scripts/replay-requesters.ts --org= --store= --from= --to=` lists each asker; link each one once with `--as=<your person id> --link=<login>:<person id>` (WO-27). An unlinked asker's requests are refused by name. |
| Loans | 2400, per loan | ⚠️ **the POST refuses while any active loan of the company has no figure, whatever its store** |
| Fixed assets and prepaids | 1510, 1400 | ⚠️ **the POST refuses while any asset of the company is unvalued, whatever its store**: value it or dispose of it |
| Reservation deposits held, other liabilities | 2170 and as listed | |
| The balancing equity figure | 3300 | per store; 3900 must end at zero for each store |

Steps B1-B3 of the wizard list every store. Only Lipa's are done now; the others stay open and do not block the POST.

⛔ **One opening per company.** After C5 the wizard takes no more figures for Ian's company, so **Malvar and Davao cannot be opened through it when they switch later**. That needs its own task before their switch.

### 3.3 Timers (disarm after the app is stopped, re-arm after the purge)

Derived from `docs/ops/*.timer`, not typed from memory. Regenerate the list the morning of the purge:
```sh
ls /etc/systemd/system/shareat-*.timer          # compare against docs/ops/*.timer in the release
```
**Disarm (P1).** The list is taken from the box, not typed here, so a timer added later is never missed, and only the timers that were on are turned back on:
```sh
sudo systemctl start shareat-firestore-relay.service   # one last run: waiting clock punches land before the purge, not after it
systemctl list-unit-files 'shareat-*.timer' --state=enabled --no-legend | awk '{print $1}' \
  | grep -vE '^shareat-(db-backup|restore-drill|fiscal-period-seed)\.timer$' > ~/cutover-timers.txt
cat ~/cutover-timers.txt                                # keep a screenshot: P9 needs this list
while read -r t; do
  sudo systemctl disable --now "$t"
  echo "$t: $(systemctl is-enabled "$t" 2>&1) / $(systemctl is-active "$t" 2>&1)"
done < ~/cutover-timers.txt
```
Success: every line reads `disabled / inactive`. Three stay as they were: `db-backup`, `restore-drill` and `fiscal-period-seed` (it runs on the 1st at 04:00 and keeps periods ahead; stopping it causes DEF-585).

**Re-arm (P9). Leave three off until Lipa has switched:** `pos-day-import` (it would make January sales days from v1, and the replay then refuses each of those dates), `recurring-expense-draft` (it drafts January bills that the replay also brings) and `pos-receipt-bridge` (retired, row 523).
```sh
grep -vE '^shareat-(pos-day-import|recurring-expense-draft|pos-receipt-bridge)\.timer$' ~/cutover-timers.txt | while read -r t; do
  sudo systemctl enable --now "$t"; echo "$t: $(systemctl is-enabled "$t") / $(systemctl is-active "$t")"
done
```
Never use `list-timers` as the check (DEF-332). `--now` is not optional.

### 3.4 After C5

| Step | Owner | What | Checkpoint |
|---|---|---|---|
| **D1** | stores | keep trading on v1 as before | |
| **D2a** | BOSS | before the replay: `tsx scripts/replay-field-check.ts --org= --store= --from=2027-01-01 --to=2027-01-31` on Lipa (WO-28). It reads only. It proves names, dates and lists, **not** that a record lands: categories, open months, account balances and photo reading are proven only by the January rehearsal on a production copy | 0 unknown fields in every kind, exit 0 |
| **D2** | BOSS | run the January replay (`/replay`); its preflight card must show January open | the match page is read; reds are listed |
| **D2b** | BOSS | the kinds in order: sales days, then (verified days) supplier invoices, cash requests, expenses, supplier payments, advances, repayments, **Handovers** (`remittance`), **Transfers** (`cash_transfer`). **Run all of them again until nothing new lands** (a record refused for money that had not arrived yet lands on a later pass) | a pass that lands 0 |
| **D2c** | Lipa manager / BOSS | set the drawer float (Till float) only **after** the replay: a float caps a handover at what the days owe | set after the last pass |
| **D2d** | BOSS | a handover of the last January days made **after 31 January** is not replayed: record it in v2 only. A day refused "v1 handed over more (or less) than v2 says is owed" that stays refused after every kind has run is recorded by hand in v2: what is owed as a handover, the rest as a transfer. A day recorded by hand stays red on the match page and is ticked off by hand. A refused or waiting day also holds back the later days, so clear the oldest first | the match page's amber and red handover cells are each accounted for |
| **D2e** | all | ⛔ **Make no v1 transfer between midnight on 31 December and the end of the opening count.** A December transfer made after midnight but before the count is finished would be taken out twice | said to the stores on count day |
| **D2f** | Lipa manager / BOSS | cash in the opening count leaves the drawer through **Transfers**, not Remittance (Remittance only takes what the days since the opening owe) | |
| **D3** | BOSS | no 06:00 import has run: Sales Days shows no January day that the replay did not make | |
| **D4** | Ian | sign off the clean start | |

### 3.5 Banay-Banay closing (T-454; bible rows 377, 384; Ian's answers 29 Oct)

Banay-Banay closes on 31 Dec 2026 and is never loaded into v2. Its stock, cash and equipment are handed over
offline, and what is left is simply counted into Lipa's own opening. Its supplier and customer balances are all
settled before 31 Dec. Steps B0-B4 prove that nothing is still open under Banay-Banay.

| Step | When | Owner | Command / screen | Success | If not |
|---|---|---|---|---|---|
| **B0** Precheck | before the rehearsal | Ian | `docs/ops/P454-precheck.sql`, read-only, on production | returns no row | a Banay-Banay row exists: Ian deactivates it on `/admin/stores/<id>`. Never delete it |
| **B1** Count goes to Lipa | 31 Dec, night | counters, encoder | No count is recorded for Banay-Banay in any system. Its leftover stock is included in Lipa's own opening count (C3) | Lipa's count covers it | nothing separate is entered for Banay-Banay |
| **B2** Zero check | 31 Dec | Ian | `npm run audit -- --stores iGOW7q2pZbeHWV832UNh --as-of 2026-12-31 --expect-zero` | exit 0: every supplier and customer balance is ₱0.00. Cash, stock and equipment print as information under "Handled offline, carried in Lipa's opening" and never fail the check | exit 1 names each open supplier or customer balance: settle it in v1, then run again |
| **B3** Store check | before P4 | Ian | `P454-precheck.sql` again | no active Banay-Banay store; no rows point at it | deactivate it on `/admin/stores`. Never delete |
| **B4** Rehearsal report | at the rehearsal | Checker | the rehearsal report | lists no Banay-Banay row | fix before the purge |

### 3.6 Why the Firestore mirror needs no reset (DEF-643)

The clock tablets read four things from the mirror. After the purge each one is still right:

| What the tablet reads | Its source after the purge |
|---|---|
| Staff list, badges, store clock settings | `employments`, `attendance_credentials`, `store_attendance_config`: all KEPT by the purge, so the copies still match |
| Punches of the day (`dayFeed`) | Purged, but the tablet only asks for today and yesterday (`apps/erp/src/lib/terminal/lane.ts`), so pilot punches drop off within two days |

The version counter `mirror_version_seq` is on the purge's never-reset list (`packages/db/src/cutover/purge.ts`), so new rows are never mistaken for old ones. M1 only re-queues the live rows, because the purge empties the queue and a row still waiting in it would otherwise be lost.

## 4. Go / no-go checklist (before P6)

All must be **yes**; any **no** means do not apply yet. A delay costs nothing but replay time: Lipa's own go / no-go is 27 January.

- [ ] A rehearsal report exists with every step timed or named `NOT TIMED` / `UNREHEARSED`, every check pass, the copy destroyed.
- [ ] `rollback-check` passed (the restored predump equals its manifest).
- [ ] T-402 S3 merged; `--dump-dir` accepted by the production purge on a `--rehearse` run; the dump folder ACL verified (§1.3).
- [ ] Last nightly backup has a manifest; cutover-eve dump pinned under `postgres/pinned/`; restore drill green this week (C1).
- [ ] Release deployed is the one rehearsed: `drizzle.__drizzle_migrations` count equals the journal.
- [ ] Every organisation has an open fiscal period for 2027-01 and coverage through the seed horizon.
- [ ] No practice replay is left landed (P0).
- [ ] Anything a store typed that the purge wipes and it wants back (expense budgets, diner banners, §2.5) is written down.
- [ ] Lipa's 31 December count and closing balances are on file.
- [ ] Timers list built from the box; the three left off are agreed.
- [ ] No admin tool sessions open (P3); app stopped (P2).
- [ ] `--as-of 2027-01-01` and one `--by` per organisation ready; production database name confirmed against `SYSTEM_DB_URL`.
- [ ] Step M1's command tried on the rehearsal copy (it only queues rows; it sends nothing).

## 5. When a step fails

| Where | Message | Meaning | Do |
|---|---|---|---|
| purge | `REFUSED. --apply and --rehearse need an explicit --as-of` | missing date | add `--as-of 2027-01-01` |
| purge | `REFUSED. --apply and --rehearse need --dump-dir ...` | T-402 S3 rule | give a locked folder (§1.3) |
| purge | `REFUSED. --apply needs --by <personId>, once per organization` / `No --by person for organization(s)` | an organisation has no performer | add the missing id; nothing was changed |
| purge | `REFUSED. Nothing was changed. The books are already open: ...` | a posted opening entry, step C5 or a landed replay record exists | landed replay records only: wipe the practice replay (`npm run replay -- ... --wipe`), then run P4-P6. Anything else: do not force it; the only way back is a restore (§6) |
| purge | `--by <id> is not a person in this database` | typo | fix the id |
| purge | `You typed "X" but this connection is to "Y"` / `not localhost` | ceremony | retype the real name; add `--yes-really-not-local` |
| purge | `The audit log could not be dumped` / `dump is incomplete` / `holds N row(s) but the dump holds M` | pg_dump missing or too old, or a writer wrote after the dump | check `PG_BIN_DIR`, version; stop writers (P1-P3); run P5 again (it re-dumps); nothing was changed |
| purge | `tool role does not bypass RLS` / engine refusal | wrong database string | use `SYSTEM_DB_URL` (admin), never the app string |
| purge | any post-condition error | the transaction rolled back: **nothing changed** | read the line; if a code bug, stop and call; the database is as before |
| rehearse tool | `another session is connected` | open Studio/psql/app | close it; on the copy, restore if a child already ran |
| rehearse tool | `already records a predump or a purge` | `start` was run a second time | do not run it again; continue with the next step. A new rehearsal needs a fresh copy and an empty `REHEARSAL_DIR` |
| rehearse tool | `same host and database as DATABASE_URL` | the shell or `.env.local` points `DATABASE_URL` at the copy | set it only in the app's own window |
| rehearse tool | `post-purge checks failed` | counts or trial balance off | do **not** continue to C3; record and restore the predump (§6) |
| verify | `FAIL app_role` | no app connected, or app role bypasses RLS, or an admin tool is open | start the app, close admin tools (rule 2), re-run |
| verify | `FAIL tie_out` | an opening line does not tie | the terminal shows only a count; the sentences are in the journal file in `REHEARSAL_DIR` |
| POST | `Opening balance equity still carries ₱...` | the figures do not balance | find the missing figure, or enter the store's equity figure (3300) |
| verify --after-post | `FAIL freeze` | an entry other than `opening_balance` created after the purge | find it, record it, reverse it by entry |
| verify/report | `FAIL terminal_activity` | `/terminal`, pairing or a PIN was used on the copy | rehearsal invalid: restore and repeat |

## 6. Rollback

**v1 is the book of record for every store until that store switches.** The clean start cannot lose a store any trading.

| Situation | Action |
|---|---|
| Purge refused or rolled back | nothing changed; fix and re-run P4-P6 |
| Purge committed, a problem found **before C5** | **Never restore over the live database.** Restore the pinned pre-purge dump into a **new** database (ops README "Restoring for real" steps 1-7: sha256 check, `.roles.sql`, `pg_restore --no-owner --exit-on-error --single-transaction` **without** `--no-acl`, grants, fingerprint compare), switch `DATABASE_URL` and `SYSTEM_DATABASE_URL`, restart `shareat-erp`, fix, re-run. The audit-log dump is the record of the pilot's events |
| **After C5** | Fix by reversing entries. Whether a restore is still acceptable while Lipa has not switched is Ian's call (the old rule R12 was written for all stores opening on 1 January) |
| Lipa's switch is a no-go on 27 January | Lipa stays on v1 and picks the next Monday (Lipa switch-day runbook §3) |

Restore time on the 23 Dec local rehearsal was about 9 s on a made-up database; the real figure is `TBD (S4)`.

## Appendix A. Commands and flags: where each is defined (verified by reading the source)

| Command / flag | Defined at |
|---|---|
| `cutover:purge`, `cutover:rehearse`, `db-backup`, `restore-drill` npm scripts | `package.json:32,33,54,55` |
| `--confirm-database` | `scripts/cutover-purge.ts:62,137` |
| `--apply`, `--rehearse` (cannot combine) | `scripts/cutover-purge.ts:63,64,115` |
| `--as-of` mandatory with `--apply`/`--rehearse`; dry run defaults to Manila date | `scripts/cutover-purge.ts:56-57,66-72,120` (DEF-641) |
| `--by` one per organisation; `CUTOVER_PURGE_BY` | `scripts/cutover-purge.ts:73-79,125,186-215` |
| `--yes-really-not-local` | `scripts/cutover-purge.ts:65,145` |
| `CUTOVER_PURGE_REPORT_DIR` (report folder; the rehearsal sets it to `REHEARSAL_DIR`) | `scripts/cutover-purge.ts:242`; `scripts/lib/rehearsal/children.ts:82` |
| `--dump-dir`, `CUTOVER_DUMP_DIR`, dump + sha256 + `lock table audit_log in share row exclusive mode` + count compare | **`lane/t402-s3` only:** `scripts/cutover-purge.ts:48,76,84,105-107,139,238`; `packages/db/src/cutover/purge.ts:356-462,546-560` (dir `0700`, files `0600` at `:375,377,453`; `PG_BIN_DIR` at `:357-360`) |
| `start`, `migrate`, `predump`, `purge --by`, `mark <step> start\|end [--by]`, `app-env-check --env-file`, `rollback-check --against <ENV>`, `verify [--after-post]`, `report [--out-dir]` | `scripts/cutover-rehearsal.ts:135,143,155,185,194,210,253,277,324,395` |
| Exit codes 0/1/2 | `scripts/cutover-rehearsal.ts:58-71,420-429` |
| Guards: name `^shareat_rehearsal_[0-9]{8}$`, pinned host, `REHEARSAL_DATABASE_URL` only, `PRODUCTION_DB_HOSTS` (adds only), typed name | `scripts/lib/rehearsal/guards.ts:133-135,147-150,165-172,185-200,205-216` |
| Liveness (no other session), bypass-RLS role | `scripts/lib/rehearsal/checks.ts:24-39` |
| Fiscal coverage (DEF-585, R6) | `scripts/lib/rehearsal/checks.ts:59-90`; `cutover-rehearsal.ts:161,176` |
| `verify` reads the app role from `pg_stat_activity`; counts every other session | `scripts/lib/rehearsal/verify.ts:17-30` |
| Child env: database URLs replaced by the target, `SPACES_*`/heartbeat/service-account/`POS_API_*` blanked | `scripts/lib/rehearsal/children.ts:33-50` |
| Purge child runs three times (dry, `--rehearse --as-of`, `--apply --as-of --by`); liveness before each | `scripts/lib/rehearsal/children.ts:83-93` |
| `migrate` child = `npm run db:migrate`; `predump` child = `npm run db-backup -- --store=fs:<dir>` | `children.ts:100,106` |
| `REHEARSAL_DIR` outside the repo; journal and full report `0700`/`0600` | `scripts/lib/rehearsal/journal.ts:42-49,59-70` |
| `app-env-check` forbidden names | `scripts/lib/rehearsal/app-env.ts:4-8` |
| `db-backup --store=fs:`, `--production`, `--dry-run` | `scripts/db-backup.ts:8-10` |
| `PG_BIN_DIR` | `scripts/lib/backup/pg-tools.ts:13-15` |
| Timers and their schedules | `docs/ops/shareat-*.timer` (`OnCalendar`); jobs list `docs/ops/README.md` "The jobs" |
| Wizard steps C1, C2, C3, C3P, C4, C5 | `packages/domain/src/cutover/steps.ts:116-169` |
| Restore procedure; migrations must use the admin string; release dir not `/srv/shareat` | `docs/ops/README.md` "Restoring for real", "THE CONSEQUENCE THAT WILL BITE" |
| `postgres/pinned/` never pruned | `docs/tasks/393-nightly-backup-and-restore.md` R4, I5 |

## Appendix B. Mismatches between the spec and the scripts (do not paper over)

1. **`--dump-dir` / audit-log dump / `audit_log` lock are not in this branch.** Spec S3 text and the handoff assume them; they live on `lane/t402-s3` (unmerged, open audit findings). The runbook is written for after the merge (§0.1).
2. **RESOLVED (2026-10-15).** The rehearsal tool now passes `--dump-dir` to its `--rehearse` and `--apply` children (`scripts/lib/rehearsal/children.ts`, `runPurgeChildren`'s `dumpDir`). `cutover:rehearse purge` uses `CUTOVER_DUMP_DIR` if set, else `<REHEARSAL_DIR>/<database>-auditdump`. Its post-purge check `purge_tables_empty` accepts the `cutover.*` events the purge writes into `audit_log` after truncating it (T-402 R15) and fails on any other row.
3. **The rehearsal tool refuses production** (guards pin the production host); spec §5.2 lists "`cutover-purge` dry run, `--rehearse`, `--apply` on production" only for the plain CLI, which is what §3.2 uses. There is **no scripted `verify` for production**: the wizard's own checks stand in (the tool can only be pointed at a `shareat_rehearsal_*` database).
4. **RESOLVED (23 Dec).** `cutover:rehearse purge --by` accepts a comma list (`--by <id1>,<id2>`).
5. Spec §5.2 asks for the "journal-writing timers" list built from `SCHEDULER_JOBS` and the systemd units; **no T-396 morning-import timer exists in `docs/ops/` yet**, so it cannot be listed. §3.3 says to add it when it lands.
6. DEF-643 (Firestore mirror reset) was answered on 23 Dec 2026: no reset is needed (§3.6).
7. **Pinning the cutover-eve dump** (`postgres/pinned/`) has no script; it is a manual copy in the DO panel (§3.1 E3).
8. Spec R2 says the app on the copy runs "from Ian's machine in development mode"; there is no script that starts it. §2.2 gives `npm run dev` on 9008 with the §1.2 env file.

**Open, found at the 23 Dec 2026 local rehearsal (not fixed by this runbook):**

9. **RESOLVED (23 Dec).** The purge refuses once any company has a posted opening entry, step C5 or a landed v1 replay record. It still allows a second run while none of those exists.
10. **Expense budgets are lost at the purge.** The classification says the reissue job re-creates them; the job only copies existing rows (`runBudgetReissue`, `listAutoReissuing`).
11. **One opening per company** (`assertPurgedAndNotOpened`), dated 1 January (`conversion-date.ts`): stores that switch after Lipa have no wizard opening.
12. `dev:seed:inventory` fails on a store made by `bootstrap-org`.
