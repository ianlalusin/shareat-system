# Handoff — 2026-12-19

> Written for a COLD start: it briefs a session that has never seen this project. Read `CLAUDE.md`, `docs/RULES.md`, then this file.

## Where things stand

Everything built on 18–19 Dec is merged and live on erp2 (health 200). The merge queue is empty.
Ask ERP now knows the 18–19 Dec rulings, and a daily scheduled task keeps its knowledge current.
Lipa switches to ERP v2 on Mon 1 Feb 2027 (last v1 day Sun 31 Jan).

## Gates at `79229486e` (main, CI run on #600)

- CI green: typecheck · unit 997/997 test files · integration 1 511/511 · integration 2 510/510 · build · customer app build.
- Deploy green, health 200.
- No local gates were run: the laptop memory cap forbids local whole-repo typecheck and suites. CI is the gate.

## What happened this session

Merged and deployed (each with deploy + health check):

| PR | What |
|---|---|
| #589 | T-742 — refunds / deposit refunds / kept deposits approved from the ERP **POS fixes** page (W-01 option A) |
| #597 | DEF-1033 step 2 — drop `pos_terminals.receipt_paper_mm` (migration 0353); replaced #591 |
| #593 | T-744 — hand-filed overtime pays in full, max 12 h a day |
| #594 | DEF-1036 — test clock pinned; the real defect stays open (LOW) |
| #598 | T-744b — slicer days earn no overtime; replaced #595 |
| #599 | T-744c — changing a day to slicer clears its overtime; replaced #596 |
| #600 | Bible rows 562–568 + Ask ERP knowledge rebuild |
| (this PR) | Wrap-up: rows 569–570, register, roadmap, this handoff |

Ian's decisions and where they are recorded:

- Overtime 1A (pays in full) and 12 h fixed ceiling → bible row 564.
- Rota is a default only; late/OT against the shift worked; grace is the per-store `late_grace_minutes` setting; the 39 never-punching clock names are resigned → row 565.
- Slicers earn no overtime → row 566.
- Lobby limits editable → row 567 (T-741).
- PIN rules fixed constants → row 568; T-741 spec line updated.
- Build order BIBO → laptop → DELL light → row 569.
- Column drops in two merges (expand/contract) → row 570.

Register: DEF-1034 flipped to fixed (#577). New DEF-1037 (LOW): `t390-s5-opening-web` flake on "4321" in a random item name.

Roadmap: Phase 4 gained the wave "Pay from the clock file, 18–19 Dec" (T-743, T-744, T-744b, T-744c).

Scheduled task **"Daily: update Ask ERP knowledge"** (06:00 daily, `~/.claude/scheduled-tasks/ask-erp-knowledge-daily/`). Its state file is `webapps/shareat-coord/ask-erp-knowledge-state.json`. The first run backfills the manual and glossary from 5 Dec. It opens a `docs/ask-erp-YYYY-MM-DD` PR and merges on green.

## Pick up here

1. **Check the first daily Ask ERP run** (about 06:06 on 20 Dec). Read its PR diff against the real screens before trusting it.
2. **Send Ian customer-app screenshots** (owed since #590).
3. **W-01 later slices:** remove the POS after-sale buttons and PIN once Ian has seen `/pos-fixes`. Deposit void has no UI yet.

Cleanup still owed (no force, ever; use the safe worktree script):
- Laptop worktrees `webapps/wt-572` … `wt-587`, `wt-591m` (this one, after this PR merges), `wt-payout-inline`, `wt-nits`, and the merged `agent-*` worktrees under `.claude/worktrees/`.
- BIBO worktrees `wt-t743`, `wt-t744`, `wt-d741`, `wt-t744b`, `wt-t744c`, and their scratch DBs (`shareat_q190_t742_test`, `shareat_t743_test`, `shareat_t744_test`, `shareat_d741_test`, `shareat_t744b_test`, `shareat_t744c_test`, `shareat_test_t742d`).
- Graphify map refresh and `npm ci` in main: not done this wrap-up.
- The main checkout sits on the old branch `docs/settings-simplification` (commit bee24f067, not on main). Leave it until Ian says what to do with that study.

## Do not decide these alone — they are Ian's

- How to pay office staff on the payslip sheet who never clock in (Ian, Lorie Jane, Loravelle, Franco, Wendel, Rico, Margareth). No recommendation yet; ask.
- A table-change reasons screen: recommend yes, same pattern as T-741 reason lists.
- DEF-1035: drop or revive `lobby_entry_lines`. Recommend drop (two merges, row 570).
- Lobby report after 1 Feb.

Tell Ian at Lipa: save the Printer screen once on each POS tablet; look at `/pos-fixes`; delete the 39 resigned names from the clock device.

## Traps that have actually bitten

- **Stacked PRs conflict after a squash merge.** Cherry-pick the PR's own commit onto `origin/main`, open a replacement PR, close the old one, tell AUDIT. Never force-push.
- **The merge watcher must retry on BLOCKED** just after a push (checks not created yet). Fixed in the scratch `wpr.sh`.
- **DEF-1037 flake** fails integration 1 now and then; `gh run rerun <id> --failed` passes.
- **DEF-1036:** a business rule saved 00:00–04:00 Manila reaches the POS snapshot only at 04:00.

## The paste-ready prompt

```
You are BOSS for shareat-system (C:\Users\ianla\webapps\shareat-system). Read CLAUDE.md,
docs/RULES.md, then docs/HANDOFF-TODAY.md. Main is green and live at the #600 merge plus the
wrap-up PR. First: check the first "Daily: update Ask ERP knowledge" run's PR against the real
screens, then work "Pick up here" in order. Keep BIBO busy first, laptop second, DELL light only.
```
