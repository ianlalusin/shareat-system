# UIUX Dec 19 — rendered sweep checklist (T-745 to T-749)

Build `uiux/re-audit-dec19`, `npm run start` on 9008, throwaway `_test` DB, forged session
(docs/SMOKETEST.md §3). Seed enough data that the dashboard has tiles and at least one list has rows.
Widths: 1920x1080, 1024x768, 375x812. Light theme; dashboard also in dark.
Assert the landed URL on every page (a redirect to /sign-in still returns 200).
Screenshot name: `<width>-<slug>.png`.

## Pages
/ (dashboard) · /ap · /ap/suppliers · /expenses · /expenses/reimbursements · /menu ·
/commissary/discrepancies · /trade/returns · /attendance · /payroll (any list page) ·
/admin/stores · /admin/users · /findings/scorecard · /reports/pos-reconciliation

## What to check
1. Dashboard, cookie `shareat_dash_look` unset: screenshot at each width. Then the SAME page built
   from `origin/main` b119e07c4 if possible: Classic must be pixel-same except the header row
   that now holds the toggle. Report any other difference.
2. Dashboard Compact and Board (click the toggle, do not set the cookie by hand): each width.
   No horizontal scroll at 375. Board grid 2 / 3 / 4-6 columns. Compact rows at least 44px tall at 375.
   Reload keeps the look. ArrowRight on the toggle moves the look and keeps keyboard focus on it.
3. Loading outline: throttle the network (or `page.route` delay 1500ms), go /ap then /ap/suppliers/<id>
   then a /new form: outline is table / record / form shaped. No blank frame between outline and page
   (take 3 screenshots 50ms apart around the swap). /sign-in shows the plain outline.
4. Find a page: type "sup" in the sidebar box: list filters, Enter opens the first hit. Escape clears.
   Ctrl+K focuses the box. At 1024 with the rail collapsed: Ctrl+K expands it; reload returns to rail.
   At 375: Ctrl+K (or tapping the menu) opens the drawer with the box at top. Recent group shows
   visited pages after two navigations.
5. Motion: with `reducedMotion: 'reduce'` no element has a running animation
   (`document.getAnimations().length === 0` after load). Without it, a dialog opens with a short scale-in.
6. Empty states: each listed page with an empty list shows the small illustration card or a muted
   one-line note, no dashed box, no doubled gap above or below. Squared corners, flat borders.
7. Every page, every width: no horizontal page scroll (`scrollWidth <= clientWidth`), no text under
   12px, tables become cards at 375 where they did before, top bar and sidebar not overlapping content.
8. Console: no errors, no hydration warnings on any page.

## Report back
Folder of screenshots plus one line per failed check: page, width, what is wrong.

## Second pass — T-750 (tip after 305b6c02d)

24 pages moved from raw tables to the shared Table. Check each at 375 and 1024 (1920 for three of them):
/admin/prerequisite-refusals · /ap/invoices/[id] · /ap/suppliers/[id] · /ap/vat · /attendance/lane ·
/cash-requests · /channel-settlements · /commissary/orders · /expenses · /expenses/[id] ·
/inventory/cookbook/[id] · /inventory/production/[id] · /inventory/production/recipes/[id] ·
/inventory/usage/[id] · /items/[id] · /liabilities · /owners/[id] · /payroll/thirteenth-month ·
/sales-days · /sales-days/receipts · /sales-days/[id] · /till · /trade/orders · /wastage

Look for: one border around each table (not two), square corners, header row style matches /ap,
money columns right-aligned, no lost gap above the table, phone layout same kind as before
(cards or side-scroll), dimmed and overdue rows on /cash-requests, /liabilities and
/channel-settlements still tinted. On /channel-settlements open a confirm dialog with a reason
field: no blank band at the page bottom (T-740).
