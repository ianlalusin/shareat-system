# ERP UI/UX re-audit — 19 Dec 2026

Asked by Ian, 19 Dec: every screen right on widescreen, tablet and phone; consistent tables, buttons,
pages and components per his recent rulings; three dashboard looks; better motion, loading and empty
states; speed and easier navigation.

Base: `origin/main` b119e07c4. Scope: `apps/erp` (199 pages). POS, clock and sign-in keep their own
look (Ian, 15 Dec). The customer app and the website are not covered here.

Method: a static sweep of every file under `apps/erp/src` (counts below are from that sweep, upper
bounds where noted). **Not done yet: the rendered sweep** (every route at 1920 / 1024 / 375 wide,
checking sideways scroll, wrapped buttons, tap targets). It needs port 9008 and a throwaway test
database; see slice S7.

Rulings applied: compact UI (1 Dec), max 3 quick actions per phone row (3 Dec), busiest card first
(5 Dec), one Edit per record (5 Dec), no arrows on buttons (6 Dec), tables not cards (11 Dec), square
table corners (15 Dec), buttons 1-2 words (16 Dec), design-checklist A and B (16 Dec).

## Findings, ranked

| # | Finding | Evidence | Slice |
|---|---|---|---|
| 1 | **One loading outline for 199 pages, and it is the wrong shape.** 236 files are `force-dynamic`, so every click waits on the server; the only outline shows three cards, while most pages are a table. Feels slow and jumps on arrival. | `app/loading.tsx` is the only one | S1 |
| 2 | **No way to find a page except reading the menu.** 85 links in 9 groups; no search, no keyboard shortcut, no recent pages. | `components/nav.tsx`, `SidebarNav.tsx` | S2 |
| 3 | **Dashboard has one look.** | `app/page.tsx`, `dashboard/tiles.tsx` | S3 |
| 4 | **Motion is patchy.** Status icons and toasts animate; page arrival, dialogs, button presses and row hovers do not. | `globals.css` 287-339 | S4 |
| 5 | **134 of 164 list pages never use the shared empty state.** They show a bare sentence or an empty table. | sweep check 11 | S5 |
| 6 | **50 files draw their own `<table>` (65 tables)** instead of the shared Table, so they miss square corners, the phone card view and the accessible name. Worst: `sales-days/[id]`, `commissary/catalogue`, `ap/vat`, `wastage`, `trade/returns`. (`admin/access-defaults/grid.tsx` is T-695's, left alone.) | sweep check 1 | S6 |
| 7 | **Rounded corners inside the ERP workspace: about 550 uses outside POS/clock.** The 15 Dec flat rule is enforced by CSS for shared parts, but hand-written `rounded-*` boxes still differ page to page. Worst: `sales-days/[id]` 13, `opening-balances/balance-sheet` 12, `items/[id]` 11, `cash-requests/[id]` 10. | sweep check 5 | S6 |
| 8 | **Arrow glyphs still in page text: 20 lines** (e.g. `commissary/orders/page.tsx:132`, `items/[id]/page.tsx:346`, `till/page.tsx:245`). The guard test covers buttons; these are headers and hints. Each needs a look: a "From → to" column header may stay, a link label may not. | sweep check 10 | S6 |
| 9 | **Hand-written `<button>` in 189 files (up to 902).** Many are legitimate (forms using the shared class); the count is the upper bound. Sample the top 10 files before any sweep. | sweep check 2 | S6 |
| 10 | **Long button labels: ratchet at 116 across 70 files** when it started (16 Dec). | `tests/button-labels-short.test.ts` | S6 |
| 11 | **11 pages skip the shared `Page` wrapper** (`menu/catalogue`, `menu/hours`, `menu/prices`, `kitchen`, `customers/price-lists` and `[id]`, `admin/pos-tablets`, `settings/pos-tablet`; sign-in, setup, clock are exempt). Some wrap inside a child; check each. | sweep check 4 | S6 |
| 12 | Unknown until rendered: sideways scroll, wrapped buttons, tap targets under 44px at the three widths. | not measured | S7 |

Clean already: no `100vh` (uses `dvh`), no text under 12px by bracket class, raw colours only on print
sheets and QR codes, focus rings paired wherever `outline-none` is used.

## Speed

Real numbers come from T-703 (measure) and T-704 (fix the top five), which BOSS owns. This audit adds
only the two cheap wins already agreed there: loading outlines (S1) and instant feedback. No query or
caching change is made without the T-703 list.

## Slices

| Slice | What | Size |
|---|---|---|
| S1 | Loading outlines shaped like the page they replace (list, record, form, dashboard) | small, shared |
| S2 | "Find a page" box in the sidebar, Ctrl+K, recent pages | small, shared |
| S3 | Dashboard: Classic / Compact / Board toggle over the same tiles | medium |
| S4 | Motion: page arrival, dialogs, press, hover; all off under reduced motion | small, shared |
| S5 | Empty states: shared empty row for tables, then a sweep in batches | large, mechanical |
| S6 | Stragglers: own tables, corners, arrows, long labels, missing Page wrapper | large, mechanical, batches |
| S7 | Rendered sweep at three widths, fix the outliers | needs port 9008 |

Spec: `docs/tasks/uiux-dec19-shell-polish.md` (S1-S4). S5-S7 get their own specs after S1-S4 land.

## Skill check

Impeccable installed locally is the v4 line (its `craft` command is already the deprecated alias).
Upstream lists skill v4.2.3 and CLI v4.0.5. Updating is Ian's step (the install command is blocked for
agents).

## Corrections after the build (19 Dec, evening)

Three counts above came from a text search and were wrong once builders opened the files:

| Claimed above | What was true |
|---|---|
| ~187 files with hand-written empty messages (134 list pages without `EmptyState`) | About 110 files had a real list-empty message. The rest were field fallbacks, option labels, permission or setup messages and banners. |
| 11 pages without the shell `Page` (8 non-exempt) | All 8 are redirect-only pages that draw nothing. No page was missing its frame. |
| 116 long button labels | The literal-label ratchet was already at 0. Only 11 dynamic labels were on its allowlist; 2 were shortened, 9 stay (posting, security, count-bearing). |

Speed: nothing in T-745 to T-750 makes a page load faster. The loading outlines change how a wait
feels, not how long it is. Real speed work waits on the T-703 measurements (BOSS).

Coverage: the rendered check looks at about 38 of 199 pages in full, plus a scripted pass over every
sidebar link for sideways scroll and console errors. The customer app, POS and website were not audited.

## After the screen sweep (20 Dec)

Two rendered sweeps ran on BIBO (reports and 269 screenshots: `webapps\uiux-shots-2026-12-19`, sweep 2 = tip a3c5a3c9f, seeded scratch DB, forged session, Edge headless at 1920 / 1024 / 375).

Passed: Classic dashboard pixel-equal to main outside the toggle; Compact and Board; Find a page; reduced motion; 85 sidebar links at 3 widths (1 failure, below); the 4px page rise (160 ms).

Fixed after it (997cc30c9, bdb20fb1e):
- `/cash-requests`: Asked is now a right-aligned money column.
- `/payroll/statutory-payments`, `/payroll/rates`: the hand-written "Payroll / ..." line removed; the shell already draws the breadcrumb.
- Faint curved line on the top edge of plain boxes: the borders-pilot rule lost to the T-448 20px rule on specificity. `border-radius: 0 !important` on the pilot rule only.
- `/inventory/locations` sideways scroll at 1024 (also on main): `PagedTable` had no scroll wrapper at 768px and up. It now wraps its table in `overflow-x-auto`. Side effect: every DataTable scrolls inside its own box and takes the frozen header, like the plain Table.
- Dashboard look toggle showed the pick about 1 s late; it now changes at once and falls back to the server value if the refresh fails.

Left open:
- Dashboard "By channel" empty box is still dashed with 20px corners. It is on main too; changing it breaks "Classic stays pixel-same". Ian's call.
- `/ap` dashed 96x96 upload placeholder: not an empty state, left.
- The loading outline for record and form pages does not show on sibling navigation inside one section (only the root `loading.tsx` mounts). Not fixed; would need a `loading.tsx` per section.
- Not judged, no rows in the scratch DB: 8 record pages, tables on 9 empty list pages, dimmed and overdue row tints, the T-740 reason dialog, `/sales-days/[id]` Corrections double border.
- The tester's owner and wastage submits saved nothing. This branch did not change form or action wiring (owners: one empty-state line; wastage: tables and one empty note). Re-check on both builds is BIBO queue207.
- None of the 20 Dec fixes has been rendered yet (queue207).

## Third rendered pass (BIBO queue207, 20 Dec)

Tip bdb20fb1e, production build, Edge headless, main on the same DB for comparison. Report: BIBO `C:\shareat\uiux-recheck-report.txt`, 61 shots in `C:\shareat\uiux-shots-v3`.

All 9 checks PASS: Asked column; one breadcrumb on the two payroll pages; `/inventory/locations` no page scroll at 1024; paged tables scroll in their own box with a pinned header (shown with DOM-cloned rows); section cards square; look toggle 2-5 ms (was 1-1.5 s), Classic 0 differing pixels vs main below the header; no new console errors.

Owner and wastage forms: NOT a bug, same on both builds. Both forms sit inside a closed dialog (pass 2's script never opened it), and wastage needs a sales day for that date first. With those, both save on this branch and on main.

Not rendered: 65ad269c8 (adds `relative` to the PagedTable scroll box for the t740 guard; one class). Five empty `<table hidden>` on `/cash-requests` are invisible and not from our source (no match in `apps/erp/src`); left.
