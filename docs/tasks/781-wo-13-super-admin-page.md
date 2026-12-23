# WO-13 | T-781 | Super admin page | GO (Ian approved the contents, 23 Dec: "yes 1 page for me")
Goal: one page, `/admin`, where a super admin sees the health of the whole company system and reaches every admin tool. It gives nobody a new power.
Branch: `antigravity-13-super-admin`.
Read: apps/erp/src/app/admin/** , apps/erp/src/app/settings/page.tsx (the page of links to copy), apps/erp/src/lib/{route-capability.ts,page-access.tsx}, apps/erp/src/app/api/health/route.ts, packages/auth/src/capabilities.ts (`cross_org_access`).
Build `apps/erp/src/app/admin/page.tsx`, three compact blocks, tables on desktop:
1. **Needs attention**: counts that link to their page, only where a reader exists already (people with no role, stores with no access defaults or attendance policy, tablets waiting for approval, sales set aside for a manager).
2. **System**: live version and build time, database reachable (from the health route's own function), each store's mode (off, test, live) and last day on v1.
3. **Tools**: Users, Access defaults, Stores, POS tablets, Tablets, Business rules, Organization, Staff pages, AI hub, Replay.
Super admin only: page, menu entry and direct address refuse everyone else, checked on the server.
Not: no new table, migration, capability, write action or switch; no server commands, logs, keys or addresses on the page.
Tests first: admin, manager and staff refused (page and menu); each count equals its own page's list; a failing reader shows "not available", not zero.
Run: route-capability and page-ledger tests, nav tests, t687, t691, button-labels-short, tsc for apps/erp.
