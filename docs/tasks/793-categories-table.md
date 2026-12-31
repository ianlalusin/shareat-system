# T-793 | Categories tab: one compact table that uses the whole width

## Why
The owner, 31 December: "make the table row of categories more compact by utilizing the full width of the page". Today each category is a card about 250 px tall: name, Add items, Retire, a position line, a help line, the name again, a large Edit button, then the items, all down the left edge with the right three quarters empty.

## What
- One list in the same style as the Hours, Flavours and Kitchen tabs beside it: the shared `menu-list` / `menu-grid` rows with one header row, a new `menu-list-categories` column set in globals.css. Square, flat, no card per category. Use the existing kit parts (MenuRow, RowHead, RowActions, cell, Badge); no new component kit.
- Columns on a wide page, left to right: Category | Items | Position | buttons. Items takes all the space that is left.
  - Category: the name, and under it in small muted text the count of ACTIVE items ("4 active items", "1 active item", "No items"). A retired category shows the Retired badge.
  - Items: the names of the items the chip and the search left, as links to /menu/items/<id>, flowing side by side and wrapping across the full column width. Not one per line. Beside a name only what is not normal: the type when it is not À la carte, "No stock rule", Retired. Nothing left: a muted "No items to show here." or "No items here match the search." as now.
  - Position: "1 of 2", for active categories and people who manage the menu. It is the link to /menu/arrange?category=<id> (aria-label and title "Arrange order: <name>"). The separate "Arrange order" text per category goes; the page header keeps its own.
  - Buttons: "Add items" and "Edit", one line, right side. For people who manage the menu, on active categories only, as now.
- An empty or small category is ONE line high on a desktop (about 48 to 56 px), nothing more.
- Edit opens a window (one Edit per record): the Name field with Save, and under a divider "Retire category" (the same ConfirmDestructive, tier retype, same action and same label) with the sentence that is now in the help tip as plain small text. The separate "Retiring a category" line, the repeated Name line and the red button on every row go.
- A refused rename or retire must still show its reason, and a refused rename must still show what was typed (today EditableRecord with `typed` does this): the window opens again by itself with the typed text and the reason. Look for how another window on this page already does it before writing anything.
- On a phone: stacked, name and count on one line with the buttons, the items under it, no sideways scroll. Tap targets stay at 44 px.
- Item links keep `data-row-link` behaviour only if it still makes sense: several links now share a row, so a row must NOT be one big link to its first item. Each item name is its own tap target.

## Tests
Update the tests that pin the old wording or markup, keeping what each one protects: who sees the controls, retire needs the typed name, position and arrange only for menu managers, active count only counts active items, the chips and the search, the empty messages, retired categories without buttons. Red first for the new parts: one header row and one row per category; items side by side in one cell; Retire lives inside the Edit window and not on the row; a refused rename reopens the window with the typed name. Never raise a violation baseline.

## Not
No change to the chips, the search, the other tabs, the Add items window, the arrange page, any action, or any rule about who may do what.
