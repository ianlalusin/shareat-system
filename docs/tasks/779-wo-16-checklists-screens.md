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

## Added by BOSS, 23 Dec 2026 (questions from the WO-15 build)
1. One rule decides whether a list is due on a day: created on or before that day, and not retired on or before it. `listDueChecklists` and the submit use the SAME function. So a list retired today can still be submitted for yesterday before the cutoff, and a list created today cannot be submitted for yesterday.
2. Two submits at the same moment with the same report id: the second one gets the first one's result, like a retry does, not "already submitted".
Tests first for both, the second on two connections.

## Done, 26 Dec 2026
Live in a1798b072 (PR #705). No migration. Also fixed DEF-1098. On one's own list a manager sees why Accept is not there.
Not proven yet: a photo from a real phone camera into the live file storage. A store has no checklist until a manager makes one under Settings, Checklists.

## S3, compact photos (Ian, 26 Dec 2026)
A photo item is one row: a 64 px tile on the left; beside it the tick and text, then status words, then the small buttons.
An empty tile carries "Add photo" itself. An item without a photo stays one line. Review and read-only rows use the same order.
`PhotoUpload` takes an optional `beside`; without it every other screen draws as before (snapshot test). `PhotoThumb` gained size `tile`.
Both 64 px buttons are `data-erp-size="free"`, or the compact desktop button rule shrinks them.

## S4, a box for every item (Ian, 26 Dec 2026)
Ian: "add a photo placeholder for all items on checklist; those which has no picture requirement show a whitebox with states icon (orange clock waiting, red X rejected, green check done)". He was shown a mock.
1. Every row in all three lists (staff, manager, read-only) has a 64 px tile on the left, so all texts line up. A row with a photo shows the photo; a row that still needs one, on the staff's list, shows "Add photo" as today. Every other row shows a white box (`bg-surface`, thin border, same corners as the photo tile) with one icon: orange clock, red X or green check. The clock uses `--signal-waiting` (the theme's warning text colour reads brown); use the theme's danger and success colours and the icon set the app already has.
2. Staff's list: not ticked = clock, ticked = check, at once. On a list that was sent back: X until it is ticked again, then check. For this, a sent-back item WITHOUT a photo requirement starts unticked; one with a photo starts as it does today.
3. Manager's list: Redo ticked = X; else done = check, not done = clock. The words Done / Not done stay.
4. Read-only: sent back = X; done = check; not done or not filled in = clock.
5. One small component, `StateTile`, for the three. The icon has a text for a screen reader (Waiting, Not done, Done, Sent back). It is a picture, not a button.
No domain or table change. README of the folder: the line "a row without a photo keeps no space for a tile" goes.

Done 26 Dec 2026: `StateTile` in the three lists; t779 fill and compact tests updated to the new start state and box.
