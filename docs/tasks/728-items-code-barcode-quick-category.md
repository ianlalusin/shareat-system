# T-728 — Items: code first, quick category edit, barcode + QR labels

**Owner request (Ian, 2026-12-15):** *"add quick edit category here https://erp2.shareat.net/items , move
the code to first column, add a barcode column and the related functions to barcode or qr code."*
Asked whether category is for retail items only or all items: **all items** (BOSS ruling, below).

## Rulings (decided — do not reopen)

1. **Category = the item's expense category (+ sub-category)**, which every item already carries
   (T-502, migration 0224). It is orthogonal to *kind*: kind says what the thing is, category says where
   its cost reports. Quick edit applies to **every kind**, including `service`.
2. **No new category concept.** Reuse `expenseCategoryId` / `expenseSubcategoryId` and the existing
   `saveItemAction` partial-save path (`apps/erp/src/app/items/actions.ts:182` — it saves only the
   fields present in the form). Reuse `SubcategorySelect`.
3. **Barcode is the maker's barcode** (EAN/UPC on a pack, or any printed code a supplier uses). Optional,
   at most one per item, **unique per org**. Our own item `code` (`CHWN-001`) is what our printed QR
   labels encode — no second generated identifier.
4. **Scanning is keyboard input.** USB/Bluetooth scanners type the code and press Enter. No camera
   scanning in this task.
5. Out of scope (later, separate task): scanning at stock counts / receiving / POS retail sale.

## Slices

### S1 — Table order and quick category (no migration)
- `apps/erp/src/app/items/page.tsx` table: **Code** becomes the first column, then Item, Kind, … .
  Same on the phone layout if it has one (code first in the row's first line).
- Add a **Category** column whose cell is a quick editor for users allowed to save items (same
  capability `saveItemAction` enforces): category select + sub-category select (filtered by the chosen
  category; `SubcategorySelect`), saved with one small Save button per row (compact-UI rule, 44px tap).
  Posts `itemId`, `expenseCategoryId`, `expenseSubcategoryId` to `saveItemAction`. Read-only users see
  the label text only.
- After save the user stays on the same kind chip, search and scroll position: the redirect carries the
  current `kind` / `q` through `redirectWithFlash` nav (`apps/erp/src/lib/flash.ts`; add the keys to
  `NAV_SHAPES` if missing).
- The domain's existing rules still apply (sub-category must belong to the category; required at
  approval when the category has active sub-categories). Refusals show as the flash, in plain words.

### S2 — Barcode field (migration)
- Migration `0325_t728_item_barcode.sql`, hand-authored per `docs/decisions/ADR-012-hand-authored-migrations.md` §5
  (use the next free number on main if 0325 is taken):
  - `items.barcode text null`
  - CHECK `items_barcode_shape_check`: `barcode is null or barcode ~ '^[0-9A-Za-z.-]{4,64}$'`
  - unique index `items_org_barcode_key` on `(org_id, upper(barcode)) where barcode is not null`
  - Drizzle schema `packages/db/schema/items.ts` mirrors it. A column add needs no new table
    classification, but run the classification/registry guards' tests to be sure.
- Domain: `SaveItemInput.barcode?: string | null` (trimmed; empty string clears it). Write an audit row
  like the other item edits. A duplicate is refused in plain words naming the other item:
  *"Barcode 4800016644221 is already on Coke 1.5L (COKE-001)."* — check in the domain before the
  insert, keep the unique index as the backstop.
- ERP: Barcode field in the item detail edit form (`apps/erp/src/app/items/[id]/page.tsx`) and a
  **Barcode** column in the list (value or "—"). `inputmode="text"`, `autocomplete="off"`, so a scanner
  can fill it.

### S3 — Scan to find
- `matchesQuery` on the items page also matches `barcode`.
- If the search `q` equals (case-insensitive, trimmed) exactly one item's **barcode or code**, the page
  redirects straight to that item's page. The search box keeps Enter-to-submit so a scanner works.
  Put the exact-match lookup in `apps/erp/src/app/items/lib.ts` with a unit test.

### S4 — QR labels
- New page `apps/erp/src/app/items/labels/page.tsx` (`?ids=a,b,c`, max 200; same read capability as
  `/items`): a print sheet of labels, each = item name, item code as text, a QR of the item code
  (`qrcode-generator`, already an ERP dependency — render to inline SVG), and the barcode as text when
  set. `@media print` hides the app shell; labels laid out in a grid that prints cleanly on A4.
  Label size is a print-layout constant (file format), not a business setting.
- Entry points: **Print label** on the item detail page (one id); **Print labels** button on the list
  that prints the rows currently shown (current kind + search), capped at 200 with a plain note if cut.

## Tests (CI is the gate; locally run only the files you touch)
- Integration (domain): barcode set / clear / duplicate refused with the other item named / shape
  refused; audit row written.
- Unit: exact-match finder (barcode, code, case, whitespace, no match, two matches → no redirect).
- DOM/unit for the table column order (Code first) if a page test exists; update any test pinning the
  old order.
- Migration guards (schema-vs-migration parity, classification) must stay green.

## Done when
Code is the first column; category edits in-row and stays on the same view; barcode saves, is unique,
shows in the list, and scanning it (or a code) into search opens the item; labels print with a QR.
Bible §13 gets one row recording rulings 1–5 (next free row number).
