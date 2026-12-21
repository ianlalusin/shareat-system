# T-746 — Quiet motion for page, dialog, press, hover

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status:** Built, 7e0dcf54b (+ audit fixes)

**What it does:** Short CSS-only motion (120-160 ms) on page arrival, dialogs, button press, row hover and sidebar groups. All off when the device asks for reduced motion. Dashboard page is excluded.

**Spec:** `docs/tasks/uiux-dec19-shell-polish.md §S4`

**Tests:** `apps/erp/tests/uiux-dec19-s4-motion.test.ts`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.
