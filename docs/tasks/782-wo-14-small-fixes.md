# WO-14 | T-782 | Small leftovers of T-767 | GO
Goal: finish five small screen faults. One commit each, so any can be undone alone.
Branch: `antigravity-14-small-fixes`.
Read: docs/tasks/767-signal-icons-and-row-actions.md, "Leftovers".
1. apps/erp/src/app/menu/PackageControls.tsx:262 "Retire (on the item page)" opens that item's page, and FlavourControls.tsx:181 "Retire (on the flavours page)" opens the flavours page. Today both land on /menu.
2. A Decide window that is reopened keeps what was typed (Reject reason, defer note).
3. /menu does not scroll sideways at 1024 px wide.
4. The floating "?" button never covers a tip icon at the bottom left.
5. The Tablets row (settings/tablets) shows at most 3 controls, the rest in More; lower the row-cap ceiling to 0.
Delete `RowMore` and `SheetEditButton` only if nothing but their own tests uses them (today PackageControls.tsx and two tests name them: move those first).
Not: no other file's layout, no wording changes elsewhere, no baseline raised.
Tests first for 1, 2 and 5. For 3 and 4 give the measured widths before and after.
Run: the menu, tablets and row-actions tests, t687, t691, action-link-sweep, tsc for apps/erp.


## Done, 26 Dec 2026
Items 1, 3 and 4 were already right (1 is now pinned by a test). Fixed: 2, 5, and DEF-1096. The Tablets card stacks its two halves, because the table with the Stockroom switch no longer fits half a card.
