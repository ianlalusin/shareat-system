# Shareat System — start here

**You are an AI agent working in this repository.**

1. Read **[`docs/RULES.md`](./docs/RULES.md)** — every operating rule on one page.
2. Then read **[`PROJECT_BIBLE.md`](./PROJECT_BIBLE.md)** in full before deciding anything.

RULES.md is a digest and cites the bible for every rule. **The bible wins any
disagreement** — if they differ, RULES.md is stale and that is a bug.

## Which role are you?

| You are | When | Your part |
|---|---|---|
| **BOSS** | Ian opened you as the main chat (any app, Antigravity included) | Plans, writes specs, reserves numbers, reviews, merges, talks to Ian. Writes no feature code itself |
| **Builder** | You were given a spec or a work order | Builds it in its own worktree and branch, commits, reports. Never merges |
| **Auditor** | You were asked to review a branch | Reads only. Always a **fresh** chat or subagent, never the one that built it |

**BOSS starts here:** `C:\Users\ianla\webapps\shareat-coord\antigravity-move\START-HERE.md` (private, on Ian's
laptop: what is running, what waits, every standing ruling), then `shareat-coord\BOARD.md`.
Never copy anything from `shareat-coord` into this repository: **this repository is public.**

`.claude/skills/*/SKILL.md` and `.claude/agents/*.md` are plain instructions for every app, not only
Claude Code. If your app does not load them itself, open the file and follow it: `wrap-up`,
`daily-review`, `knowledge-intake`, and the helpers `shareat-builder`, `shareat-auditor`,
`shareat-planner`, `shareat-sweeper`. A tool they name that you do not have: do the step by hand and say so.

This file exists so that any agent — Claude Code, Codex, Antigravity, Cursor, or anything else — lands on
the same rules. It is a pointer, not a second source of truth. **`PROJECT_BIBLE.md` is the
authority**; if this file and the bible ever disagree, the bible wins and this file is a bug.


## ⭐ What am I doing? — read THIS, not everything

A task-to-document router. **Most work needs two or three of these, not the whole `docs/` tree.**

| If you are… | Read |
|---|---|
| **Starting cold / resuming** | `HANDOFF.md` — the resume point: what is done, what is in flight, what is next |
| **About to write any code** | `docs/RULES.md` (one page) — then the bible sections it cites for your area |
| **Naming a field, table or type** | `docs/GLOSSARY.md` — **first, always.** Several v1 names mean the OPPOSITE of what they look like |
| **Posting anything to the ledger** | `docs/POSTING-PATTERNS.md` — 41 verified examples. **Look it up; do not decide** |
| **Adding a table** | The build will stop you until you classify it in `packages/db/src/cutover/classification.ts` AND `packages/db/src/rls/registry.ts`. That is the guard working |
| **Adding a capability or a permission** | `docs/decisions/CAPABILITY-MATRIX.md` — and every ✅ needs a test proving the ✗ fires |
| **Asking “why is it like this?”** | `PROJECT_BIBLE.md` **§13**, the decision log — 164 rows, newest last. Then `docs/decisions/` for the ADRs |
| **Asking “what does v1 do?”** | `docs/discovery/` — 25 read-only findings. **Read v1 as REQUIREMENTS, never as design** |
| **Asking “what is already broken?”** | `docs/DEFECTS-REGISTER.md` — 790 entries (1 Nov 2026) |
| **Picking up a task** | `docs/tasks/NNN-*.md`, and `docs/plans/phase-2-source-documents.md` for the sequence |
| **Wondering what the business does that we have not covered** | `docs/CAPABILITY-GAPS.md` |

> **`PROJECT_BIBLE.md` and `docs/POSTING-PATTERNS.md` both open with a line-range table of
> contents.** Read the index, then `offset`/`limit` to the one section you need — neither is meant
> to be read whole, and the ranges are build-verified so they cannot misdirect you.

## WARNING — the four reference repos, their real names, and the trap

Docs call these "v1", "the legacy ERP", or "the reference repos". **None of them is named
`v1` on disk.** Worse, one is named as if it were this project:

| Referred to as | Actual path | Notes |
|---|---|---|
| **v1 · the legacy ERP** | `C:\Users\ianla\webapps\ERP-rebuild` | **The name lies.** This is the OLD, live production ERP. It is **NOT** the rebuild, despite being called `ERP-rebuild` |
| **POS** | `C:\Users\ianla\webapps\POS` | Live. Branch `sev5_advanced` |
| **CUSTOMER** | `C:\Users\ianla\webapps\CUSTOMER` | Live. Diner app |
| **the Website** | `C:\Users\ianla\webapps\Shareat Website` | Live. Astro — note the space in the folder name |
| **THIS project** | `C:\Users\ianla\webapps\shareat-system` | The rebuild. The only repo you write to |

**All four references are READ-ONLY. This project is the only one you write to.**

**Reading them needs no permission and no announcement.** Read freely and often — you cannot
break anything by reading, and guessing what the old system does is far more dangerous than
opening it. Read them as *requirements*, not as design (bible section 1.2b).

## The five things that will get you in trouble

1. **All four reference repos are READ-ONLY** — `ERP-rebuild`, `POS`, `CUSTOMER`,
   `Shareat Website`. Never edit, branch, or run `git` in them. Copy from them; keep what is
   clean, clean what is not, omit what is not needed, add what is missing. A defect you find
   there is **logged in [`docs/DEFECTS-REGISTER.md`](./docs/DEFECTS-REGISTER.md) and fixed
   here**, never patched at the source.

   **Read them freely — but read them as REQUIREMENTS, not as design** (bible §1.2b). Every
   feature exists because the business needed it enough to build it, and staff use it daily.
   The code may be wrong in its details; the *need* is proven. **They are authoritative about
   WHAT the business needs and never about HOW to build it.** So: do not dismiss a feature
   because its implementation is poor, and do not faithfully reproduce a flaw because "v1 is
   the oracle". **If a feature looks pointless, ask — never delete.**
2. **Never touch `C:\Users\ianla\webapps\inactive projects`** — retired work. Exclude it from
   every recursive search.
3. **An app may never import from another app.** Apps depend on `packages/`; packages never
   depend on apps. Breaking this silently rebuilds the coupling ADR-003 deleted.
4. 🚫 **Never build on EITHER droplet — and know which is which (DEF-238).**
   **`159.223.46.224` is OUR production host** (`erp2.shareat.net`, the `shareat-erp` service,
   `/srv/shareat-shared/.env.local`). **`159.223.78.207` is the OLD SHARED droplet** (ERPNext +
   the POS archive DB) — this project has never run there and `/srv` is empty on it. Both are
   4 GB boxes and a build OOMs either. **Builds run in CI; the server receives a finished
   artifact.** Name the machine *and* its role every time: an IP with no role attached is what
   sent a live diagnosis to the wrong box on 2026-09-08.
5. **Locally, stop the dev server before `npm run build`** — the build clobbers the `.next`
   the dev server is serving, producing unstyled pages and phantom errors.

## Where to look

| Question | File |
|---|---|
| What are the rules? | `PROJECT_BIBLE.md` — **the authority, read in full** |
| What does this word mean? | [`docs/GLOSSARY.md`](./docs/GLOSSARY.md) — **read this before naming anything.** Several field names in this domain mean the opposite of what they look like |
| What is already broken? | [`docs/DEFECTS-REGISTER.md`](./docs/DEFECTS-REGISTER.md) |
| Why is it built this way? | `docs/decisions/` (ADRs) and bible §13 (the decision log) |
| How do the four apps connect? | [`docs/CROSS-APP-MAP.md`](./docs/CROSS-APP-MAP.md) |
| Where does X live, what depends on it? (code map) | **Read-only for everyone except BOSS.** Main map `C:\Users\ianla\webapps\shareat-map-src\graphify-out\graph.json`; usage and limits in `C:\Users\ianla\webapps\shareat-system-graph\README.md`. Stale or wrong: tell BOSS, never refresh it yourself. Confirm in the real file (bible row 481) Query it: `graphify query "..." --graph C:\Users\ianla\webapps\shareat-map-src\graphify-out\graph.json --budget 3000` — confirm in the real file. |
| What am I building next? | `docs/plans/` and `docs/tasks/` |
| I am starting cold on a new machine | [`HANDOFF.md`](./HANDOFF.md) |

## How work is done here

- **Opus plans, Sonnet implements.** No implementation without a written task spec in
  `docs/tasks/` (bible §3). A spec names the exact files you may touch — **stay inside it**,
  and if you must go outside, say so explicitly in your report.
- **Pick the model for the task** (bible §3.1a). **Sonnet** is the default for delegated work:
  code reading, discovery, executing a spec, writing tests. **Opus** plans, reviews, and makes
  decisions. **Fable** is reserved for two cases only — a bug that has already survived a
  deliberate Opus pass, and genuinely intricate data-shape design. *"It was hard"* is not the
  bar for escalation; a systematic pass must have been made and failed. Equally, do not spend
  Opus on what Sonnet does well.
- ⛔ **Check the model before EVERY subagent** (Ian, 2026-10-14, re-stated 2026-10-22). **Haiku**:
  discovery, greps, lookups, count bumps, mechanical sweeps, simple test fixes. **Sonnet**: builders,
  testers, auditors (always on money, auth or schema). **Opus**: specs, rulings, verification only;
  it does not write implementation code. Always set the model explicitly; never inherit Opus.
- **Research before planning** (bible §3.6). A new phase or module, or any data shape that is
  expensive to undo, gets a bounded research pass into how mature systems solve it *before*
  the plan is written — with a document under `docs/discovery/`. Research **informs**; it
  does not decide. The target is the midpoint (§1.1), so the output must name what we are
  **not** adopting and why, or it becomes a shopping list.
- **Tests before implementation**, and integration tests run against a **real** PostgreSQL,
  never a mock.
- **Verify, do not claim.** Run the command and report its actual output. A task reported
  complete with a failing gate is worse than one reported blocked.
- **Report spec defects; never silently work around them.** If a constraint cannot be built as
  specified, say so with the real error rather than substituting a weaker rule.
- ⭐ **Log what you see, even when it is not your task** (bible §13 row 164). A bug, gap or flaw
  you notice **in passing** — while reading v1 to trace a field, or check how a screen behaves —
  is written down before you move on. *"I wasn't tasked with that area"* is not a reason to skip
  it: one row costs nothing, and you are the only person who will ever have that context.
  **Verification is not required to log** — mark it `reported` and move on.
  **Three doors, and the wrong one buries the finding:**
  v1 does it **wrong** → [`docs/DEFECTS-REGISTER.md`](./docs/DEFECTS-REGISTER.md) sections A–D,
  citing `file:line` ·
  v1 does it and **no phase of the rebuild owns it** →
  [`docs/CAPABILITY-GAPS.md`](./docs/CAPABILITY-GAPS.md), because a gap is not a defect and the
  register cannot express *"nobody has this"* ·
  **Shareat System itself** is wrong → `DEFECTS-REGISTER.md` **section E**.
- **Definition of done** is bible §9: typecheck clean · unit tests · integration tests against
  real Postgres · **smoketested in the running app** · build succeeds with the dev server
  stopped · self-reviewed · committed.

> The smoketest is not ceremony. A green build and green tests have already shipped an app
> that could not start.

## Merging, pushing and machines (Ian's standing rules)

- **Merge every green PR without asking, one at a time** (Ian, 29 Oct 2026). Green means every check
  passed on the PR's current head and it is 0 commits behind `main`. A merge deploys: wait for Deploy and
  check `https://erp2.shareat.net/api/health` shows the new commit before the next one.
- Never `gh pr merge --auto` (it skips the checks with Ian's login), never force-push, never `--no-verify`.
- **Migrations merge in number order.** A lower number merged after a higher one is silently skipped.
- Money, permission, stock and schema work gets an auditor's read-only pass before its PR is queued.
- Before a PR, run ALL of `tests/unit`: the repo-wide guards there are what builders miss.
- Builds and tests run on the PC named BIBO first. On the laptop: one builder, single test files, never above
  90% memory. The PC named DELL takes light work only.
- Never print a value from `.env.local`, a database address, or any part of a password, even masked.
- No agent reads or writes production data. Ian types server steps himself.
- Files are LF. Check that a changed file holds no CR and no literal backspace byte (`\x08`).

## Screens (Ian's standing rules; a guard test holds most of them)

- Build from the shared parts in `apps/erp/src/components/ui`. Fix a shared part once, never page by page.
- Compact: no spare white space. Lists are tables on desktop and tablet, cards only on phones. Square table corners.
- Buttons: 1 or 2 words, side by side, no arrows, at most 3 controls on a row. One Edit per record, saved all or nothing.
- The busiest card comes first. Long explanations sit behind the "!" circle; errors, amounts and warnings stay visible.
- No business setting is hard-coded: each has a screen to change it. PIN length and lockouts are the fixed exception.
- Say "check the internet" only when the device is offline. Otherwise show the server's own refusal.
- Look at the real screen at desktop and 390 px before calling it done, and show Ian a picture.

## Next.js here is newer than your training

APIs, conventions and file structure may differ. Read the guide in `node_modules/next/dist/docs/` before writing
code, and heed deprecation notices.

## Layout

```
packages/   core (money·datetime·logger·env) · db (schema·migrations·client)
apps/       erp 9008 · customer 9010 · website 9007
docs/       decisions/ · discovery/ · plans/ · tasks/
```

Ports are reserved and never shared. Never pass a different `-p`.

## ⭐ Building from a work order

If you were pointed at a **work order** (Ian, 2026-11-06), you are a **builder**. The work order is
your whole brief, written so you need no memory of this project. The format is
[`docs/tasks/WORK-ORDER-TEMPLATE.md`](./docs/tasks/WORK-ORDER-TEMPLATE.md), and the builder's
standing prompt is `C:\Users\ianla\webapps\shareat-coord\work-orders\FREEBUFF-PROMPT.md`.

**Work orders live outside git, in one folder per status:**
`C:\Users\ianla\webapps\shareat-coord\work-orders\` → `open\` (waiting) · `current\` (being built) ·
`done\` (PR opened). A work order is in exactly one folder and is **moved, never copied**.

1. Take the lowest T-number in `open\` whose risk class is low or medium.
2. **Claim it by moving it to `current\`.** The move is the lock: if it fails, another builder has
   it, so pick again. Write "Claimed by <app> <model>, <date time>" at its top.
3. Create your worktree and `wo/` branch from `origin/main`, exactly as the work order names them,
   and run a real `npm ci` there.
4. Copy the work order into the worktree as `docs/tasks/NNN-short-name.md`, so the PR keeps it.
5. Build, run every listed check, and paste the real output under **Builder notes**.
6. Push and open **one** PR with the T-number in its title, ending "Built by <app> <model> from a
   work order".
7. Move the work order to `done\` with the PR link at its top.

| Step | Who |
|---|---|
| Writes the work order into `open\`, reserves its numbers on the board | Opus planner (BOSS or a spec lane) |
| Claims it, builds it in its own worktree and `wo/` branch, opens one PR, moves it to `done\` | **You** (today: DeepSeek) |
| Runs CI on the PR | GitHub |
| Audits open PRs' diffs, **before** they are queued, and posts its findings as one PR comment headed "Codex audit" (not a file in `shareat-audits\OPEN`; Ian, 11 Nov) | Codex |
| Fixes the audit findings on the same branch, then verifies | a Claude Sonnet fixer, verified by Opus |
| Merges, one at a time, then deploys | BOSS's merge queue only |

**Your hard limits** (the work order's §7 has the full list):
- Work **only** in your own worktree on your own `wo/` branch. Never work in the shared checkout
  `C:\Users\ianla\webapps\shareat-system`.
- Touch only the files the work order lists.
- Your job ends at **one opened PR**. Never merge, rebase or push anyone else's branch, deploy, or
  enable auto-merge.
- Never invent a migration, DEF, task or bible row number, and never edit `PROJECT_BIBLE.md` or
  `shareat-knowledge/` (local only, git-ignored, bible row 484).
- Never `git worktree remove --force` or `rm -rf` a worktree. It has deleted real source files.
- Money, permissions and database-schema work stay with Claude builders until Ian says otherwise.

Stuck? Write the step, the exact error and what you tried under **Builder notes**, in both the
`current\` file and the repo copy. Push, open the PR as a **draft**, move the work order to `done\`
with "BLOCKED" at its top, and go on to the next one. A blocked report beats a silent workaround.


## ⭐ After EVERY merge: clean up, on the laptop AND on GitHub — Ian, 11 Nov, re-stated 21 Dec 2026

Ian, 11 Nov 2026: after a merge, delete the branch locally AND on GitHub, and remove its worktree.
Ian, 21 Dec 2026: "put to agent file to always cleanup after merge on local and remote".
Applies to every agent and every machine (laptop, BIBO, DELL), straight after the merge, not at wrap-up:

1. Delete the GitHub branch: `gh pr merge --delete-branch`, or `git push origin --delete <branch>`.
2. Remove the branch's worktree folder ONLY with the junction-safe script
   `C:\Users\ianla\webapps\shareat-coord\tools\remove-merged-worktrees.ps1 -Names <folder>`.
   It unlinks every junction/symlink first, verifies none remain, deletes the folder, runs
   `git worktree prune`, and prints the main checkout's deleted-file count (must be 0).
   ⛔ Never `git worktree remove --force` or `rm -rf` a worktree: links into main have deleted main's
   source three times (memory "worktree node_modules junction").
3. Delete the local branch: `git branch -D <branch>` (a squash merge leaves it "unmerged" to git; the
   merged PR is the proof).
4. Drop the lane's scratch database (`shareat_<lane>_test`) once nothing uses it.

Skip a worktree that has uncommitted or unpushed work, or that another live session still owns, and say so.
A worktree that belongs to a scheduled job (e.g. `wt-askerp`) is not a merge leftover.

## ⭐ Ian's closing line — "wrap up today's work"

**When Ian says *"wrap up today's work"*, run the `wrap-up` skill** (`.claude/skills/wrap-up/`).
It is his closing ritual for **every** AI agent on this project, and it is not optional politeness:

| It does | Because |
|---|---|
| Summarises since the last wrap-up | The next session starts informed, not cold |
| Runs the real gates and reports real numbers | *"Verify, do not claim"* (§3.4a) |
| **Records every decision Ian made** in the bible / register / task doc | ⭐ **A decision that lives only in a transcript is lost** |
| Commits and pushes everything | Uncommitted work is invisible work |
| Writes `docs/HANDOFF-TODAY.md` | The paste-ready prompt for whoever picks this up next |

⚠️ **If the gates are red it still commits and pushes** — and the handoff opens with a
`⛔ THE BUILD IS RED` banner. Losing work is worse than visible red on a `main` nothing deploys
from.

**Not to be confused with `/daily-review`**, which is a critic: it reviews a diff for defects, works
on a branch, and never touches `main`. This one is a closer.

## Communication rules (Ian)

- **Use plain words** (Ian, 2026-10-13: beginner coding knowledge). Explain a technical term the first time. Say what a
  thing means for the business. When he must decide: the options, what each changes, and which you recommend.
- **Be concise.** Lead with the point, the problem, or the decision. No fluff, no recaps, no over-explaining.
- **Flag token-heavy approaches first.** If a request will burn more tokens than a cheaper alternative, stop and give the cheaper option with a 1-line trade-off so Ian can pick.
- **Teach non-negotiable standards.** Ian is self-taught (vibe coding). Whenever a request touches a non-negotiable practice or risks data, money, security, or integrity, call it out briefly: what the standard is, why it matters, and the safe way.
