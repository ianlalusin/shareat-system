# T-747 — Find a page in the sidebar, Ctrl+K, recent pages

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status:** Built, 53216afca (+ audit fixes)

**What it does:** A search box at the top of the sidebar filters the pages the person is allowed to open. Ctrl/Cmd+K jumps to it. A Recent group lists the last four pages, kept per person on the device. Easier navigation across 85 links.

**Spec:** `docs/tasks/uiux-dec19-shell-polish.md §S2`

**Tests:** `apps/erp/tests/uiux-dec19-s2-find-page.test.ts`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.
