# T-751 — ERP UI/UX re-audit, 19 Dec

> Ian, 19 Dec 2026: "re audit the whole app ui and ux ... i want every screen to look right and well on widescreens, tablet and phone screens. consistent tables, buttons, page, and other components ... add 3 looks for dahsboard with toggles loading same data on different ui's. i want improved animations, loading animations, empty states, and other ux improvements you can find online. and most of all i want optimization on speed and eaier navigation."

**Status (21 Dec 2026):** shipped inside PR #621. **Earlier:** Report written, 30bbc40c0; sweep results added 20 Dec

**What it does:** The audit report: 12 ranked findings, a speed note (speed fixes wait on T-703 measurements), and the slice plan that became T-745 to T-750.

**Spec:** `docs/reviews/2026-12-19-erp-ui-ux-re-audit.md`

**Tests:** `none (report)`

**Gates:** `npx tsc --noEmit -p apps/erp`; `npx vitest run --project unit apps/erp/tests`; CI on the PR. Rendered check at 375 / 1024 / 1920.
