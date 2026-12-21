# T-767 Signal icons, tidy pages, row actions (3 + ⋯)

**Status (21 Dec 2026):** shipped with the UI UX re-audit, PR #621. **Earlier:** SPEC. No build until Ian says go. All rulings in (board 5 = B, 20 Dec).
Branch `uiux/signal-icons` cut from `3c5af38ec` in `wt-uiux`. It gets its own PR after the re-audit PR (`uiux/re-audit-dec19`).
Design board (private to Ian): https://claude.ai/artifact/SHKxnwhnh2sNBoWewuxwyE (boards 1 to 5).

## Ian's words (UI UX session, 20 Dec 2026)

> "check if every table has max of 3 icon actions and (...) for other actions on rows.
> i want to design icons for the app
> a yellow rectangle with ! for warnings , red for error
> circle with ? for information
> etc
> i want to make every page neat by hiding long explanations, errors and other texts in these icons.
> lets design artifacts for this so we can plan well before implementing"

Then, on the five options on board 4: **"Take all five"**. The chosen options:

| # | Ruling |
|---|---|
| 1 | A save that is refused keeps **one short red line on screen**, and the full reason goes inside the error icon. |
| 2 | **Two icons**: ? = help (how and why); i = a note about this record. |
| 3 | **3 visible row actions + ⋯ on every screen width**, not only on phones. |
| 4 | Approval rows that carry inline fields get **one Decide button that opens a window**. |
| 5 | Row actions are **icons with their name on hover** (and on focus and long-press). Words stay inside ⋯. |

Then, on board 5 (what counts as a row action), Ian: **"B: all count"**. Every control on a row counts toward the 3: buttons, switches, and cells you can edit in place. (I had recommended A, keeping the edit-in-place columns.)

## The audit this rests on (20 Dec, read-only, about ±5)

- About 85 tables have row actions. About 78 pass on laptop. 0 fail on phone (RowActions caps at 3 there).
- Only 5 tables show ⋯ on a laptop. There is no laptop cap, and raw `<table>` pages have no phone cap.
- Laptop failures: Menu Items, Items waiting for admin (`items/page.tsx:488`), Commissary discrepancies (`commissary/discrepancies/page.tsx:157`), Menu requests (`menu/requests/page.tsx:171`), Menu Packages, Prices option grid (`prices/page.tsx:783`, still to confirm), Menu Refills. Under board 5 option B (Ian's pick), all seven stay failures.
- Exactly 3 today, so the next action breaks them: `attendance/leave/page.tsx:323`, `expenses/recurring/page.tsx:200`, `trade/returns/page.tsx:170`, `settings/pos-link/page.tsx:507`.
- Checked, not defects: Flavours' extra actions are a laptop cell (`FlavoursTab.tsx:103`), and Kitchen Retire sits in the Edit window (`KitchenTab.tsx:43`).
- About 271 muted explanation paragraphs (`text-sm|xs text-muted` `<p>`), `<Banner>` on 126 pages, `HelpTip` on 9.

## Definitions (bind every slice)

- **Row action** (Ian, board 5 = B): every control on a row: a button, a switch, a select, or a cell you can edit in place. Plain read-only cells are data. Max 3 visible per row on every width, then ⋯.
- **Signal icon**: one of 8 kinds, `warning | error | help | note | done | locked | waiting | offline`. Shape and colour both carry the meaning (board 1).
- **May hide** / **never hides**: board 4. In short, explanations, field hints, how-it's-worked-out, non-blocking warnings, the long reason of an error, and audit facts may hide. A refused save, the field that is wrong, a money mismatch that blocks a close, and a step the person must take never hide.

## Standing rules this must keep (BOSS, 20 Dec)

1. **Buttons are 1 to 2 words** (`button-labels-short.test.ts` ratchet) and **icon buttons keep a name** (`button-icon-label.test.ts`, `t690-icon-buttons-guard.test.ts`). Icon-only row actions get `aria-label` + `data-tip` (TooltipLayer shows it on hover and keyboard focus). **Tablets have no hover**, so S1 adds a long-press (500 ms) to TooltipLayer that shows the same tip, and T-690 rule 1 still holds: only 1–2 fixed words become a bare icon. The ratchet keeps counting the visible face words exactly as today; no guard's meaning changes in S1–S3. S4's new paragraph ratchet is a new guard, not a changed one.
2. **No arrows on buttons**, **44 px taps**. The ⋯ trigger has `aria-label="More actions for <row name>"` and `data-tip="More"`, never just the glyph.
3. A refusal is still **announced**: the visible red line keeps `role="alert"` (Banner already does this for `tone="error"`), it **names the field** ("Amount asked: over the ₱5,000 limit"), and the field gets a red border + `aria-invalid` + `aria-describedby` pointing to the full reason. Staff tools: no persuasion patterns.
4. Tables, not cards, on desktop; square table corners; compact; one Edit per record; busiest card first.
5. Overlays never clip: tips use TooltipLayer (portal, `position: fixed`); the ⋯ list uses `Dialog` (top layer), never an absolutely placed box inside the table's scroll wrapper (PagedTable now scrolls in its own box).

## Slices (one Sonnet builder at a time; rendered check on BIBO after each)

### S1. SignalIcon + SignalTip (small)

- New `components/ui/SignalIcon.tsx`: the 8 inline SVGs from board 1, `currentColor`-free (each kind owns its fill and glyph token), sizes 16 / 20 / 24, `role="img"` + `aria-label` when it stands alone, `aria-hidden` inside a named button. No hooks, server-safe.
- **Tokens, both themes** (`globals.css`, light and both dark blocks): `--signal-warning` (yellow fill, stays yellow in dark mode, because `--warning` turns `#2b2210` there), `--signal-warning-glyph` (dark ink), `--signal-error` + `--signal-error-glyph` (white glyph with ≥ 4.5:1 contrast in both themes), and reuse `--info`/`--info-soft`, `--muted`, `--success`, `--warning-ink` for the others. Map them in `tailwind.config.ts`. No hex in components (danger-token guard `t334`).
- Generalise `HelpTip` into `SignalTip({ kind, label, children })`: same toggletip behaviour (hover/focus preview, click pins, Esc and click-away close, text always in the DOM, `aria-describedby`). `HelpTip` stays as `SignalTip kind="help"` so its 9 callers don't change. Reuse Banner's tone icons where the shapes match; one popover implementation only.
- A count chip variant for a title with several warnings ("! 2"), built on `AttentionDisclosure`'s pattern.
- TooltipLayer: long-press (500 ms, touch pointers only) shows the `data-tip`; release or a tap elsewhere hides it; a long-press never also fires the click.
- Kit page (`app/dev/kit`): all 8 kinds, 3 sizes, light and dark.
- Tests: each kind renders with its name; SignalTip wires `aria-describedby`; HelpTip output unchanged except the icon; long-press shows a tip on touch only.

### S2. Row-action cap on every width (medium)

- `RowActions`: the cap (rename `phoneMax` to `max`, default 3) applies at every width. Controls past `max` move into the ⋯ list on a laptop too. `moreOnLaptop` goes away (always on when there are more items). Keep the server-HTML holder so no-JS forms survive.
- New guard `t767-row-actions-cap.test.ts`: a static scan that fails when a RowActions call passes more than 3 `controls`, or a raw `<table>` row holds more than 3 controls (buttons, switches, selects, inputs). A ratchet list starts with the S3 approval pages and the Prices grid (if confirmed) and only shrinks.
- Apply to the failing tables. The Menu tabs (Ian, board 5 = B):
  - **Items** (`menu/ItemsTab.tsx`): visible = On switch, Edit (the item's one Edit window, which holds the store price), Sold out switch, then ⋯ (online price, kitchen station, category). The Store price, Online price, Kitchen and Category columns become read-only text; Stock stays read-only.
  - **Packages** (`menu/PackagesTab.tsx`): On, Edit, then ⋯ (online price, kitchen, the current MoreActions items). Price shows as read-only text.
  - **Refills** (`menu/RefillsTab.tsx`): On, Edit, Kitchen, then ⋯ (kind).
  - Flavours, Hours, Kitchen stations already have 3 or fewer controls: no change.
  - **Bulk stays fast**: the tick boxes + `BatchBar` (`ItemControls.tsx:414`) already change online price and category for many items at once. Add **kitchen station** to BatchBar in this slice, so moving 20 items to a new station is one pick, not 20 trips into ⋯. Same server action as `KitchenPick`, one call per ticked item or a batch action if one exists; refusals per item shown as today.
  - Other tables with more than 3 controls once in-place cells count: the audit's raw-table list (`prices/page.tsx:783` option grid up to 6; the 4 approval-style rows go to S3). The builder re-counts every table under the B rule first and lists any new failures in its report before changing them.
- Order inside the 3 (board 3): most-used action, then Edit, then the record's next step. Delete / Void / Reverse / Archive always go at the bottom of ⋯, in danger colour. An action the person may not use is hidden, not greyed.

### S3. Decide window for approval rows (medium)

- `items/page.tsx:488`, `commissary/discrepancies/page.tsx:157`, `menu/requests/page.tsx:171`: each row keeps its data columns and gets one **Decide** button. The existing inline fields and buttons move, unchanged, into a `FormModal`. Same server actions, same field names, same flash and refusal handling. A refused save reopens the window with typed values (the `openMore` pattern).
- Remove these pages from the S2 ratchet.

### S4. Text sweep, in batches by sidebar section (large)

- Muted explanation paragraphs under titles go into a `SignalTip kind="help"` beside the title. Field hints go into a `help` tip beside the label, except format hints the person needs while typing (they stay as the placeholder).
- Non-blocking warning banners become the count chip + a small warning icon on the affected rows (board 2).
- Error banners: one short line that names the field + `role="alert"`; the long reason goes in the error icon (ruling 1).
- New ratchet `t767-no-long-muted-paragraphs.test.ts`: counts `<p>` with `text-muted` over 80 characters per page file, and the list only shrinks.
- Each batch is checked on BIBO at 1920 / 1024 / 375, light and dark, with design-checklist A and B.

### S5. Row icons (small, can ride with S2)

- The common 8 row actions render as icon buttons through `Button`'s existing word-to-icon map: view, edit, approve, receive, print, copy, history, more. Add the missing glyphs (history, receive) to `action-icons.tsx` in the same line-art idiom. Danger words keep their words (Button already does that).

## Sweep after merge (do NOT touch in T-767 until they land)

- T-766 S1 (Settings › Tablets becomes a table with Edit / Remove, branch `feat/t766-s1-tablet-link`)
- T-764 S1
- T-761 (clock screens)

## Not covered

POS, the customer app and the website. ERP only.

## Gates per slice

`tsc -p apps/erp` clean, plus the touched packages' test files through a temp tsconfig; unit project green (the 3 known load-only failures noted, not hidden); the guard tests above green; BIBO rendered check with the shots listed in the report. Integration tests run in CI on the PR.

## Leftovers (unbuilt)
Found at the end of the build, 21 Dec 2026. None blocks the merge.
1. The Tablets row has 4 controls. The row-cap ratchet ceiling is 1; lower it to 0 when this is fixed (T-766).
2. The ai-hub knowledge-section tip has not been checked on screen.
3. A reopened Decide window loses some typed values (the Reject reason, the defer note).
4. The "Retire (on the item page)" and "Retire (on the flavours page)" links land on /menu.
5. /menu scrolls sideways at 1024 px wide (page 1136 px, content 1100 px). Older than T-767.
6. The floating "?" help button can cover a bottom-left tip icon.
7. The phone bulk bar covers about one row (accepted).
8. Delete `RowMore` and `SheetEditButton` (no callers).
9. Ian to confirm: on /prices, the per-slot "Change price" of a dayparted price is now in the More menu.
