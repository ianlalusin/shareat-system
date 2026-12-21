> **Status:** SPEC READY 19 Dec 2026 (UI UX session). T number pending from BOSS; rename this file when given.
> No migration. No new dependency. No new capability. ERP only (`apps/erp`). Sonnet builder; Sonnet audit.

# UI UX Dec-19 — shell polish: loading outlines, find-a-page, dashboard looks, motion

Source: `docs/reviews/2026-12-19-erp-ui-ux-re-audit.md` findings 1-4. Ian, 19 Dec 2026.

## Rules that apply to every slice

- Ian's standing UI rules: compact (spacing 8/16/32 only, see `components/ui/README.md`), 44px tap targets,
  square flat corners inside `.erp-workspace`, button faces 1-2 words, no arrow glyphs on any control,
  tables on desktop/tablet and cards only on phone, tokens only (no raw hex/rgb).
- Staff tool: motion is short and quiet. Nothing decorative, nothing that delays a tap.
- All motion CSS lives in `app/globals.css` inside the existing `@media (prefers-reduced-motion: no-preference)` block (line ~287). Transform and opacity only.
- Read `node_modules/next/dist/docs/` for `loading.js` and cookies before writing (this Next has breaking changes).
- Do not touch: `app/pos/**`, `app/clock/**`, `app/sign-in/**`, `app/admin/access-defaults/**`, `app/licensees/**`, `app/partners/**`, anything under `packages/`.
- Guard tests that count things (touch-target baseline, action-link sweep, button-label ratchet, phone-table coverage): if one moves, RE-MEASURE with its own script; never edit a number by hand.
- Tests first. Unit tests live in `apps/erp/tests/`, same style as the neighbours (source text scans and DOM renders).

## S1 — Loading outlines shaped like the page

**Why:** one outline (three cards) serves 199 pages, most of which are tables.

- New `components/ui/Skeleton.tsx` (server-safe): `SkeletonBlock` (one bar), `SkeletonTable({ rows = 8, cols = 5 })`, `SkeletonRecord` (title, a two-column field grid, one short table), `SkeletonForm` (6 label+field pairs, one button bar), `SkeletonDashboard` (one hero block, a 4-up number strip, two panels). Bars use `bg-surface-border`. Export from `components/ui/index.ts`.
- New client component `components/shell/RouteSkeleton.tsx`: picks by `usePathname()`:
  - `/` → dashboard
  - last segment `new`, `hire`, `record`, `upload` → form
  - any segment that looks like an id (uuid, or 16+ chars of `[A-Za-z0-9_-]` containing a digit) → record
  - otherwise → table
  Put the choice in a pure exported function `skeletonKindFor(pathname)` so it is unit-tested.
- `app/loading.tsx` renders `<Page density="wide">` + header bar + `<RouteSkeleton />`, keeping `role="status"`, `aria-label="Loading page"` and the sr-only text. Keep the first-line `busiest-first: exempt` comment.
- Shimmer: one class `.skeleton-sheen` (a moving gradient via `transform` on a pseudo-element, 1.2s linear infinite) inside the no-preference block; under reduced motion the bars are simply still. Replace `motion-safe:animate-pulse`.
- Tests: `skeletonKindFor` table for 10 real routes (`/`, `/sales-days`, `/sales-days/<uuid>`, `/expenses/new`, `/staff/hire`, `/channel-settlements/upload`, `/reports/trial-balance`, `/ap/invoices/<uuid>`, `/settings`, `/menu/stores/<uuid>`); loading.tsx source keeps `role="status"`; no synthetic names or amounts in any skeleton (source has no digits in text nodes).

## S2 — Find a page (sidebar search, Ctrl+K, recent)

**Why:** 85 links, 9 groups, no search.

- In `SidebarNav.tsx`, above the groups: a search `<input type="search">` labelled "Find a page" (placeholder "Find a page", 44px high, `shell-sidebar-expanded-only`).
  - Typing filters `visibleGroups` to links whose label or group label contains the text (case-insensitive, also matching each word's start, so "sal d" finds "Sales days"). Matching groups render open; non-matching groups are hidden. Empty result: one muted line "No page matches".
  - Enter opens the first match (`router.push`), Escape clears. ArrowDown moves focus to the first result link.
  - Only links in `allowedHrefs` are ever searched (the list is already filtered; do not widen it).
- Global shortcut: `Ctrl+K` / `Cmd+K` focuses the box. If the sidebar is a rail, call `expandFromRail()` first; on phone, open the drawer first (reuse what `MenuButton` does in `Sidebar.tsx`). Ignore the shortcut while a `<dialog open>` exists. Show the hint `Ctrl K` as muted text inside the box on `md+` only.
- Recent pages: a "Recent" group (clock-free: reuse an existing group icon) shown first when the box is empty, listing the last 4 distinct allowed nav hrefs the person opened (most recent first, current page excluded). Stored in `localStorage` under `shareat_recent_nav:<scope>`; the scope string is the same `orgId:personId` already passed to `ScreenState` in `AppShell.tsx` (pass it down as a prop). Record on pathname change using `activeHref`. No group at all until there is at least one entry. Malformed storage is ignored.
- Pure helpers in a dependency-free `components/shell/nav-find.ts` (`matchLinks(groups, query)`, `pushRecent(list, href, max)`), like `sidebar-state.ts`.
- Tests: `matchLinks` (label, group label, word starts, empty query returns all, no match returns none); `pushRecent` (dedupe, cap 4, order); source scan that the search never reads `GROUPS` directly for results (only `visibleGroups`).

## S3 — Dashboard: three looks, one data load

**Why:** Ian asked for three looks with a toggle. The 6 Dec ruling (dashboard keeps its original layout) stays true: **Classic is the default and is unchanged.**

- Cookie `shareat_dash_look` = `classic` | `compact` | `board`; anything else is `classic`. New dependency-free `components/dashboard/dash-look.ts` (`DASH_LOOK_COOKIE`, `parseDashLook`, `writeDashLookCookie` copying `writeSidebarStateCookie`'s shape, 1-year max-age). `app/page.tsx` reads it with `cookies()`.
- Toggle: client `components/dashboard/LookToggle.tsx` using the shared `Segmented` (label "Dashboard look", options Classic / Compact / Board). On pick: write the cookie, then `router.refresh()`. It sits in the page header row, right side; on phone it takes its own row under the title.
- **Data is loaded once, exactly as today** (`loadTiles`). The look only changes rendering. No tile's `load`, `needs`, `scope` or `href` changes.
- Add to `Tile<D>` an optional `summary?(data: D): TileSummary[]` where `TileSummary = { label: string; value: string; note?: string; href: string | null; tone?: 'ok' | 'warn' | 'danger' }`. Write it for every tile that shows a figure or a count (sales: net sales, receipts, average; position: each figure it shows; each `wait-*` tile: its count; `govpay`; every `me-*`, `cash-*`, `mgr-*`, `floor-*` tile). Values reuse the SAME formatted strings the tile's `Render` shows (same money helpers; never `Number()` on money). A tile with no sensible figure (pure chart: `channels`, `stores`; the `usage` table; `floor-log` buttons) has no `summary` and keeps its `Render`.
- **Compact look:** per band, one shared `Table` (`label` = band title, `card` summary for phones) with columns What / Figure / Note / Open (a `RowLink` when `href`). Tiles without `summary` render with their `Render` below the tables, full width. Failed tiles show a row "Could not load".
- **Board look:** per band, the band heading then a grid of number tiles (`grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6`, flat borders, square corners) built on `StatCard` (extend it, do not fork: `href` may be null → render a `div`; optional tone adds the WORD, e.g. note "Overdue", not colour alone). Tiles without `summary` render with their `Render` after the grid, each `xl:col-span-2` in a 2-column grid.
- Empty: unchanged (`WelcomeFallback`).
- Tests: `parseDashLook`; every tile in `TILES` either has `summary` or is on a short explicit no-summary list in the test (so a new tile must choose); compact and board render from a fixture outcome list without calling any loader (DOM test); the existing dashboard tests still pass untouched; a `summary` href is always the tile's `href` or one of its declared `links` (so the existing link guard still covers it).

## S4 — Motion

All inside the no-preference block; each ≤ 200ms unless noted; `both` fill; no layout properties.

- Page arrival: `.erp-page` fades in and rises 4px, 160ms ease-out. Not on `[data-view="dashboard"]` children that already use `dash-*`.
- Dialog: `.erp-dialog[open]` scales 0.98 → 1 and fades, 140ms; `::backdrop` fades 140ms.
- Buttons: the shared `Button` gets `transition-transform` and `active:scale-[0.98]` (motion-safe variants). Check `tests/ui-button.test.ts` and `t526-erp-button.test.ts` expectations and update only what this legitimately changes.
- Table rows: `LinkRow` hover/focus background gets a 120ms colour transition.
- Sidebar group open: the link list fades in 120ms.
- Nothing else. No scroll-triggered effects, no stagger, no bounce outside the existing toast.
- Tests: a source scan that every new `animation:`/`transition` rule added to `globals.css` sits inside the no-preference block.

## Gates (every slice)

`npx tsc --noEmit -p apps/erp` · `npx vitest run --project unit` for the touched/new tests plus `apps/erp/tests/` as a whole · typecheck any new test file. No `next build` while a dev server runs. Commit locally per slice (`UIUX-S1: …`), do not push.

## Done outputs

Per slice: files changed, tests added, the real gate output (counts), anything skipped and why.
