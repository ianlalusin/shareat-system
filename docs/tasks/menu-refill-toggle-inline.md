# Show "Other refill" toggle inline on /menu Refills tab

- **Requested by:** Ian (30 Dec 2026): *"that ... to show other refill toggle can be ditched instead display the toggle inline already"*
- **Risk class:** Low (UI layout move only; same `KindPick` component, same `canManage` gate, same `quickRefillKindAction` server action).

## Change
- `apps/erp/src/app/menu/RefillsTab.tsx`:
  - Render `<KindPick>` inline in the `Other refill` column (`data-col="other"`) when `data.canManage` is true; keep plain `Yes` / `No (meat)` text for non-managers.
  - Remove the `<KindPick>` entry from `moreItems` (`⋯` sheet) when `data.canManage` is true. Non-managers keep the read-only `Other refill` line in `⋯` for narrow screens (preserving `t790-menu-columns.test.ts`).
- `apps/erp/tests/menu-staff-gates.test.ts`:
  - Update the inline comment on the admin Refills switch count check (`2`: On + inline Other refill).

## Files touched
- `apps/erp/src/app/menu/RefillsTab.tsx`
- `apps/erp/src/app/globals.css`
- `apps/erp/tests/menu-staff-gates.test.ts`
- `docs/tasks/menu-refill-toggle-inline.md`
