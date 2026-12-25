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

## Slice 2 — the secrets move behind a GitHub environment (audit S-01 follow-up)

**Why slice 1 is not enough.** The main-only `if:` lives in the workflow file, and a pull-request run uses the PR branch's own copy of that file. Whoever can push a branch can delete the `if:` and the run still receives repository secrets. Only secrets stored in a GitHub *environment* whose deployment branches are limited to `main` close this: GitHub passes environment secrets only to a job that names the environment, and refuses such a job from any other ref before it reaches a runner.

**Shape.** `pos-shell-build.yml` has two jobs, same matrix (pos, erp) on both, each with its own concurrency group:

| Job | `name` | `if` | `environment` | Does |
|---|---|---|---|---|
| `build` | `build ${{ matrix.target }}-shell` | PR, or any ref other than main | none | Set-up, then always the debug APK. No secret anywhere in the job. |
| `release` | `release ${{ matrix.target }}-shell` | not a PR, and ref is main | `apk-signing` | Signing gate, keystore decode, release APK, debug fallback when the gate says not `release`, upload. |

Artifact name, versionCode/versionName, app ids and app names are unchanged. `tests/unit/t753-apk-signing-main-only.test.ts` fails if `secrets.ANDROID_` appears outside `release`, if `release` lacks `environment: apk-signing` or the main-only job `if`, or if `build` mentions `secrets.` or `environment:`.

### Ian's steps, in this order, AFTER this is merged and one main run is green
1. GitHub repo Settings, Environments, `apk-signing` (GitHub creates it on the first main run; create it if missing). Deployment branches and tags: Selected, add `main` only.
2. Add the four secrets to that environment: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` (same values as today).
3. Run "POS shell build" by hand on main; both `release` legs must upload a signed APK.
4. Delete the four REPOSITORY-level secrets of the same names.
5. Run it by hand on main once more; still signed. Only then is S-01 closed.

⚠️ Doing step 4 before this workflow is on main makes main builds go green with debug-only APKs.

## Slice 3 — the customer build stops reading the keys

`app-build.yml` (called by `ci.yml` with `secrets: inherit`) read the four repository-level `ANDROID_*` secrets on every run, pull requests included: the same hole as slice 1, and it blocked deleting the repository copies. Ian ruled on 23 Dec 2026 that the diner app is web only, so its APK is not needed. The signing and APK steps are deleted (typecheck, unit tests, web build and static export stay), and `app-customer` passes no secrets. `scripts/apk-signing-gate.mjs` (used by `pos-shell-build.yml`) and `apps/customer/android` stay. The guard in `t753-apk-signing-main-only.test.ts` fails if `secrets.ANDROID_` appears in any workflow outside the `release` job of `pos-shell-build.yml`, or if a job uses `secrets: inherit`.

### Correction to Ian's steps above
Do step 4 (delete the repository-level copies) only after BOTH of these:
- this slice is in main, and
- a main build signs with the same certificate as build 18 (SHA-256 starting `9b78e5585c8ff8d2`).

On 24 Dec 2026, build 19, signed from the environment secrets, had a different certificate (`559c3594db257a82`).
