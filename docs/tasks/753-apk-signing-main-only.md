# T-753 — APK signing keys only on main (audit S-01, DEF-1039)

**Source:** security audit 19 Dec 2026, finding S-01 (`shareat-audits/OPEN/audit-2026-12-19-security.md`). Ian, 19 Dec, via AUDIT: "ok do 1 and 2 and close other gaps too". Extends DEF-861.

## Goal
A pull-request build of `.github/workflows/pos-shell-build.yml` must never receive the four Android keystore secrets. Only a push to `main` or a manual dispatch run from `main` signs.

## Change (one file, plus the gate script only if needed)
1. Pull-request runs: the `Signing gate`, `Decode keystore` and `Assemble release APK` steps get no `secrets.*` at all. Split the job, or guard each secret-bearing step with
   `if: github.event_name != 'pull_request' && github.ref == 'refs/heads/main'`. A PR run still does `Assemble debug APK (unsigned check)` so a broken shell is caught.
2. `workflow_dispatch` signs only when `github.ref == 'refs/heads/main'`.
3. Add a workflow-level `permissions: contents: read` block.
4. Do not rename the workflow, the job names, the matrix or the artifact names (the fleet upload script reads them).

## Guard test
One unit test (house pattern: the existing workflow-contract tests, grep `tests` for `pos-shell-build` or `deploy.yml`) that parses the YAML and fails if any step whose `env` or `run` mentions `secrets.ANDROID_` lacks the main-only `if`. Prove fail-then-pass.

## Not in scope
A GitHub protected environment (needs Ian in repo settings). Note it in the report as a follow-up.

## Done
Unit test file green, fail-then-pass shown, YAML parses, LF only.
