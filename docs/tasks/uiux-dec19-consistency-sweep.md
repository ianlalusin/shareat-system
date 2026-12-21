# UIUX Dec 19 — consistency sweep (S5 empty states, S6 tables and labels)

T numbers: pending from BOSS. Follows `uiux-dec19-shell-polish.md` (S1–S4, built).
Source of findings: `docs/reviews/2026-12-19-erp-ui-ux-re-audit.md`.

Scope: `apps/erp/src` only. Never touch `app/pos/**`, clock, sign-in, print sheets,
or pages another session owns (BOSS names them; default skip: access-defaults,
licensees, partners, packages, permissions UI).

No behaviour change. No data change. Wording of an existing empty message stays unless
it breaks a standing rule (arrow glyph, long button label).

## S5 — one empty pattern

Today: 33 `EmptyState` uses; ~187 files outside POS write their own empty text
(`text-neutral-500` paragraphs, bare `<td colSpan>`).

Add to `components/ui` (export from `index.ts`, list in the README):

- `EmptyRow` — for inside a table body. Props: `colSpan: number`, `children`,
  `action?: ReactNode`. Renders `<tr><Td colSpan className="py-4 text-muted">`.
  One line of text, action inline after it. No illustration.
- `EmptyNote` — for a card or section with no table. Props: `children`, `action?`.
  Renders `<p className="text-sm text-muted">`.

Rule for which to use:

| Where the list is empty | Use |
|---|---|
| The whole page is one list and it is empty | `EmptyState size="sm"` (exists) with the page's main create action |
| A table inside a page | `EmptyRow` |
| A card or section without a table | `EmptyNote` |

Filter-empty (the list has rows but the filter hides all): text says so and offers
"Clear filters" when the page has a filter form. `EmptyState illustration="magnifier"`.

Sweep order, one commit per batch, each batch ≤ 30 files:
1. ap, ar, bank, cash, expenses, journal, reports
2. inventory, items, commissary, trade, purchasing, menu, kitchen
3. people, attendance, payroll, leave
4. admin, settings, stores, the rest

Test (`tests/uiux-dec19-s5-empty.test.ts`): unit tests for the two components;
a ratchet that counts files under `app` (POS excluded) with a raw
`<td colSpan` or `<Td colSpan` holding only text — the count is written to a baseline
JSON and may only go down.

## S6 — tables, corners, labels, page wrapper

Counts at b119e07c4: raw `<table` 65 in 50 files; arrow glyphs on 24 lines;
11 pages without shell `Page`; 116 long button labels (existing ratchet).

1. Raw `<table>` → shared `Table/Th/Td/NumTd` where the table is a plain list
   (keep raw tables on print sheets and where a census test pins the file; register
   each converted file in `t411-row-link-census` / `t450-table-inventory.json` as
   those tests require).
2. Arrow glyphs (→ ← › ») in visible text, buttons, links: remove or reword
   ("to", "Back"). The guard test already lists the pattern; extend its scan to the
   24 lines' files if it skips them.
3. The 8 non-exempt pages without `Page` (menu/catalogue, menu/hours, menu/prices,
   kitchen, customers/price-lists, customers/price-lists/[id], admin/pos-tablets,
   settings/pos-tablet): wrap in `Page` with the density their sibling pages use.
   Check each on screen after — this changes padding.
4. Long button labels: reword to 1–2 words with the full name in `title`, lowering
   the existing ratchet baseline. Only labels where the short form is obvious
   ("Save changes" → "Save"); leave the rest listed in the hand-back.

Phone width: any converted table must keep the page's existing phone treatment
(cards on phone, per the 11 Dec ruling) — do not remove a `md:hidden` card list.

## Gates (every batch)

- `npx tsc --noEmit -p apps/erp` exits 0
- `npx vitest run --project unit apps/erp/tests` — no new failures beyond the known
  list in the S3 hand-back
- LF endings; diff size proportionate; no push
- Rendered check at 375 / 1024 / 1920 on at least three converted pages per batch
  before the batch is called done (needs port 9008 from BOSS)
