# UI UX lane handoff — 2026-12-20

This is the handoff for ONE lane (the "UI UX" session), not for the project. The project handoff is `docs/HANDOFF-TODAY.md`, written by BOSS.

## Where things stand

Branch `uiux/re-audit-dec19` in worktree `C:\Users\ianla\webapps\wt-uiux`, based on main `2261c20a3`. Local commits only; BOSS pushes it and opens the one PR. Seven tasks (T-745 to T-751) are built, audited twice by a Sonnet auditor, and swept on screen twice. The last two commits (997cc30c9, bdb20fb1e) have NOT been seen on screen yet: BIBO queue207 re-checks them.

| Task | What | State |
|---|---|---|
| T-745 | Loading outlines (skeletons) | Built |
| T-746 | Quiet motion | Built |
| T-747 | Find a page, Ctrl+K, Recent | Built |
| T-748 | Dashboard three looks | Built; Classic pixel-same as main |
| T-749 | Empty states sweep (~110 files) | Built |
| T-750 | Raw tables (31 in 24 files) + labels + arrows | Built |
| T-751 | Re-audit report | `docs/reviews/2026-12-19-erp-ui-ux-re-audit.md` |

## Gates

See the wrap-up commit message for the numbers of the final run. Integration tests were never run on this branch; CI on the PR is their first run. No build was made on this machine (BIBO built the two sweep tips).

## Ian's words this session

- 19 Dec: the request itself (re-audit; right on widescreen, tablet, phone; consistent components; 3 dashboard looks with a toggle; better motion, loading and empty states; speed and easier navigation above all). Quoted in each `docs/tasks/745..751-*.md`.
- 19 Dec: "I'll run it" (the speed runbook). Done 20 Dec: `webapps\speed-2026-12-19.log`, `webapps\top-queries-2026-12-19.csv`. BOSS owns T-704 from here.
- No new design ruling was made. Nothing is unrecorded.

## Pick up here

1. Read `C:\shareat\uiux-recheck-report.txt` (BIBO queue207) when BOSS copies it back. Fix what fails with one Sonnet builder, then send BOSS the new tip.
2. If the owner and wastage forms fail to save on this branch but save on main, that is a blocker for the PR. This branch did not change form or action wiring, so check the shared Table/LinkRow/Button changes first.
3. PR body must list: audit findings fixed and left; tables left raw and why (T-750 note); integration tests not run locally; the `integration/t638` pinned string change; the PagedTable scroll-wrapper side effect.

## Ian's to decide (not decided)

- Dashboard "By channel" empty box: keep it as on main (dashed, rounded), or make it match the new plain empty states. Changing it means Classic is no longer pixel-same. Recommendation: change it in a later small task, after this PR.
- Loading outline per section (a `loading.tsx` in each section so record and form pages show their own outline). Recommendation: do it inside T-704, which already plans skeletons for the slow pages.
- Install Impeccable skill v4.2.3 (Ian's step).

## Not done

- Speed: nothing in this branch makes pages load faster. T-704 (BOSS) does that.
- Only the ERP was covered. POS, the customer app and the website were not audited.
- 5 plain tables not converted: `ap/suppliers/page`, `ApAging`, `ArAging`, `PlatformAging`, `settings/pos-link`.
- Design-checklist parts A and B against screenshots: done for the failing pages only, not for all 269 shots.

## Traps

- The main checkout `webapps\shareat-system` is shared and sits on a stale branch. Never switch, stash or clean it. Work only in `wt-uiux`.
- Never `git worktree remove --force` or delete a worktree folder.
- `next dev` does not run on this machine (DEF-401). Screens are checked on BIBO.
- Three unit files fail only under full-suite load (`pos-till-doors`, `t502-s4-item-import`, `t527b-orders-fixes`); they pass alone.

## Paste-ready prompt

```
You are the UI UX lane on shareat-system, reporting to BOSS. Read
C:\Users\ianla\webapps\wt-uiux\docs\reviews\2026-12-20-uiux-lane-handoff.md, then
docs/reviews/2026-12-19-erp-ui-ux-re-audit.md (last two sections). Work only in the worktree
C:\Users\ianla\webapps\wt-uiux (branch uiux/re-audit-dec19). Do not push; BOSS pushes and opens the PR.
First job: read the BIBO re-check report (ask BOSS where it is) and fix what it fails.
```
