# T-722 — Diner app C2: the live menu on the diner's phone

Plan: docs/plans/customer-v2-january-plan.md (C2). Depends on T-721 (diner session cookie + `shareat_diner` role). Rulings BOSS 14 Dec 2026.

## Rulings
1. One source: the diner menu is `loadStoreMenu` / `ProjectedStoreMenu` (packages/domain/src/menu), the same projection POS uses. No second menu, no copy in the customer app.
2. Price channel: a diner seated at a table is priced on the STORE channel (same price as ordering through the server). Online prices are for delivery apps only.
3. Shown to a diner: items with `diner_orderable = true`, active, orderable on the store channel now (dayparts/hours respected), in a station; grouped by ERP menu categories in ERP sort order. A package table also sees its package's refills (`refillItemIds`) in a Refills section; an a-la-carte-only table does not.
4. Sold out (`menu_sold_out`, open rows for today's business day) shows the item greyed "Sold out", not hidden, and it cannot be added.
5. Variants and option groups with their min/max rules and price deltas are shown and enforced on the phone (the server re-checks in C3).
6. Photos (NEW, v1 had them in the catalogue): menu items get an optional photo. Data: `menu_item_photos` (org_id, item_id, stored_file_id, updated_by, updated_at), one per item; ERP Menu item edit gets "Photo" upload (existing stored_files upload path, image only, size cap = existing upload cap; capability = the one that edits menu items; audited). Diner sees a square thumbnail; no photo = clean text card, no placeholder art.
7. Freshness: the phone re-reads when `contentHash` changes (poll the store menu hash every 30 s while open; sold-out changes appear within 30 s). No Firestore.
8. Prices on the phone are display only; C3 prices on the server.

## Build
- Domain: `loadDinerMenu(orgId, sessionId)` → filters per rules 3-4 from `loadStoreMenu`; reads the session's package to decide refills. Runs under `withDinerPrincipal` — grant SELECT on the menu tables, menu_offers, menu_sold_out and menu_item_photos (diner-visible columns only; via a view if a table has staff-only columns) in migration (next free number). ⛔ NEVER grant the diner role anything on `stored_files` (it holds staff face photos, T-659): photo URLs are resolved server-side under the system principal, for menu_item_photos rows only, and returned as short-lived signed URLs.
- Customer: `/api/diner/menu` (session cookie required, same checks as T-721), `/api/diner/menu/hash`. `CustomerData.getMenu` real; widen `MenuItem` (variants, options, photo url, soldOut, category). /menu screen copies v1's layout (category tabs, item cards, option sheet), house compact style, 44px taps.
- Photo URLs: short-lived signed URLs from the existing stored_files serving path; never a public bucket listing.
- ERP: photo upload on the menu item editor (one Edit per record rule: the photo saves with the item's Edit, or as its own per-record action if the editor's pattern requires).

## Tests
Diner sees only diner_orderable + store-orderable items; online-only/daypart-closed hidden; sold-out shown greyed and refused on add (client) ; package table sees its refills, a-la-carte table does not; diner role cannot read staff-only columns (grant test); hash changes when an offer or sold-out changes; photo upload capability denial + audit; signed photo URL expires. Usual guards (migration/RLS/classification, t398, t402/t453 ceilings, t440 guards, censuses, toc).
