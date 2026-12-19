# T-748 — Dashboard: three looks, one data load

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status:** Built, 544b95741 (+ audit fixes); toggle shows the pick at once, bdb20fb1e

**What it does:** A Classic / Compact / Board toggle on the dashboard. Data loads once; only the drawing changes. Classic is the default and must stay pixel-same. Compact is one table per band; Board is a grid of number tiles. Same permission filtering in all three. Choice is kept in cookie shareat_dash_look.

**Spec:** `docs/tasks/uiux-dec19-shell-polish.md §S3`

**Tests:** `apps/erp/tests/uiux-dec19-s3-dash-look.test.ts`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.
