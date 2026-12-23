# Handoff — 2026-12-21

> Written for a COLD start: it briefs a session that has never seen this project. Read `CLAUDE.md`, `docs/RULES.md`, then this file.

## Where things stand

Everything built on 20–21 Dec is merged and live on erp2 (health 200, Deploy 50707827559). The merge queue is empty.
v2 runs on Firebase project `shareat-system` from a clean slate (T-625). Tablets link by QR with approval, and Ian linked a real tablet on 21 Dec.
Nobody uses v2 until Lipa switches on Mon 1 Feb 2027 (bible row 596), so no v2 item is urgent.

## Gates at `9ac86a0fc` (main, CI on #621)

- CI green: typecheck · unit · integration 1 · integration 2 · build · customer app build. unit 1041/1041 test files (+1 customer); integration 1 521/521 (+6); integration 2 520/520 (9094 tests, 1 todo).
- Deploy green, health shows `9ac86a0fc`; `/`, `/menu`, `/menu/flavours`, `/settings/tablets`, `/settings/ai-hub`, `/sign-in`, `/clock` return 200.
- No local whole-repo gates: the laptop memory cap forbids them. CI is the gate.
- Two flaky tests seen on CI tonight, both passed on re-run: DEF-1075 (rls policy test, order-dependent) and DEF-1076 (t722 diner menu).

## What happened this session

Merged and deployed, one at a time, deploy + health check between:

| PR | What |
|---|---|
| #604 | DEF-1072 — deploy only this repository's own pushes to main |
| #605, #606 | T-766 S1 + S2 — link a tablet by QR + approval; tablet table with POS and Clock switches |
| #607 | T-763 — dependency updates |
| #608 | T-760 — security audit LOW findings, workflow hardening |
| #609 | T-704 S0 + DEF-1071 — action timing counts statements |
| #610 | T-755 S1 + S2 — offline POS actions keep who did them |
| #611, #619 | Ask ERP knowledge corrections and the daily update (Ian merged #619) |
| #612 | T-756 — customer app browser-safety headers |
| #613 | T-761 S1, S2, b, c — clock with Employee ID + PIN; 5 wrong PINs stop the ID; pool-stall fix |
| #614 | T-764 S1 — "All stores" in the top-bar store picker |
| #615 | T-757 — per-member limits on the customer ordering app |
| #616 | T-704 S1 + S4 — one permissions read per page; DEF-1074 test |
| #617 | T-754 slices 1–3 — staff changes respect rank and every store a person works at |
| #618 | T-759 b + c — safer admin sign-in invites (OFF until a server setting is added) |
| #620 | T-752 — Ask ERP answers from the owners' own manuals (migration 0355) |
| #621 | T-767 + UI UX re-audit — signal icons, row menus, Decide windows |
| (this PR) | Wrap-up: 19 Dec specs (never merged before), bible rows 590–598, DEF-1075..1079, statuses, roadmap, this handoff; DEF-1038 cart-bar fix |

Also done, outside the repo:
- Firebase clean-slate move (T-625) with Ian and ASSISTANT; Ian's super-admin account linked.
- The ERP's Caddy block on the production server: upload size limit 27 MiB and the real client address passed to the app (Ian said "do it yourself"; backup kept on the server).
- The POS APK was downloaded to Ian's laptop for the Padre Garcia and Lipa tablets.

Decisions Ian made, and where they are recorded:
- Wrong PIN: 5 tries, "N tries left", 5 s wait — bible row 586.
- Tablet linking by QR, approval, one tablet table with POS + Clock switches — row 587, T-766.
- "All stores" choice — row 589, T-764.
- Sonnet writes all code — row 594. Leave v1 out — row 595. v2 not urgent — row 596.
- Row controls / Decide windows / tips — row 597, T-767.
- Cashier must be clocked in to sign in to the POS — PLAN ONLY, row 598, `docs/tasks/770-*.md`.
- PR + CI + merge + deploy for every finished piece; then a freeze and this wrap-up — standing practice (coordination board).

Roadmap: updated (new wave "Security audit and sign-in, 19–21 Dec"; T-751, T-767 done).

## Pick up here

1. **Ian's server items, through ASSISTANT** (nothing is urgent, row 596):
   - set `LOGIN_INVITE_FIREBASE_PROJECT_ID=shareat-system` on the server, which turns invites on;
   - add the `DEPLOY_KNOWN_HOSTS` secret, then remove the fallback;
   - storage lifecycle rule for `punch-photos/` (3 days), due 23 Dec;
   - install the tablet nightly timer.
2. **Ian's 21 Dec reports — these jobs MUST be in the next BOSS's plan:**
   - **DEF-1080:** Settings, Face clock-in cannot set Lipa's clock mode (only Malvar is listed). This blocks PIN clock-in at Lipa: the Employee ID + PIN keypad shows only in camera mode.
   - **DEF-1081:** page contents do not follow the top-bar store.
   - **T-771 (bible row 599):** the store comes from the top bar (ERP) or the linked store (tablet). The picker lists only stores the person may access. Tablets show no picker. No form has its own store selector. Map every form first. Spec in plan mode.
   - **DEF-1082 (to confirm):** a cashier sees nothing on Home.
   - **To ask Ian:** add a "Badge + PIN" clock mode (keypad without the camera)? Today PIN comes only with camera mode.
3. **T-770 spec**, in plan mode, Opus. Answer its open questions with Ian first.
4. **Small fixes**: DEF-1075 and DEF-1076 (flaky tests); T-769 (DEF-1079 + scrub the server address from the public repo); DEF-1078 (clock-door concurrency test); the T-767 leftovers list in `docs/tasks/767-*.md`; T-761's remaining slices.

## Do not decide these alone — they are Ian's

- T-764 open choices; T-758 (built: branch `fix/t758-loyalty-card-code`, on GitHub) choices and the diner join secret. T-753 (APK signing keys): merged on 24 Dec; Ian's steps in its spec are still open.
- Play Store / AAB for the customer app (not for staff tablets: recommendation already given).
- Are leavers charged for a till shortage? Can a store manager add another store's staff?
- `/prices`: the per-slot "Change price" for dayparted items moved into the More menu. Keep it?
- T-770: which store's clock-in counts, manager override, offline tablet.
- T-768: Ian creates the private docs repository.

## Leftovers to clean (safe-delete only, never `--force`)

- Laptop worktrees: wt-t761pre, wt-t761m, wt-reaudit, wt-t704m, wt-t754m, wt-t759m, wt-t764m, wt-t757m, wt-t755m, wt-t756m, wt-t752m, wt-t767m, wt-wrap19b (after this PR merges). Two T-761 worktrees hold a copied `.env.local`.
- Scratch databases on 5435: shareat_t761m_test, shareat_t754m_test, shareat_t759m_test, shareat_t752m_test, shareat_t767m_test and older ones.
- BIBO scheduled tasks `shareat-queue198`..`245` and their worktrees and databases.

## Traps that have actually bitten

- **Specs left on an unpushed branch.** The 19 Dec specs sat on a local branch for two days, and their bible rows 571–574 clashed with main's. They are renumbered 590–593 here. Push the wrap-up branch the same day.
- **Merge main into a branch; never rebase.** Census and catalogue numbers = main's + the branch's own; migrations renumber after main's newest.
- **Tests that fake `next/navigation` must provide `usePathname`/`useSearchParams`** wherever a page reaches FormModal (T-767).
- **Never build on either droplet.** Builds run in CI.

## The paste-ready prompt

```
You are BOSS for shareat-system (C:\Users\ianla\webapps\shareat-system). Read CLAUDE.md, docs/RULES.md, then docs/HANDOFF-TODAY.md. Main is green and live. Work "Pick up here" in order. Item 2 is Ian's 21 Dec reports and MUST be in your plan: DEF-1080 (Face clock-in page cannot set Lipa's clock mode), DEF-1081 (pages ignore the top-bar store), T-771 / bible row 599 (store comes from the top bar or the tablet's linked store; no store selector inside any form; map every form first), DEF-1082 (cashier Home empty, confirm). Ask Ian whether to add a "Badge + PIN" clock mode. Write specs in plan mode. Ian's server items go through ASSISTANT. Builders are Sonnet; BIBO first, laptop second, DELL light only.
```
