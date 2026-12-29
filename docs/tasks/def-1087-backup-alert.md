# DEF-1087 — Wire home DB backup to DEF-632 job alerts

## Goal
`docs/ops/home-backup/backup.ps1` previously wrote only to `backup.log`, so failures went unnoticed (15 Oct – 22 Dec 2026). Wire it to the same healthchecks.io-style `JOB_ALERT_URL` pattern used by `docs/ops/shareat-job-failed@.service`.

## Fix
- Accept optional `-AlertUrl` defaulting to `$env:JOB_ALERT_URL` (never hardcoded, never logged).
- On success: GET ping to `$alertBase` (marks check Up and catches missed nightly runs).
- On failure (both missing `pg_dump.exe` and `catch` block): POST `"shareat-db-home-backup failed at <UTC>"` to `$alertBase/fail`, wait 5 s, then GET ping `$alertBase` to re-arm.
- Alert errors log a short warning without printing the URL or masking the real exit code.

## Files touched
- `docs/ops/home-backup/backup.ps1`
- `docs/ops/home-backup/README.md`
- `tests/unit/def1087-home-backup-alert.test.ts`
