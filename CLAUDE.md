# Shareat System

> ### 👉 New machine or fresh session? Run **`/handoff`**, or read [`HANDOFF.md`](./HANDOFF.md).
> It walks the full cold start: toolchain, cloning the reference repo, installing
> PostgreSQL, configuring `.env.local`, verifying the build, and what to work on next.

### 👉 Start with [`docs/RULES.md`](./docs/RULES.md) — every operating rule in one page.

**Then read [`PROJECT_BIBLE.md`](./PROJECT_BIBLE.md) in full before deciding anything.**
RULES.md is a digest that cites the bible for every rule; the bible wins any disagreement.

> Also read [`docs/GLOSSARY.md`](./docs/GLOSSARY.md) before naming anything. Several field
> names in this domain mean the opposite of what they look like — `dineInSales` is
> package-only, `takeOutSales` is a residual, `receiptSeq` is not a monotonic key.
>
> [`AGENTS.md`](./AGENTS.md) is the same orientation for non-Claude agents.

It is the authority on this project: architecture, execution model, data conventions,
security model, phase plan, and the landmines carried over from ERP-rebuild. It
outranks any habit, any prompt, and any preference of your own. If your task conflicts
with it, stop and say so — do not proceed and do not amend the bible yourself unless
you are acting as the Opus planner.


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

## ⭐ What am I doing? — read THIS, not everything

A task-to-document router. **Most work needs two or three of these, not the whole `docs/` tree.**

| If you are… | Read |
|---|---|
| **Starting cold / resuming** | `HANDOFF.md` — the resume point: what is done, what is in flight, what is next |
| **About to write any code** | `docs/RULES.md` (one page) — then the bible sections it cites for your area |
| **Naming a field, table or type** | `docs/GLOSSARY.md` — **first, always.** Several v1 names mean the OPPOSITE of what they look like |
| **Posting anything to the ledger** | `docs/POSTING-PATTERNS.md` — 41 verified examples. **Look it up; do not decide** |
| **Adding a table** | The build will stop you until you classify it in `packages/db/src/cutover/classification.ts` AND `packages/db/src/rls/registry.ts`. That is the guard working. **The migration is hand-authored** — `db:generate` is retired and says so (DEF-242); the checklist is `docs/decisions/ADR-012-hand-authored-migrations.md` §5 |
| **Adding a capability or a permission** | `docs/decisions/CAPABILITY-MATRIX.md` — and every ✅ needs a test proving the ✗ fires |
| **Asking “why is it like this?”** | `PROJECT_BIBLE.md` **§13**, the decision log — 164 rows, newest last. Then `docs/decisions/` for the ADRs |
| **Asking “what does v1 do?”** | `docs/discovery/` — 25 read-only findings. **Read v1 as REQUIREMENTS, never as design** — and follow the four-step method (**§1.2d**): study v1 → write down its GOAL → count the live data → design v2 to beat that goal |
| **Asking “what is already broken?”** | `docs/DEFECTS-REGISTER.md` — 790 entries (1 Nov 2026) |
| **Picking up a task** | `docs/tasks/NNN-*.md`, and `docs/plans/phase-2-source-documents.md` for the sequence |
| **Wondering what the business does that we have not covered** | `docs/CAPABILITY-GAPS.md` |

> **`PROJECT_BIBLE.md` and `docs/POSTING-PATTERNS.md` both open with a line-range table of
> contents.** Read the index, then `offset`/`limit` to the one section you need — neither is meant
> to be read whole, and the ranges are build-verified so they cannot misdirect you.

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

### ⭐ Orchestrated sessions hand over at every MILESTONE — Ian, 2026-09-07

When one session ORCHESTRATES worker sessions on this tree (the global `/orchestrator` skill), the
orchestrator is the only session that must stay small. **At every milestone** — a task complete, a
phase closed, the day's goal reached, or the tree clean with every lane at a task boundary — the
orchestrator: (1) brings each lane to a clean stopping point (typecheck clean, "WIP: what exists /
stubbed / next"), commits that WIP visibly, pushes; (2) runs `wrap-up`, rewriting
`docs/HANDOFF-TODAY.md` **as the next orchestrator's prompt** — naming every live agent session
(`ListAgents` name, lane, lane DB, spec, next slice); (3) makes `docs/ROADMAP.html` true and
republishes Ian's status board; (4) hands over. **Worker lanes stay alive and are re-adopted; only
the orchestrator is cleared.** Goal: low session memory, so each orchestrator works at full speed.
The roadmap and the board are updated at **every commit**, not only at wrap-up.

**Lanes run on Sonnet unless the slice is planning, a spec, or review — Ian, 2026-09-08 (bible
§3.1a, row 184).** Every subagent a lane dispatches for Sonnet-able work passes `model: "sonnet"`
regardless.

⛔ **Check the model before EVERY subagent — Ian, 2026-10-14, re-stated 2026-10-22 after it was missed.**
**Haiku**: discovery, greps, file lookups, census/count bumps, mechanical sweeps, simple test/fixture
fixes. **Sonnet**: builders, testers, auditors (always Sonnet on money, auth or schema code). **Opus**
(the main session): specs, rulings, verification only — it does not write implementation code itself.
Always pass `model` explicitly; never let a subagent inherit Opus.

⭐ **As of 2026-09-09 all four lane terminals run `opusplan`, and that changes the mechanism.**
`opusplan` selects Opus **in plan mode** and Sonnet otherwise, so row 184 is now automatic — nobody
types `/model` and no banner is needed. ⛔ **The catch, and it is load-bearing: a spec written as
ordinary work gets SONNET.** Specs are where Opus has repeatedly earned its cost on this project
(one lane caught that a proposed bible mnemonic contradicted the rule beneath it *while
specifying*; another named three green-but-broken traps before writing a line). **So the briefing
must tell the lane to write its spec IN PLAN MODE and exit plan mode to build.** A lane that
specs outside plan mode has silently downgraded the most valuable half of its work.

⭐ **Say when a lane is SAFE TO CLEAR, in that lane's own terminal — Ian, 2026-09-09 (bible row
187).** From outside, "idle" and "safe to clear" look identical and are not the same thing. At a
milestone the orchestrator sends each lane a notice stating *why* it is safe: nothing in flight ·
no uncommitted work of its own in the shared tree · no lane state that lives only in the session ·
its lane database survives and is re-attachable by name · the commit its work landed in. A lane
that is **not** safe is told so plainly, with what must happen first. Because lanes are now cleared
and re-spun rather than re-adopted, **`docs/HANDOFF-TODAY.md` is written for a COLD start** — it
briefs a session that has never seen this project, not one being reminded.

**Not to be confused with `/daily-review`**, which is a critic: it reviews a diff for defects, works
on a branch, and never touches `main`. This one is a closer.

## The 60-second version

- **Postgres owns the truth. A device keeps only a short offline queue and a snapshot.**
  Every entity's authoritative state lives in PostgreSQL. The POS is a `/pos` module of the
  ERP; offline it sells from the tablet's own outbox and posts to the server (bible row 430).
  No Firebase in v2 (row 280); the clock terminal still uses Firestore until its own move.
- **Shareat System is a re-platform of `C:\Users\ianla\webapps\ERP-rebuild`, not a rewrite.**
  Same product, same business rules, new persistence layer.
- **`ERP-rebuild` is READ-ONLY.** Never edit it, branch it, or run git in it.
- **Never touch `C:\Users\ianla\webapps\inactive projects`.**
- **ERP v2 goes live together with POS v2, store by store, Lipa first (bible row 523).** Never build or revive a POS v1 bridge; the 06:00 v1 day import stays only as a testing aid until go-live.
- **Opus plans, Sonnet codes.** No implementation without a written task spec in
  `docs/tasks/`.
- **Port 9008** for the dev server, **5435** for local Postgres. Nothing else.
- 🚫 **NEVER BUILD ON EITHER DROPLET, AND KNOW WHICH IS WHICH (DEF-238).** Our production host is
  **`159.223.46.224`** — `erp2.shareat.net`, the `shareat-erp` service. The old *shared* droplet is
  **`159.223.78.207`** (ERPNext + the POS archive DB); this project has never run there and `/srv`
  is empty on it. Until 2026-09-08 every document here called the old box "the production droplet"
  and named the real one nowhere, which is both how a diagnosis went to the wrong machine and how
  someone could build on the right one in good conscience. No `next build`, no
  compile step, ever. It has 4 GB RAM and runs the app; a build OOMs the box. **Builds run
  in CI; the server receives a finished artifact only.** Build once, deploy many.
- **Locally, stop the dev server before `npm run build`** — the build clobbers the `.next`
  the dev server is serving, producing unstyled pages and phantom errors.

## Where things live

| Path | What |
|---|---|
| `HANDOFF.md` | Cold-start guide for a new machine or fresh session |
| `docs/RULES.md` | **Every operating rule on one page** — the fastest way to start working |
| `PROJECT_BIBLE.md` | The authority. Wins any disagreement. |
| `docs/CROSS-APP-MAP.md` | **Living map** of every seam between POS / ERP / CUSTOMER / Website |
| `docs/CAPABILITY-GAPS.md` | **What the business does that the plan does not cover** — 33 unowned capabilities |
| Code map | **Read-only for everyone except BOSS.** Main map `C:\Users\ianla\webapps\shareat-map-src\graphify-out\graph.json`; how to query it, and its limits, in `C:\Users\ianla\webapps\shareat-system-graph\README.md`. Stale or wrong: tell BOSS, never refresh it yourself. The file is the truth, the map is a pointer (bible row 481) Query it: `graphify query "..." --graph C:\Users\ianla\webapps\shareat-map-src\graphify-out\graph.json --budget 3000` — confirm in the real file. |
| `docs/DEFECTS-REGISTER.md` | Gaps and bugs found in the reference repos, fixed here, never at the source |
| `docs/GLOSSARY.md` | **Read before naming anything** — several field names mean the opposite of what they look like |
| `docs/discovery/` | Read-only findings from ERP-rebuild |
| `docs/plans/` | Phase plans |
| `docs/tasks/` | Task specs — one per unit of implementation work |
| `docs/decisions/` | ADRs |
| `packages/db/schema/` | Drizzle tables — the only place tables are defined |
| `packages/db/migrations/` | Generated SQL, committed, never edited after apply |
| `packages/etl/` | Firestore -> Postgres ETL, the specimen corpus, and the replay harness |
| `packages/db/src/repo/` | The only place SQL is written |
| `packages/domain/` | Business rules; owns transactions |
| `packages/domain/sync/` | Firestore publisher (mirror) + ingestor (inbox) |
| `packages/auth/` | The single `authorize()` module |
| `packages/core/` | money · datetime · logger · env — shared by every front-end |
| `apps/erp/` | ERP front-end, port 9008. `apps/{customer,website}` reserved (POS v2 is `/pos` inside `apps/erp`; the old Firebase POS app folder was deleted 26 Nov 2026, tag `archive/apps-pos-final`) |

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
