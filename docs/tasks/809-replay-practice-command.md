# T-809 - one command for the replay practice on a copy

Ian, 2 Jan 2027: yes to practising the replay on a temporary copy of the live database. By hand that is 4 to 5 hours of his time, and without an opening most money kinds refuse. This makes it one command.
**Status:** spec, 2 Jan 2027 (BOSS). No migration, no screen. Builder: Sonnet. Auditor: Sonnet. Read first: docs/ops/cutover-runbook.md sections 1.2, 1.3, 2.1, 2.4; scripts/cutover-rehearsal.ts; scripts/lib/rehearsal/*; packages/domain/src/replay/{run,kinds}.ts.

## 1. What Ian types
`npm run cutover:rehearse -- practice --store <v2 store id> --from 2026-12-01 --to 2026-12-31 --by <person id> --confirm-database <db>`
with REHEARSAL_DATABASE_URL, REHEARSAL_DIR, PG_BIN_DIR and V1_ERP_FIRESTORE_KEY_PATH in his window.

## 2. What it does
1. All existing guards of `start` (name pattern, host, typed name, role, no other session), before anything else. It never reads DATABASE_URL as its target and refuses when DATABASE_URL names the copy.
2. Runs `start`, `migrate`, `predump`, `purge` when their journal entry is missing; skips the ones that passed. Landed replay links in the copy: wipes them first through the replay's own wipe, and says so.
3. Opens the months of --from..--to that have no fiscal period, on the copy, for every organisation (the same columns `seedCalendarMonths` writes). Never touches an existing period.
4. Posts a PRACTICE OPENING the day before --from through the domain's own functions (no raw SQL into the ledger): a large made-up amount in the store's drawer, safe and each linked online money account, balanced by the opening equity account,
   so that no money record refuses for an empty account. If the domain's opening cannot be dated there, say so in the report and take the smallest honest way; never weaken a domain rule for it.
5. Replays every kind in the order sales_day, remittance, supplier_invoice, expense, cash_request, supplier_payment, advance, advance_repayment, cash_transfer, in a CHILD process whose environment is built from scratch: DATABASE_URL and SYSTEM_DATABASE_URL both
   the copy, the v1 key path, a throwaway SESSION_SECRET, LOG_LEVEL=fatal, and NO Firebase, storage, capture, AI or heartbeat variable, and `.env.local` is NOT loaded. ⛔ A child that loads `.env.local` by itself would fill them in again: prove it does not.
   **5a. The POS settings (round 2; round 1 left them out, which refused every sales day).** The child also gets exactly `POS_API_URL` and `POS_API_KEY`, copied from the person's own window only, never from `.env.local` or a default. The old feed is read only (every `/api/external` route is a GET) and its key is limited to one store.
   When either is missing, `practice` refuses before any write, naming both, unless `--without-sales` is given; with it one line says that sales days and handovers will refuse. Neither value is ever printed.
   **5b. Verification.** Before the remittance kind, each landed sales day of the range is submitted by the `--by` person and verified through `verifySalesDay` by `--verify-by <person id>` or, without it, the `--by` person (who then needs `verify_own_sales_day`). The domain rule is not weakened: a day that cannot be verified stays as it was and its sentence is listed. In the real replay a person does this.
6. Prints one table: kind, read, landed, refused, already there, errors; then the refusal sentences grouped with a count, amounts replaced (`noAmounts`), no person, supplier, account or id. The full list goes to REHEARSAL_DIR only.
7. Compares v1 with v2 per kind and day: number of records and the total. Prints only "equal" or the days that differ, without amounts; amounts go to REHEARSAL_DIR.
8. Runs the replay a second time for the first three days: nothing may land twice. Then the trial balance must be zero.
9. Can be run again after a stop: it goes on where it was. `--dry-run` prints the plan and the guards' answers and changes nothing.
Also: `scripts/replay.ts` refuses when SYSTEM_DATABASE_URL is set and names another host or database than DATABASE_URL.

## 3. Out
Loyalty, receipts, attendance; the real opening with people; the clean start of production; anything on a screen.

## 4. Tests that must fail first
Each guard refuses (wrong name, local DATABASE_URL equal to the copy, missing key path, wrong typed name) before any write; the child's environment holds none of the forbidden variables even when `.env.local` has them; missing month opened, existing one untouched;
opening posted once across two runs, balanced; a made-up v1 lister with one record of each kind lands all kinds; a refused record shows its reason without amount or name; second run lands nothing; a stop after `purge` continues; replay.ts refuses two different databases.

## 5. Proof
On a made-up local database named shareat_rehearsal_20270102 with a fake v1 lister: the printed output in the report. Update the runbook: a short "2.6 Replay practice" with Ian's steps (fork, rename, folders, window variables, the command, destroy).
