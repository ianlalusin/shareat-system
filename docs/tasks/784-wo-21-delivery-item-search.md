# WO-21 | T-784 | New delivery: type to find an item, with the supplier's usual items first | GO
Ian, 23 Dec 2026: "when recording a delivery, in add items, use combobox, add suggestions 3 items at top of list these are the usual items the supplier is supplying".
Goal: the person picks the item in two taps for a usual delivery, and by typing a few letters for any other.
Branch: `feat/t784-delivery-item-search` from origin/main. No migration, no new package.

Read: apps/erp/src/app/inventory/deliveries/{NewDeliveryForm.tsx,lib.ts,page.tsx,actions.ts}, packages/db/src/repo/items.ts (`catalogueQuery`), packages/db/src/repo/deliveries.ts. There is no combobox in the kit yet: check `components/ui` once more, then add one there.

1. **`components/ui/Combobox.tsx`**: a text box with a list below it. Type to filter by name or code, any part, any case. Arrow keys, Enter, Escape, click and touch; a phone shows rows of at least 44px. The standard combobox roles for screen readers. It posts the chosen id in a hidden input; typed words that match no choice post nothing, and the box says "Choose an item from the list." Groups are supported. It must not be cut off inside the dialog (the form opens in a `FormModal`).
2. **Usual items**: when a supplier is chosen, the first group is "Usual from <supplier>", at most 3 items, then "All items" (a usual item is not listed twice). While the person is typing, the matches decide; usual ones among them stay on top.
3. **What "usual" means**: the items in the most of that supplier's deliveries in the last 180 days, at this store first, then at the company's other stores to fill up to 3; the latest delivery breaks a tie. Cancelled deliveries do not count. Still under 3: fill from the supplier's list on file (`catalogueQuery`). None at all: no group, just the full list. Only active, purchasable items.
4. Read them for all suppliers in one query when the form loads, limited to 3 each; no request per keystroke.
5. A line starts EMPTY. Today it starts on the first item of the alphabet, so a forgotten line records the wrong item. The form and the server both refuse a line with a quantity or cost and no item (today the server silently drops it: `actions.ts`, the `.filter`). A completely empty extra line is still ignored.
6. Choosing an item fills the purchase unit as now, never over what was typed.
7. Changing the supplier changes the suggestions, never a chosen item.

Not: no price or quantity suggestions, no other form changed, supplier field stays a select.

Tests first: ranking (most deliveries, tie, other store fills, cancelled ignored, inactive ignored, another company never seen); no supplier and no history show no group; a half-filled line with no item is refused and nothing is saved; keyboard and touch pick the right id; typed text that matches nothing posts nothing.
Also update: kit demo page, form rules, READMEs, form and page ledgers, t687, t691, touch-target.
