# T-730 — Menu: quick category edit, batch "Add items" to a category, no add-ons

**Owner requests (Ian, 2026-12-15):** *"i want the menu category to be quick edit on menu table too
alacarte items. and i want category tab to be able to add batch items. and maintain 1 menu category for
1 item"* — then, on the Add-on switch: *"drop ad onss use alacarte only"*, confirmed *"go"* on:
(1) no "Add-ons" category, (2) no Add-on switch — every active à la carte item can be ordered by unli
tables, paid extra.

## Rulings (decided)
1. **One menu category per item** — already enforced (`menu_items.category_id`, single FK). Keep it.
2. **The Add-on switch is removed.** `menu_items.sold_in_package_session` stays as a column (POS, replay
   and reports read it) but is **always true for à la carte** and false for package/refill:
   - migration: `update menu_items set sold_in_package_session = (item_type = 'a_la_carte')`
     plus a CHECK `menu_items_unli_order_matches_type` enforcing exactly that;
   - domain `createMenuItem` / `editMenuItem` set it from the type and ignore any input;
     `addonFlagAction` and `AddonSwitch` are deleted (and their callers / tests).
   - shortcut: the column is now derived; drop it in a later cleanup once POS/replay read the type.
3. **No "Add-ons" category.** The replay (`packages/etl/src/pos-v2/plan-store-menu.ts`) stops mapping
   anything to "Add-ons": an à la carte item whose v1 sub-category is a built-in name or empty goes to
   **"Other"** with a `notes` line. Check `load-store-menu.ts` and v1 `addonCategories` handling so no
   category named "Add-ons" is created. The live "Add-ons" category is **not** deleted by code — Ian
   moves its items with S2/S3 and retires it himself (retire refuses while items remain: keep that).
4. "Add-on sales" in the Z / sales day keeps meaning "à la carte sold to unli tables". No change.

## Slices
### S1 — Drop the add-on switch (migration, rulings 2–3)
As above. Update every test and fixture that set `soldInPackageSession` independently.
Grep `soldInPackageSession`, `addonFlag`, `AddonSwitch`, `Add-on` across apps/ and packages/.

### S2 — Quick category edit in the menu table
`apps/erp/src/app/menu/ItemsTab.tsx`: each à la carte row gets a compact category select (à la carte
categories only — built-ins hidden, `listCategories`), saving on change through `editMenuItem`
(`{id, categoryId}`); refusal shown inline like the other row controls (`useAnswer`). Phone: inside
the ⋯ sheet. Batch: the existing tick boxes + `BatchBar` gain **Move to category** (select + Apply, with
the same preview line pattern: "Move 6 items to Drinks"). The page stays on the same tab/store after
save (flash nav, see PR #509).

### S3 — Categories tab: "Add items"
`apps/erp/src/app/menu/CategoriesTab.tsx`: each active category row gets **Add items** (FormModal):
a searchable checklist of à la carte items in OTHER categories (showing their current category),
tick many, Save moves them all into this category in one transaction (new domain
`moveMenuItemsToCategory(actor, {categoryId, itemIds})`, max 200, audit per item, all-or-nothing).
Built-in categories never get the button.

## Tests
Migration CHECK (package/refill can't be true, à la carte can't be false); domain move (all-or-nothing,
built-in target refused, package item refused); replay maps to "Other" not "Add-ons" (t626 update);
guard tests (domain-actions-have-callers for the new export; DOM pins on the menu tabs).

## Done when
No Add-on switch anywhere; all à la carte items appear in the unli add-on picker on POS; a category can
be changed in the row and for ticked rows at once; a category's "Add items" moves many items in one save.
