# Handoff — 2026-12-10

> Written for a COLD start: it briefs a session that has never seen this project. Read `CLAUDE.md`, `docs/RULES.md`, then this file.

## Where things stand

Part A of the 10 Dec plan is done and live or deploying:

- **T-688** per-person block (PR #463, migration 0313).
- **T-691 S2+S3** form layout (PR #464).
- **T-692** role dashboards (PR #465).
- **T-659 S2-S4** face clock-in (PR #466, migrations 0314 + 0315).

Next session builds **T-693 + T-694**, then **T-695**, then **T-696**.
ERP v2 goes live together with POS v2, store by store, Lipa first (bible row 523).

## Gates at `2e7bbd32`

- #466: full suite and the Firebase storage rules suite were green in CI on `f61f8a1d` (TESTER & MERGER).
- Main CI on `2e7bbd32` was in progress at wrap-up. The deploy applies migrations 0314 and 0315.
- No local gates were run. Laptop memory sits at ~72-90%, so local typecheck and tests are forbidden (memory cap rule). CI is the gate.

## What happened this session

- **The four merges above** (#463, #464, #465, #466). Decisions for each are in bible rows 527 and 528.
- **T-659 audit:** HIGH public-bucket upload, MEDIUM relay starvation and orphan photo. All fixed. CI then caught a photo overwrite, fixed by the `resource == null` storage rule. Recorded in bible row 532.
- **Rulings recorded:** bible rows 529-532 (Davao licensee + setup screen; one permissions table; items tick screen with "sold à la carte" staying on the item; face clock-in audit fixes).
- **Plan:** `docs/plans/2026-12-10-boss-plan.md` (section A marked done, section B is the build order).
- **Specs:** `docs/tasks/693-davao-licensee.md`, `694-partner-company-setup-screen.md`, `695-one-permissions-table.md`. T-696 spec is still owed.
- **Roadmap:** `docs/ROADMAP.html` now has a 1-10 Dec section (it was last updated 22 Nov).

## Pick up here

1. **T-693 + T-694.** BIBO brief `C:/shareat/queue132-brief.md` is ready. Partial UNCOMMITTED T-693 work sits in the BIBO worktree `C:\shareat\wt-669`, numbered migration **0315**. Renumber it to **0316**, and take the next free bible row (533 or later), before building. Rows 529-532 are already used by the rulings.
2. **T-695** (`docs/tasks/695-one-permissions-table.md`): a complete builder spec, no migration expected.
3. **T-696:** write the spec first (plan row 1c, bible row 531). Then T-687 S5-S14, T-663, T-679, later T-686 slices, and the backlog (T-671 S6-S14, T-674, T-665, T-667 S6-S9, DEF-1011).

## Ian's items

- **Deploy the Firebase rules.** From `C:\Users\ianla\webapps\wt-firebase-deploy\firebase` run:
  `npx -y firebase-tools deploy --only "firestore:rules,storage" --project shareat-system`
  Optional: a gcloud lifecycle rule on the `punch-photos` bucket to delete photos after 3 days.
- **Calibrate the camera on a real tablet at Lipa** before face clock-in is switched on. Until then PIN clock-in is unchanged.
- **Bucket lifecycle:** a storage lifecycle rule replaces any lifecycle already on the bucket. Whether one exists is unknown. Check first.

## Agents

Chain of command: Ian -> BOSS -> all agents. The live list is in `shareat-coord/BOARD.md`.

- **BOSS:** the orchestrator (this role). Opus. Rules, specs and decisions only.
- **ADVISOR:** a peer of BOSS, not under it.
- **TESTER & MERGER:** merges queued PRs on green and deploys.
- **RESEARCH:** all research and discovery (Haiku).
- **AUDIT:** the scheduled audit session.
- **BIBO builders:** hidden scheduled tasks on the third PC, reached over Tailscale (`ssh ianla@100.117.250.5`).
  - They run `claude -p --model sonnet`.
  - Briefs are `C:/shareat/queueN-brief.md`, wrappers `queueNjob.cmd`, registered by `mktasksN.ps1`.
  - Start one with `schtasks /run /tn shareat-queueN`.
  - Next free queue number: **135**.

## Traps that bit this week

- `claude -p` dies after 10 minutes if it waits on itself. Wait at the `cmd` level.
- Account 5-hour and weekly limits, and BIBO reboots, kill jobs. Write RESUME briefs.
- Unquoted heredocs execute backticks.
- Census and guard tests need re-pinning after main moves.
- Audit-catalogue ceilings live in TWO tests (`t402` and `t453`).
- `apps/customer/vitest.config.mts` needs exact `@shareat/core` subpath aliases.
- The laptop main checkout is a stale detached HEAD. Read with `git show origin/main:<path>` and use temp worktrees.
- Never force-push. Never `git worktree remove --force`.

## The paste-ready prompt

```
You are BOSS for shareat-system (Opus: rules, specs, decisions only; Sonnet/Haiku do the work).
Read, in order: CLAUDE.md, docs/RULES.md, docs/HANDOFF-TODAY.md, shareat-coord/BOARD.md,
docs/plans/2026-12-10-boss-plan.md. Adopt the agents list from BOARD.md.
Check BIBO is idle (ssh ianla@100.117.250.5; no queue job running).
Start T-693 + T-694 from C:/shareat/queue132-brief.md. First renumber the partial T-693 work in
C:\shareat\wt-669 from migration 0315 to 0316, and its bible row to the next free (533+).
Then T-695 (docs/tasks/695-one-permissions-table.md), then write the T-696 spec.
Laptop memory cap 90%: CI is the gate, no local typecheck or tests. Never force-push.
```
