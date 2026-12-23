# WO-16 | T-779 | Checklists: screens | GO after WO-15 is merged
Goal: a staff member finishes a checklist on a phone or tablet in under a minute, and a manager sees at a glance what is missing.
Branch: `antigravity-16-checklists-screens`.
Read: packages/domain/src/checklists; apps/erp/src/app/wastage (page, actions, photo upload) as the model; docs/RULES.md section on screens.
Build `apps/erp/src/app/checklists/`:
1. `page.tsx`: today's list for the top-bar store. Each row: shift, name, position, state (Missing, Sent, Sent back, Accepted), who and when. Missing first. Another day through the date box.
2. `[reportId]` or a window: big tick rows (44 px), camera or gallery per item that needs a photo, note, **Send**. Sent-back items show the manager's note on top. Unsent ticks survive a reload.
3. Manager: **Accept**, **Send back** (tick the items, note needed), photos open large.
4. `settings/checklists`: the templates, one Edit per checklist, items added, reordered and retired in the same window.
Also: menu entry and a Home tile, both by right; phone cards, table from tablet up.
Not: no change to the domain or tables. A missing function is a QUESTION.
Tests first: each role sees only its buttons; refusals are shown in the window in the server's words; typed ticks kept after a refusal; the route is in route-capability and the page ledger.
Run: your tests, route and nav tests, t687, t691, action-link-sweep, button-labels-short, tsc for apps/erp.
