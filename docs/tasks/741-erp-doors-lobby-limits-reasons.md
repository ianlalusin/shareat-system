# T-741 ERP doors for lobby settings, limits and reason lists

> **Status:** live (T-741 slices merged by 19 Dec 2026; PIN rules ruled fixed, bible row 568).

Base: origin/main `7fcf037` (18 Dec 2026). Source: `docs/plans/wiring-audit-2026-12-14.md` findings 2, 3, 4, 8 and 10, and Ian's 14 Dec ruling ("one wiring-cleanup task before the February switch").

Ian's standing rule: a business value needs four things: a DB value, an ERP screen, a capability and an audit row. Only formats, security values and technical values stay as constants, and each one is named below with its reason.

There are three slices. Each is its own PR and ships alone. Build them in order S1, S2, S3, because S2 extends the S1 record. Do not list `PROJECT_BIBLE.md` in any slice (RULES §1 rule 14).

## Ground truth (origin/main)

**Lobby store row**
- `lobby_stores` (`packages/db/schema/lobby.ts:24-47`) has `enabled` (default false), `paused` (false), `max_live_entries` (60, CHECK 1..500), `birthday_enabled` (true), `claims_enabled` (true) and `pos_seen_at`.
- Rows are created only by runbook SQL. The only app writer is `lobbyRepo.setPaused`, the POS Pause/Resume (audit `lobby.pause`/`lobby.resume`). It is UPDATE-only.
- Grants: `shareat_app` has SELECT/INSERT/UPDATE (0215:408); `shareat_lobby` has table-level SELECT (0225:48).

**Pattern to copy (T-727).** `/settings/customer-app` is store-scoped and gated by `manage_customer_app` (store scope; super ✅ admin ✅ manager ✗ staff ✗). `StoreSwitchSection.tsx` uses `EditableRecord`. The domain setter is `packages/domain/src/diner/admin.ts` `setStoreDinerApp`: authorize → judge → ensure row → `unchanged` on repeat → write → `auditLogRepo.append`.

**Capabilities.** A NEW capability forces a migration, because `log_break_glass_approval` is pinned to `CAPABILITIES` (0324/0331/0335). No slice adds one.

**Audit catalogue.** `packages/db/src/audit/catalogue.ts` holds 450 actions. Pins `<= 450` are in `packages/db/tests/t402-s1b-catalogue.test.ts:95` and `packages/db/tests/t453-item-audit-catalogue.test.ts:23`. Raise both, with the comment "N -> N+1 (T-741 Sx ...)".

**Business rules.** `packages/domain/src/business-rules/registry.ts` is per org, dated, append-only, audited as `business_rule.changed`, gated by `manage_business_rules` (admin), on screen `/settings/business-rules`. A new key needs a registry entry and a seed row (0245/0338 pattern). `shareat_lobby` cannot read `business_rule_values`.

**POS settings** come only through `buildPosSnapshot` (`packages/domain/src/pos/snapshot.ts` `body.rules`). Its tablet type is in `apps/erp/src/app/pos/_shell/use-device-sync.ts`. A cached snapshot may lack a new field, so follow the `refillSideMax` null pattern.

**Migrations.** The newest is 0348. S2 = **0349**, S3 = **0350**. If they are taken, use the next free number (ADR-012 §5 step 5).

**ChangeSheet duplicate (finding 4) is already gone.** `CHANGE_REASON_LABELS` in `domain/pos/rules-leaf.ts` is the single source.

**Finding 8 (claim diner cap) is already done** by PR #581 (seated heads + PARTY_SIZE_MAX + server refusal). Do not redo it.

---

## S1: Lobby panel on the Customer app screen (no migration)

**Place:** Settings › This store › **Customer app** (`/settings/customer-app`). Add a new `LobbySection` directly after `StoreSwitchSection`. Settings hub row (`apps/erp/src/app/settings/page.tsx` ~:82):
- `also="Diner app, Lobby, Banners, Table codes"`
- hint: "…set its lobby check-in, promo banners…"

There is no new route, so `route-capability.ts` and `nav-crumbs.ts` are unchanged.

**Capability: reuse `manage_customer_app`.** POS Pause/Resume stays under `record_sale`, unchanged. In the `CAPABILITY-MATRIX.md` row `manage_customer_app`, append: "T-741: also the store's lobby check-in record (on, paused, most waiting, birthday songs, discount claims; S2 adds the three lobby limits). Denial: `t741-lobby-settings.test.ts`."

**UI** (house compact rules: one `EditableRecord`, all-or-nothing save, label "Lobby check-in")
- Read view is a `dl`: On/Off · Paused (Yes/No) · Most waiting parties · Birthday songs (On/Off) · Discount claims (On/Off).
- Edit: `SwitchField` ×4 (`enabled`, `paused`, `birthdayEnabled`, `claimsEnabled`) and a number field `maxLiveEntries`.
- Buttons "Edit" and "Save". No arrows. Spacing 8/16/32 only. One form grid.
- With no row: show the defaults plus "Check-in has not been set up at this store yet."
- `typed-forms.ts`: `LOBBY_SETTINGS_EDIT = defineTypedForm({ form: 'lobby.settings', fields: [...] })`. Number fields use field rules + `nativeAttrs` like the other settings forms (t440-s2 live-check guard).

**Domain:** new `packages/domain/src/lobby/settings.ts`

`getLobbySettings(tx, actor, { storeId })`: authorize, then return the row or the defaults.

`setLobbySettings(tx, actor, { storeId, enabled, paused, maxLiveEntries, birthdayEnabled, claimsEnabled })`:
1. Run `uuidInput`, then `authorize(manage_customer_app, { storeId })` first.
2. Judge the input. A non-boolean is refused with "Choose on or off." `maxLiveEntries` must be an integer 1..500, else "Most waiting parties must be a whole number from 1 to 500."
3. Call `lobbyRepo.ensureLobbyStoreRow` (INSERT … ON CONFLICT DO NOTHING, column defaults), then `getLobbyStore(..., forUpdate true)`.
4. If nothing differs, return `{ outcome: 'unchanged' }` with no audit row.
5. Otherwise call `lobbyRepo.updateLobbySettings` (sets `updated_at`) and write one audit row `lobby.settings_set` (`settings`, `normal`, `store`, entity table `lobby_stores`, task T-741). Before/after hold only the changed fields.

Export both from `packages/domain/src/index.ts` like `setStoreDinerApp`.

**Files**
- `packages/db/src/repo/lobby.ts`: `ensureLobbyStoreRow`, `updateLobbySettings`. `getLobbyStore` returns all switch fields.
- `packages/db/src/audit/catalogue.ts`: `lobby.settings_set`. Pins go 450 -> 451.
- `packages/domain/src/lobby/settings.ts` (new) and `packages/domain/src/index.ts`.
- `apps/erp/src/app/settings/customer-app/`:
  - `LobbySection.tsx` (new)
  - `page.tsx`
  - `lib.ts`: `loadCustomerApp` adds `lobby`
  - `actions.ts`: `setLobbySettingsAction`, same shape as `setStoreDinerAppAction`. OK texts: "Lobby check-in saved." / "Nothing changed."
  - `typed-forms.ts`
  - `README.md`
- `apps/erp/src/app/settings/page.tsx` (hub row)
- `docs/decisions/CAPABILITY-MATRIX.md`
- `docs/tasks/741-erp-doors-lobby-limits-reasons.md` (this spec)

**Tests** (`packages/domain/tests/integration/t741-lobby-settings.test.ts`, real Postgres)
- ✅ An admin saves all five on a store with no row: the row is created and there is exactly 1 `lobby.settings_set`. The same save again returns `unchanged` and writes 0 new audit rows.
- ✗ Each of these is refused by both functions (AuthorizationError, nothing written, 0 audit rows): a manager without the grant, a cashier, and a holder of `manage_customer_app` at ANOTHER store.
- Range refusals with the exact sentences: 0, 501, 2.5 and "abc" for `maxLiveEntries`; "yes" for a switch.
- After an ERP save of `paused=true`, the POS `setPausedCore(false)` still works on the same row.
- Unit: `LobbySection` view text for a store with a row and a store with no row.
- Also run the UI guards: t687 spacing, t440-s2 live-check, action-link-sweep census, the t691 form grid, the production-caller ratchet. Lower baselines if they fall; never raise them.

**Done when:** the gates are green. In the lobby runbook, replace the runbook SQL step with a line pointing to the screen.

---

## S2: Lobby limits and the reservation party cap become settings (migration 0349)

**Decision:** lobby limits are PER STORE, as columns on `lobby_stores`, edited in the S1 record. They are not per-org business rules, because:
1. Diner routes run as `shareat_lobby`, which reads `lobby_stores` but not `business_rule_values`.
2. Check-in already locks that row, so reading the limits costs no extra queries.
3. The values are genuinely per store (shared Wi-Fi, floor size).

`PARTY_SIZE_MAX` (200) becomes the business rule `pos.party_size_max` (per org), because POS already gets rules through the snapshot.

| Value | Verdict | Door / reason |
|---|---|---|
| `LOBBY_CHECKINS_PER_IP_HOUR` 5 | Setting `lobby_stores.checkins_per_ip_hour` 1..50, default 5 | S1 record |
| `LOBBY_ENTRY_TTL_HOURS` 3 | Setting `lobby_stores.entry_ttl_hours` 1..12, default 3 | S1 record |
| `LOBBY_PARTY_MAX` 30 | Setting `lobby_stores.party_max` 1..30, default 30 | S1 record. 30 stays the DB ceiling (a format) |
| `PARTY_SIZE_MAX` 200 | Rule `pos.party_size_max` (count 1..200, default 200) | Business rules screen. 200 is the ceiling of every heads/diner_no CHECK |
| `LOBBY_CODE_ATTEMPTS` 5 | Constant (technical) | Collision-retry count |
| `LOBBY_POS_STALE_MINUTES` 5 | Constant (technical) | POS card heartbeat |
| `LOBBY_READ_LIMIT` 60/min (+ device limiter) | Constant (security) | In-memory anti-abuse |
| `LOBBY_NAME_MAX` 40, `NOTE_MAX` 60, `PARTY_MIN` 1 | Constant (format) | Mirrors DB CHECKs |
| Purge windows in `lobby/purge.ts` | Constant (privacy retention) | |
| `PIN_DIGITS`, `TABLET_EMPLOYEE_ID_MAX_DIGITS`, staff-code lockout | **Fixed constants (Ian, 19 Dec 2026: "PIN fixed"; bible row 568).** | `pin-rules.ts` untouched in S2 |

**Migration `0349_t741_s2_lobby_limits.sql`** (ADR-012 §5 header: task, why, LOCK BUDGET)
- `SET LOCAL lock_timeout='5s'`.
- Three `ADD COLUMN … integer NOT NULL DEFAULT n` (5, 3, 30).
- CHECKs `lobby_stores_checkins_per_ip_hour_check` (1..50), `lobby_stores_entry_ttl_hours_check` (1..12) and `lobby_stores_party_max_check` (1..30).
- Seed `pos.party_size_max = 200` for every org, exactly as 0338:66-76 does (`row_security off`, `effective_from 2000-01-01`, `set_by NULL`, reason 'Starting value').
- No new table and no grant change. Add the journal entry, and mirror the columns in `packages/db/schema/lobby.ts`.

**Rule:** `registry.ts` gains `'pos.party_size_max'`:
- label "Most people one reservation or table can hold"
- help "A bigger party is refused, never cut down. Split it into two bookings."
- count, 1..200, default 200, `RULE_ADMIN_CAPABILITY`, namespace `pos`

**Readers that must switch**
- Domain:
  - `lobby/checkin.ts` reads the IP limit and party max from the store row.
  - `lobby/refusal.ts`: `checkParty(size, partyMax)` refuses with "Party size must be from 1 to {partyMax}."
  - `lobby/staff.ts` (walk-in).
  - Every `lobbyRepo` function that takes `ttlHours` drops it. The SQL joins `lobby_stores` and uses `make_interval(hours => ls.entry_ttl_hours)`. Update the callers in checkin, core, birthday, claims and purge.
  - `listLobby` returns `partyMax`.
  - `setLobbySettings` takes the three new fields with these refusals:
    - "Check-ins from one network must be a whole number from 1 to 50 an hour."
    - "A waiting party is kept from 1 to 12 hours."
    - "The largest party must be a whole number from 1 to 30."
- Customer:
  - `handlers.ts` `handleStore` returns `partyMax`. The check-in cookie max-age becomes `entryTtlHours*3600`.
  - `cookie.ts`: `setCookieHeader(value, maxAgeSeconds)`, and `COOKIE_MAX_AGE_SECONDS` is deleted.
  - `app/lobby/lobby-view.ts` validation and the check-in page stepper take `partyMax`.
- POS:
  - `_lobby/Lobby.tsx` (`party >= 30`) uses `list.partyMax`.
- Party cap:
  - `rules-leaf.ts`: delete `PARTY_SIZE_MAX`. The sentence becomes `partySizeMaxSentence(n)`.
  - `pos-rules.ts`: `PosRules.partySizeMax`. Update every fake `readRules`.
  - `pos/reservations.ts`, `pos/order.ts` and the claim diner bound (PR #581's `DINER_NO_MAX` / `POS_CLAIM_DINER_RULES` ceiling) read the rule.
  - `snapshot.ts` adds `rules.partySizeMax`. `use-device-sync.ts`: a cached snapshot without it falls back to 200 (`shortcut:` comment).
  - `_orders/payloads.ts` `HEADS_MAX`, `_reservations/logic.ts` and `Reservations.tsx` use the snapshot value.
- Core: delete the three moved constants from `lobby-limits.ts`. Keep the rest, with a one-line reason each.

**Tests**
- Extend t741 with range refusals (0, max+1, 1.5) for the new fields, and the same three ✗ actors.
- Behaviour:
  - Store A at `checkins_per_ip_hour=2` refuses the 3rd check-in while store B accepts it.
  - With `entry_ttl_hours=1`, an entry 61 minutes old expires while store B's does not.
  - With `party_max=10`, a party of 11 is refused and the store response says `partyMax: 10`.
- `pos.party_size_max=50`:
  - a reservation of 51 is refused with "A reservation can hold at most 50 people. Split it into two bookings.";
  - the snapshot carries 50;
  - `setBusinessRule` 201 is refused;
  - the manager ✗ assertion holds.
- The seed equals the registry default (extend the existing test).
- t455-s9a lobby diner role still passes.

**Done when** both of these return nothing:
- `git grep -E "LOBBY_(CHECKINS_PER_IP_HOUR|ENTRY_TTL_HOURS|PARTY_MAX)|PARTY_SIZE_MAX\b"`, outside tests and the registry;
- a grep for the party literal 30 in `pos/_lobby`.

Full gates green.

---

## S3: Reason lists get an ERP screen (migration 0350)

**Table `reason_options`** (new `packages/db/schema/reason-options.ts`, exported from the schema index)
- Columns:
  - `id uuid pk default uuidv7()`
  - `org_id` (FK organizations)
  - `kind text`, `label text`
  - `sort_order int default 0`, `active bool default true`
  - `created_by`/`updated_by uuid null` (null only for seed rows; composite same-org FKs)
  - `created_at`, `updated_at`
- `unique (org_id, id)`.
- CHECKs:
  - `kind in ('line_cancel','table_void','kitchen_cancel','heads_unlock','birthday_decline','claim_reject')`
  - `btrim(label) <> '' and char_length(label) <= 80`
  - `sort_order between 0 and 999`
- Per org.

**Migration 0350**
- Create the table.
- Unique index `reason_options_org_kind_label_unique on (org_id, kind, lower(btrim(label)))`, with a NOTE in the schema file.
- ENABLE + FORCE RLS, with the policy `reason_options_org_isolation` via `app_current_org()` and a WITH CHECK.
- REVOKE, then GRANT `shareat_app` SELECT, INSERT and UPDATE (label, sort_order, active, updated_by, updated_at). No DELETE. No lobby or diner grant.
- Seed every org from today's lists in today's order, `sort_order` 10, 20, 30…, without "Other":
  - line_cancel: Wrong item / Customer changed mind / Duplicate
  - table_void: Customer left / Wrong table / Test
  - kitchen_cancel: Out of stock / Customer request / Wrong order
  - heads_unlock: Server is busy / Server cannot count / Count already agreed
  - birthday_decline: Too busy right now / Not available today / We cannot play it at this time
  - claim_reject: the four sentences in `_lobby/claims.ts`
  - Read the real current lists from code and use those exactly.
- Journal entry.

**"Other" stays a UI constant.** It is appended for the four typed kinds only. birthday_decline and claim_reject never take free text.

**Registry rows**
- `packages/db/src/cutover/classification.ts`: `reason_options: { class: 'keep', reason: 'T-741: the company POS reason lists (cancel, void, kitchen, heads unlock, birthday decline, claim reject). Configuration; seeded by 0350 from the lists the code used to hold.' }`
- `packages/db/src/rls/registry.ts`: `reason_options: { scope: 'org_column', reason: 'T-741: an org own reason lists. No diner or lobby grant: a diner sees a claim reject label only as stored on the claim.' }`

**Capability:** reuse `manage_business_rules`. Add a matrix note: "T-741: also the company reason lists (`/settings/reasons`). Denial: `t741-reason-options.test.ts`."

**Domain:** `packages/domain/src/pos/reason-options.ts`
- `listReasonOptions`, `createReasonOption` and `updateReasonOption`: authorize, judge, write, audit.
  - The audit actions are `reason_option.created` and `reason_option.updated`. A repeat returns `unchanged`.
- Refusals:
  - "A reason needs words, up to 80 characters."
  - "That list already has this reason."
  - "Order must be a whole number from 0 to 999."
  - "Choose a list."
  - "Keep at least one active reason in this list." (applies to birthday_decline and claim_reject only)
- `activeReasonsForOrg(tx, orgId)` returns the active rows, ordered by sort_order and then label.

**Screen `/settings/reasons` ("Reason lists")**
- In the hub, under the Company section: `writeCap="manage_business_rules"`, hint "The reasons the POS offers for a cancel, a void, an unlock, a birthday decline or a claim reject."
- Add it to `route-capability.ts` and `nav-crumbs.ts`, and follow the `expense-categories` layout.
- Desktop: one table per list (Reason · Order · Status · Edit), one Edit per row, and an "Add reason" form under each table.
- Phone: stacked cards. No arrows.

**Readers that must switch**
- `snapshot.ts` `body.reasons` comes from `activeReasonsForOrg`. In `use-device-sync.ts`, a cached snapshot without it gives `[]`, so only "Other" shows.
- `_orders/payloads.ts`: delete the four hard-coded lists and add `reasonsOf(snapshot, kind)`, which appends "Other" for the typed kinds. `OrderDialogs.tsx` and `KitchenDialogs.tsx` call it.
- `_lobby/birthday.ts`: delete `BIRTHDAY_DECLINE_PRESETS`. `BirthdayPrompt.tsx` reads the snapshot. The birthday decline action takes `reasonId`; the server loads the active `birthday_decline` row and stores its label.
- `_lobby/claims.ts`: delete `CLAIM_REJECT_REASONS` and `claimRejectText`. `ClaimDialog.tsx` reads the snapshot. The claim reject action's `reasonCode` becomes `reasonId`, looked up server-side. Keep the free-text refusal.

**Out of S3:** `table_change` (`CHANGE_REASON_LABELS`) stays a constant. Its keys are stored under a DB CHECK.

**Tests**
- t741-reason-options:
  - ✅ create, rename, reorder and deactivate, each with one audit row;
  - a repeat gives `unchanged`;
  - ✗ a manager and a cashier are refused on all three functions;
  - another org's row is invisible, and updating it is refused;
  - each refusal sentence;
  - the seed matches the pre-0350 lists.
- The snapshot carries the active rows in order.
- Actions refuse an inactive or unknown `reasonId` and free text.
- The registry/classification guards pass. Raise the audit pins.
- Unit: `reasonsOf`.

**Done when:** a grep for the old list names is empty outside 0350 and tests, and the full gates are green.

## Risks
- The S2 TTL-into-SQL change touches every lobby integration test that passes `ttlHours`.
- The main checkout's branch `docs/settings-simplification` has uncommitted settings-hub edits; reconcile them when it lands.
