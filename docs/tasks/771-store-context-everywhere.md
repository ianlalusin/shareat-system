# T-771 — The store comes from the top bar or the tablet, everywhere

> **Status (21 Dec 2026):** SPECIFIED (BOSS, Opus, in plan mode). Slice A first, in its own PR: Ian needs it for Lipa. Then Slice B (confirm DEF-1082), then S1-S6.
> Ian's ruling is bible row 599. Ian's answers from 21 Dec, bible row 600 at wrap-up:
> - (a) No "Badge + PIN" clock mode. Keep scanner and camera; camera mode already has the ID + PIN keypad.
> - (b) A form that needs a SECOND store (copy from, branch and commissary, a recipe's stores) asks only for that other store. The top-bar store is always the working store.
> - (c) "i dont need a backfill script i need a way to type it by hand on ui": a store's attendance policy is created by hand on the settings screen.

## Goal

One rule for "which store am I working on", with no exceptions:

- **ERP:** the store chosen in the top-bar picker. The picker lists only the stores the person may access.
- **Tablet (POS and Clock):** the store the tablet is linked to. A tablet shows no store picker. Moving a tablet to another store means linking it again (T-766).
- **Forms:** no form has its own working-store selector. A second store is asked for only where the form needs one (answer b).

## Slice A — create a store's first attendance policy by hand (DEF-1083, fixes DEF-1080)

**Why.** Lipa has no `store_attendance_config` row (Ian's screenshot, 21 Dec: "This store has no attendance config yet.", with no way to create one).
- `listClockModes` (`packages/domain/src/attendance/face-review.ts`) skips a store with no live row, so Face clock-in never lists Lipa.
- `setClockMode` calls `getLiveConfig` (`attendance/config.ts`), which throws for it.
- Only `createStore` (step 2b) and `scripts/backfill-store-attendance-config.ts` ever create a first row. Ian wants a screen instead (answer c).

**Files you may touch:**
- `packages/domain/src/attendance/config.ts`
- `packages/domain/src/attendance/face-review.ts`
- `packages/domain/src/index.ts` (exports only)
- `apps/erp/src/app/settings/attendance/{page.tsx,actions.ts,lib.ts}` and a new `apps/erp/src/app/settings/attendance/PolicyFields.tsx`
- `apps/erp/src/app/settings/face-clock/{page.tsx,lib.ts}`
- new tests (below), and the census/catalogue pin files a guard test names when it fails (pin the measured number, with a note)

Anything else: stop and report.

### Domain (`config.ts`)
1. **`createFirstConfig(tx, actor, { storeId, effectiveFrom, changes: ConfigChangesInput })`.**
   - `authorize(tx, actor, 'manage_store_settings', { storeId })` FIRST.
   - Then `parseConfigChanges(changes)` and `assertFieldRules(SETTINGS_ATTENDANCE_POLICY_RULES, { effectiveFrom })`, exactly as in `supersedeConfig`.
   - Refuse (with `refuse(...)` and a plain sentence) when:
     - a live row exists: "This store already has an attendance policy. Change it instead.";
     - `effectiveFrom` is before today's Manila business date (`manilaToday(tx)` or `toShiftDay()`, whichever `createStore` uses): "A new policy starts today or later." Backdating would let an old day settle under a policy nobody had (see the backfill script header).
   - Insert with `attendanceConfigRepo.insertConfig(tx, { ...changes, orgId: actor.orgId, storeId, effectiveFrom, createdBy: actor.personId })`. Columns left unset take the DB defaults.
   - Then run the pay-cadence check on the RETURNED row (see 2). A refusal throws, and the caller's transaction rolls back, so nothing is written.
   - Audit `attendance.config_created`: `storeId`, `entityId: storeId`, `after: { effectiveFrom, ...changes }`, `source: 'web'`, the same shape as `attendance.clock_mode_changed`.
   - The insert fires the existing trigger `store_attendance_config_mirror_enqueue` (migration 0088, PRIORITY). That is how a clock tablet learns the policy and the mode. Add nothing for it; test it.
2. **`assertPayCadence(row)`.** Move the semi-monthly block out of `supersedeConfig` (two distinct `fixed_days` payout days; `maxPayoutGapDays` ≤ `findingsRepo.PAY_INTERVAL_MAX_DAYS`) into one function, with the same messages and refusal codes.
   - `supersedeConfig` calls it on `merged`, before `markSuperseded`, so its behaviour is unchanged.
   - `createFirstConfig` calls it on the inserted row.
   - One copy only.
3. **`previewDefaultConfig(tx, { orgId, storeId })`.** Returns the row `seedAttendanceConfig` WOULD insert.
   - It runs `seedAttendanceConfig` inside a savepoint (`tx.transaction(...)`) and always throws a private sentinel to roll the savepoint back, the same trick as `DRY_RUN_ROLLBACK` in the backfill script.
   - It returns the captured row, or null when a live row already exists.
   - This keeps the defaults in ONE place (DB defaults plus the seed), as Amendment A1.11 requires: no constant copy of the defaults.
   - No authorize inside (it writes nothing). The page only calls it after its read gate.

### Face clock-in (`face-review.ts`, `settings/face-clock/`)
- `ClockModeRow.mode` becomes `ClockMode | null`. `listClockModes` pushes `{ storeId, storeName, mode: null }` for a store the actor can manage that has no live row, instead of skipping it. Its only user is `settings/face-clock/lib.ts`.
- A row with `mode: null` shows the badge "No attendance policy" and a **Set up** link to `/settings/attendance?store=<storeId>`. No switch on that row.

### Settings page (`settings/attendance/`)
- Move the policy fields (Shift & capture and the following groups) out of `page.tsx` into `PolicyFields.tsx`.
  - Inputs: `{ values: <the row shape the page already reads>, effectiveFrom: { defaultValue, hint } }`.
  - The existing `EditableRecord` (update) renders it unchanged: same names, same rules, same output.
  - Pure move, no behaviour change: the existing tests of this page must pass untouched.
- When `liveConfigFor` returns null:
  - Show "This store has no attendance policy yet. Set it up below." followed by a form (`CheckedForm` or `EditableRecord` in create mode, whichever the page kit offers for a create; follow how other settings pages create a first record).
  - Fields: `PolicyFields` with `values = previewDefaultConfig(...)`, Effective from defaulting to today, hint "Today or later."
  - Submit button **Set up** (1-2 words, full text on hover per the button rule).
  - Action: `createAttendanceConfigAction`.
- New `createAttendanceConfigAction(formData)` in `actions.ts`. It mirrors `updateAttendanceConfigAction`: same field parsing (share a helper rather than copy the parsing block), same flash, same typed-form keep on refusal. It calls `createFirstConfig`.
- The store stays the page's existing `viewingStoreId(sp.store, stores)` (the top bar).

### Tests (tester writes them first; each fails for the right reason before the build)
New `packages/domain/tests/integration/t771-a-first-policy.test.ts`. Runs on any `_test` database; never pin a lane DB name.
1. A store with no row: `createFirstConfig` inserts, `getLiveConfig` returns it, `listClockModes` lists the store, `setClockMode(face)` succeeds.
2. `listClockModes` for a store with no row returns `mode: null` (not skipped).
3. Refused when a live row exists.
4. Refused when `effectiveFrom` is yesterday.
5. Refused without `manage_store_settings` (a manager without the grant, or a cashier): the ✗ half for the CAPABILITY-MATRIX rule.
6. A semi-monthly `fixed_days` with one payout day is refused, and no row remains afterwards.
7. One audit row `attendance.config_created`.
8. One mirror outbox row for the new config.
9. `previewDefaultConfig` returns a row equal to what `seedAttendanceConfig` then inserts (ignore id and timestamps) and leaves no row behind. For a store that has a row, it returns null.
10. `supersedeConfig` cadence refusals are unchanged (the existing tests cover this; run them).

New `apps/erp/tests/unit/t771-a-settings-attendance.test.tsx`: with no config, the page renders the Set up form and no "no attendance config" dead end. With a config, it renders the edit form as before. Mock `next/navigation` with `usePathname` and `useSearchParams` (T-767 trap).

**Gates (BIBO):**
- `tsc -p apps/erp`, plus a temporary tsconfig for the new package test files.
- The new tests.
- The existing attendance-config, face-clock (t659 s1-s4) and t761 tests.
- Full unit suite (`vitest run --project unit`; the 11 known Windows-only failures are listed in the BIBO notes).
- Guard and census files.
- Smoke test on 9008 per `docs/SMOKETEST.md`: a store with no policy, Set up, the saved policy shown, Face clock-in lists it, switch to camera. Screenshots.

## Slice B — confirm DEF-1082 (cashier Home is empty)

Tester only, no source change. New `apps/erp/tests/integration/t771-b-cashier-home.test.ts`:
1. **Real path.** `createStore`, then hire a cashier through the same domain function `/staff/hire` calls, then `heldCapabilities(tx, actor)` and `visibleTiles(held)` (`apps/erp/src/app/dashboard/tiles.tsx`). Expect at least: cash-sales, cash-till, cash-tables, cash-mine, cash-receive, floor-kitchen, floor-refills.
2. **The path Lipa probably took.** Insert a store row directly (no `createStore`, so no access defaults and no policy), hire a cashier there, run the same check. Record what the cashier holds and which tiles show.

Report both results. Expected: case 1 passes and case 2 shows nothing. That would mean an empty Home comes from a store created outside `createStore`. BOSS then confirms each `createStore` seed has a screen:
- 2b policy: Slice A;
- 2c access defaults: `/admin/access-defaults`;
- 3 admin scope: `/admin/users`;
- 4 default room: `/inventory/locations`.

Any seed with no screen gets its own DEF and slice. If case 1 FAILS, stop and report the failing line; BOSS writes the fix.

## S1-S6 — store context everywhere (after A; one commit per slice)

### Map (21 Dec 2026, read-only, all 199 `page.tsx` routes in `apps/erp/src/app`)
How the picker works today:
- Cookie `shareat_store`, owned only by `lib/active-store.ts`. `?store=` overrides it for one load.
- The list comes from `lib/header-stores.ts` `headerStoresFor`: every store for an org-wide role, else the person's scoped stores. It is not filtered per page.
- "All stores" = `?store=all` / cookie `all:<id>`, offered only on `ALL_STORES_ROUTES`.
- Page helpers: `storePageScope` / `storeListScope` (`lib/store-scope.tsx`), `viewingStoreId` (`lib/viewing-store.ts`), `reportScope({followTopBar:true})` (`reports/lib.ts`).

| Group | Count | Routes (examples) | Store source |
|---|---|---|---|
| Top bar | 47 | attendance, inventory, till, payroll, prices, staff, settings/attendance | `storePageScope` / `viewingStoreId` |
| Top bar + All stores | 24 | `/`, expenses, findings, loans, money-accounts, reports/* | `storeListScope` / `reportScope(followTopBar)` |
| Ignores the top bar | 26 | ap, cash-requests, documents, fixed-assets, sales-days, staff/hire, statutory-discounts, vouchers, liabilities/unpaid, payroll/rates | own select, own pills, `?store=` or first store |
| From the record | 28 | `*/[id]` detail pages | the record's `storeId` plus a scope check |
| Org-wide store tables | 15 | settings/face-clock, settings/tablets, settings/pos-link, settings/social, settings/ai-hub, admin/stores | every store, one row each |
| Tablet | 12 | clock, pos/* | the linked-tablet token |
| No store | 47 | items, menu/catalogue, settings/organization | none |

In-page store selectors:
- **Report/list filters (16):** RangeForm, ReportFilters, BalanceSheetFilters, AgingFilters; reports expense-items, dual-run, pos-data, pos-reconciliation, sales-rollup, store-comparison; sales-days, fixed-assets, documents, payroll/statutory-payments, channel-settlements/review, statutory-discounts.
- **Create/record forms (21):** ap, cash-requests, prepaid, loans, liabilities, owners, money-accounts, fixed-assets/new, opening-balances/balance-sheet, statutory-discounts, documents/new, staff/hire, menu/requests, payroll/rates, trade/orders NewOrderForm, vouchers IssueForm, recipe-form, deliveries/inbound/[shipmentId], settings/social ChannelForms, channel-settlements/review DayDetail, tablet-setup.
- **Two-store forms (keep the OTHER store, answer b):** CopyFromStoreDialog, menu/refill-rules, admin/access-defaults, commissary/catalogue, recipe-form (stores a recipe covers), channel-settlements DayDetail (paying store).
- **Pill choosers (3):** ap/suppliers/[id], customers/[customerId], admin/users/[personId]/permissions.
- **Out of scope:** settings/pos-link (v1 POS store ids), dev/*, tablet-setup (that is the linking step itself), the unpaired-browser chooser in `pos/_shell/PosShell.tsx` (not a tablet).

### Slices
- **S1 — one honest contract.** In `store-scope.tsx`, when the page's capability list lacks the top-bar store, stop silently falling back to the first store (today `:59-61`, the likely root of DEF-1081).
  - Show an EmptyState instead: "You can't open <page> at <store>." For a person with 2+ stores, add "Pick another store in the top bar."
  - With no cookie yet, default to the first store the PAGE allows, and render the top bar with that same store, so the two never disagree.
  - `viewingStoreId` callers that pass `listStores(orgId)` pass the capability-filtered list instead.
  - Tests: the picker lists only scoped stores for a non-org-wide person; mismatch shows the message; no silent switch.
- **S2 — org-wide store tables follow the top bar:** face-clock, tablets, pos-link, social, ai-hub.
  - One store chosen → that store's row only.
  - "All stores" → every store the person holds. Add the routes to `ALL_STORES_ROUTES`.
- **S3 — remove the 16 report/list store filters.** Each page reads `storeListScope` or `reportScope({followTopBar:true})`. Export routes keep taking `store` from the URL the page builds.
  - Also found in S1 audit (still show a store other than the top bar; fix with S2/S3): `app/menu/page.tsx:66` (`stores[0]` fallback), `opening-balances/stock-count/sheet/page.tsx:36`, `reports/lib.ts:115,117` (`followTopBar` for a scoped viewer).
- **S4 — the 21 create/record forms lose their store select** and carry a hidden `storeId` = the top-bar store.
  - With "All stores" chosen, the Add button is disabled with the tip "Pick one store in the top bar to add."
  - Every action still runs `authorize(…, { storeId })` server-side; the hidden field is never trusted.
- **S5 — the 3 pill choosers follow the top bar.** Two-store forms keep only the other-store field.
  - **As built (audit fixes).** Catalogue branch lists now come from the viewer's held stores (narrower than before, on purpose).
    1. `/commissary/catalogue`: a commissary = a store with an outgoing link or an offering. A non-commissary working store (cookie or `?commissary=`) while the org has one gets "<store> is not a commissary. Pick a commissary in the top bar." and no forms (DEF-220 stays closed); an org with no commissary keeps the first-link form. No "Make commissary" button.
    2. `CopyFromStoreDialog` is keyed by the working store at every call site (prices, hours, kitchen, discounts), so its state resets when the top bar changes.
    3. `admin/users/[personId]`: when the top-bar store is not one the person works at, "<person> does not work at <store>." and the per-store switches are read-only; the org-wide ones are unchanged.
    4. `customers/[customerId]`: empty note is "Nothing owed at <store>."; the `storesWithOpenItems` query is gone (the name comes from the held-store list).
    5. `ap/suppliers/[id]`: a `?store=` the viewer cannot open is the same explicit refusal as customers, not a fallback to the top-bar store.
    6. `DayDetail`: no paying-store filter in the page; the domain already excludes the day's own store.
- **S6 — guard (ratchet).** A test that fails when a new store selector (a `name` containing `store` on a select, or a `StorePicker`) appears in an `apps/erp/src/app` form outside the allow-list (two-store fields, tablet-setup, settings/pos-link, dev/*).

Each S-slice brings its own tests, then the same gates as Slice A. Smoke test: change the top-bar store on face-clock, sales-days and ap, and the page follows; with "All stores", Add is disabled.

## Linked

DEF-1080, DEF-1081, DEF-1082, DEF-1083, bible rows 599 and 600 (wrap-up), T-764, T-766.
