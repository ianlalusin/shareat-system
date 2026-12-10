# T-697: ERP UI/UX batch

Status: in progress (branch ui/erp-ux-batch, one PR).
Spec: ERP-UI-UX-BATCH-INSTRUCTIONS.md, Ian 10 Dec.

## Rulings (BOSS, 10 Dec)
- The instructions file is the spec for every UI-only item. 1d, 6b and 9 stay in T-697.
- 1b (admin bypass) is OUT: it becomes T-698, spec by BOSS after research. Do not build it.
- 8: pick and show only. A preset gallery on the Rooms page; no schema, no migration. Saving a preset per room is a later task (proposal).
- 6b: build the header selector on the existing StorePicker and its remembered-store mechanism. Skip /admin/users and /admin/access-defaults (T-695).
- 7: verify only (menu is T-672). 9: Table.tsx may be edited; one behaviour, one persisted toggle, default ON; check the phone card view.
- Sales-day page is an exception to busiest-card-first (T-683): Ian's file is newer.

## Checklist
- [x] 1a charges table, Book per row
- [x] 1c booked days collapsed
- [x] 1e day detail in a modal
- [x] 1f booked charges collapsible, red "to book" badge
- [ ] 1d server-side paging: NOT done. Review rows are worked out in memory from all lines (rule book, loan check), so real paging needs a domain/repo change (money code). Proposed as its own task. Main table is already paged; booked section capped at 100.
- [ ] 1g page pass and proposals
- [x] 2a/2b/2c sales day: actions to the bottom (2c white space needs a browser look)
- [x] 3 settlements compact
- [x] 4 inbox compact
- [x] 5a hide "Why go past a limit" until a limit trips
- [x] 5b Limits card redesign
- [x] 6a staff search inline
- [x] 6b header store selector
- [x] 7 menu Categories compact
- [x] 8 stockroom presets (show only)
- [x] 9 freeze-header toggle
- [ ] 10 widen and evaluate
- [ ] 11 report
