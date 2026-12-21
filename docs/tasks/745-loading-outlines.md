# T-745 — Loading outlines shaped like the page

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status:** Built, 9ba16e5ef (+ audit fixes)

**What it does:** The loading screen now draws an outline of the page that is coming (table, form, record, dashboard, plain) instead of three generic cards. Makes waits feel shorter; no data or speed change.

**Spec:** `docs/tasks/uiux-dec19-shell-polish.md §S1`

**Tests:** `apps/erp/tests/uiux-dec19-s1-skeleton.test.ts`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.
