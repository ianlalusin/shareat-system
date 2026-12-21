# T-764 — "All stores" in the top-bar store picker

**Status (21 Dec 2026):** S1 shipped, PR #614. **Earlier:** spec, AUDIT-approved 20 Dec with conditions A to D (folded at the end). **Branch:** `feat/t764-all-stores-option` from `origin/main`. **Asked by:** Ian, 20 Dec, BOSS session:
"on store selector on navbar add all stores to display all stores within the org data on the active screen".

## The goal
The top bar has ONE store picker (T-711). Today it offers single stores only, and the screens that can already show every store
ignore it: `/expenses` shows all stores while the top bar names one. After this task the picker has an **All stores** choice, the
choice is remembered like a store is, and every screen that can show several stores follows it. A screen that works on one store
at a time keeps doing so, visibly, and can never write to a store the viewer did not pick.

## The facts (origin/main 2261c20a3; survey of every page that follows the picker)
- Picker: `apps/erp/src/components/shell/HeaderStorePicker.tsx` (wraps the kit's `ui/StorePicker.tsx`); pushes `?store=<id>` on the
  current path and writes cookie `shareat_store` (`lib/active-store.ts`). Store list: `lib/header-stores.ts` `headerStoresFor`.
- Readers of the remembered store: `storePageScope` (`lib/store-scope.tsx:24`, 40 pages), `viewingStoreId` (`lib/viewing-store.ts:8`,
  25 pages), `AppShell.tsx:80`, and three direct cookie reads (`daily-review/page.tsx:48`, `items/at-store/page.tsx:32`, `menu/page.tsx:61`).
  Every one of them does `stores.find(id === cookie) ?? first`: an unknown cookie value falls silently to the first store.
  `storePageScope` refuses an unknown `?store=` with one sentence (T-435).
- Eleven pages already take a LIST of stores and never read the cookie: `/expenses`, `/findings`, `/findings/scorecard`,
  `/daily-review`, `/liabilities`, `/loans`, `/owners`, `/prepaid`, `/money-accounts`, `/money-transfers`,
  `/settings/customer-app/feedback`. They use `listStoreIds(actor, route)` (`lib/store-scope.tsx:58`), which already returns only the
  stores the viewer holds for that route. Several carry their own in-page "All stores" filter.
- Dashboard and reports use `reportScope` (`app/reports/lib.ts:80`): no store = every store for an org-wide viewer; a viewer who is
  not org-wide gets their FIRST store, never a total, on purpose (comment at `:97-99`).
- The other 55 pages (forms, per-store settings, single records, and lists with an inline form) pass ONE store id to their queries.

## Rulings (BOSS; Ian may change any under "For Ian")
1. **Sentinel and memory.** The choice "all" travels as `?store=all`. The cookie holds either a store id (as today) or
   `all:<last single store id>`. ONE pure function in `lib/active-store.ts` parses it:
   `storeChoice(cookieValue, stores) -> { all: boolean; storeId: string | undefined }` (`storeId` = the last single store when it is
   still in `stores`). Nothing else reads `ACTIVE_STORE_COOKIE`: the three direct reads, `AppShell`, `storePageScope` and
   `viewingStoreId` all go through it. The picker writes the cookie (when "all" is chosen it keeps the last single store behind it).
2. **Opt-in by route, proven by types.** One constant `ALL_STORES_ROUTES` (in `lib/active-store.ts`, plain data so the client picker
   can import it) lists the routes that can show several stores; each entry may carry `orgWideOnly: true`.
   - `storePageScope` and `viewingStoreId` keep returning ONE store id (`string`), never "all". When the remembered choice is "all"
     they use the last single store if the viewer holds it on this route, else today's default. `?store=all` on such a page keeps
     today's "store not available" sentence. So a page that did not opt in cannot receive "all": tsc proves it.
   - New `storeListScope(route, requested)` in `lib/store-scope.tsx` for opted-in pages: returns
     `{ actor, stores, all: boolean, storeId: string | undefined, storeIds: readonly string[] | undefined }` where `storeIds` is exactly
     what `listStoreIds(actor, route)` returns today narrowed to `storeId` when one is chosen. `?store=<id>` wins, then the remembered
     choice. A requested store the viewer does not hold on this route is the existing one-sentence refusal, never a quiet fallback.
3. **"All" is the viewer's stores for THAT route, never the whole organisation.** It is whatever `listStoreIds` already allows.
   The option is offered only when the header list has two or more stores.
4. **The option shows only where it works.** `HeaderStorePicker` prepends `{ id: 'all', name: 'All stores' }` to the list it passes
   to `StorePicker` when the current path is in `ALL_STORES_ROUTES` (and, for an `orgWideOnly` entry, only when the viewer is
   org-wide; `AppShell` passes that boolean). The kit component is not changed. On every other screen the option is absent and the
   picker shows the single store the screen is using, so the top bar always names what the screen shows. Coming back to a list
   screen shows all stores again (the choice is remembered).
5. **Slice 1 routes.** The eleven list pages above, plus `/` (dashboard) and `/reports/*` as `orgWideOnly`.
   - The eleven: default from `storeListScope` (so they finally follow the top bar), and the page's own duplicate store filter
     control is removed where the top bar now does the same job (T-711: one switcher). A Store column stays or is added so each row
     names its store in all-mode.
   - Dashboard and reports: `reportScope` learns the sentinel explicitly (`all` = no store for an org-wide viewer) and, with no
     `?store=`, takes the remembered choice. Its rule for a viewer who is not org-wide does not change. Report pages keep their own
     filter forms in this slice.
6. **No write ever goes to a defaulted store in all-mode.** For each of the eleven pages the builder greps every form and server
   action on the page. A form that takes its store from the page's current store must, in all-mode, carry its own required Store
   select (the four register pages already do). Report each one.
7. **Census.** A test lists every `page.tsx`/`lib.ts` under `apps/erp/src/app` that imports `store-scope`, `viewing-store` or
   `active-store` in exactly one of two arrays (all-capable, one-store). A new page fails the test until it is classified. The
   same test fails if any file other than `lib/active-store.ts` and `HeaderStorePicker.tsx` mentions `ACTIVE_STORE_COOKIE`.
8. **Not in slice 1** (each is its own later slice, after Ian has used slice 1): one-store lists gaining an all-stores view with
   a Store column (`/inventory`, `/inventory/low-stock`, `/attendance`, `/attendance/lane`, `/ap/vat`, `/commissary/discrepancies`,
   `/pos-fixes`, `/pos-reservations`, `/trade/returns`, `/expenses/reimbursements`); the lists with an inline form; the twenty-odd
   pages that have their own store filter and do not follow the top bar at all; all-stores totals on reports for a viewer who is
   not org-wide. Forms, per-store settings and single records stay one-store for good.

## Tests (each new rule with a fail-before by mutation; restore; grep for leftovers)
- `storeChoice`: a store id; `all:<id>`; `all:` with an id no longer in the list; rubbish; empty. Pure unit tests.
- Picker (DOM test beside `t711-one-store-switcher`): the option is present on an opted-in path and absent on a one-store path;
  absent with one store; absent on an `orgWideOnly` path for a viewer who is not org-wide; choosing it pushes `?store=all`; the
  cookie written is `all:<last single store>`.
- `storeListScope`, real Postgres: admin, all-mode = every store; manager scoped to two of three stores, all-mode = those two and
  no row of the third on `/expenses`; an org-wide viewer blocked at one store (T-688) does not see that store's rows; a requested
  store outside scope is the refusal; one store chosen narrows to it. If `listStoreIds` is found to let a blocked store through on
  a list today, STOP and report it: that is a finding, not something to patch quietly.
- One-store pages: with the cookie at `all:<B>`, `storePageScope` and `viewingStoreId` give B when held, the default when not;
  `?store=all` on a one-store page is the existing refusal.
- Each of the eleven pages: with all-mode remembered and no `?store=`, rows from two stores render with their store named; with a
  single store remembered, only that store's rows. Use existing fixtures.
- `reportScope`: `all` for an org-wide viewer = no store; for a scoped viewer the old first-store rule holds.
- The census test (ruling 7). Existing tests stay green; a source-text pin that changes is updated and named in the report.

## UI rules
Label "All stores" (two words). No arrows, no new colours, the kit's `StorePicker` as it is. Five entries or more turn the pills
into the select (four stores plus "All stores" already does): accepted, report a screenshot. Run parts A and B of the
design-checklist skill on the top bar at phone and desktop widths. Tables stay tables on desktop, cards on phones.

## Done
One commit, tsc clean for `apps/erp`, the listed tests and the existing picker/store-scope/report suites green, screenshots of
the top bar (desktop and phone) on `/expenses` in all-mode and on a one-store page, a report naming every form checked under
ruling 6 and every in-page filter removed. Full suite runs on the PR. AUDIT reads the diff (store scope on lists).

## For Ian
1. On a screen that works on one store (forms, till, settings), the "All stores" choice is hidden and the top bar shows the store
   in use. Alternative: keep it visible but greyed out. Recommended: hidden.
2. Slice 1 covers the screens that can already list several stores, the dashboard and the reports. Stock, attendance and the
   other one-store lists come next, a few at a time. Say which matter most.
3. A manager who holds two or more stores gets "All stores" on lists, limited to their own stores, but not on the dashboard or
   reports yet (totals across stores for a manager is a separate decision).

## AUDIT conditions (20 Dec, approved with these three; they win over anything above that disagrees)
A. **Runtime guard, not only types.** The cookie and `?store=` are client input. `storePageScope` and `viewingStoreId` refuse at
   run time any requested value that is `all` or starts with `all:` with the existing refusal. Every server action reachable from
   the eleven pages that takes a store id rejects a value that is not a uuid (confirm each one; add the shape check where it is
   missing). Tests: a one-store page with `?store=all` is refused; a server action posted with store id `all` is refused.
B. **The store inside `all:<id>` is untrusted.** On every read the parser's result is validated exactly as today's single-store
   cookie is: the id must be in the stores this actor holds for this route. Invalid, out of scope, another organisation's store,
   rubbish, or nothing after the colon: fall back quietly to today's default, never an error page, never the given id.
   Tests: `all:<foreign-org store>`, `all:<store outside scope>`, `all:<garbage>`, `all:`. Also: a remembered store that has since
   left the person's scope falls back quietly, as today.
C. **In all-mode no form defaults a write to any store.** A form on an opted-in page either asks for the store with no
   preselection, or is hidden or disabled with the line "Pick one store to add". The report lists each form and which it got.
D. **One file owns the cookie, for reads AND writes.** The cookie string the picker sets is built by a function in
   `lib/active-store.ts`; `HeaderStorePicker.tsx` calls it. The census test fails if any other file mentions `ACTIVE_STORE_COOKIE`
   or the literal cookie name.
