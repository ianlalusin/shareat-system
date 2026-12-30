# Spec: POS Service Speed Scorecard (Guest-Count Confirmation & Kitchen Prep)

> **Status:** Approved by Ian (30 Dec 2026) — **migration number not yet reserved** (next free on `origin/main` is `0370` after `0369_def1107_remittance_alloc_account.sql`).
> **Phase 1 (this PR):** Approved spec + pure scoring module (`packages/domain/src/pos/service-speed.ts`) + unit tests. `scoreGuestConfirmations` and `scoreKitchenPrep` are temporarily added to `docs/production-caller-baseline.txt` until Phase 2 wires `/reports/service-speed`.
> **Phase 2 (next PR, after migration number reserved):** SQL migration, `confirmHeads` / `markLineServed` writes, repo queries, `/reports/service-speed` page, integration & capability-gate tests.
> **Risk class:** Medium–High for Phase 2 (touches `table_sessions` / `table_session_lines` schema, immutability triggers, and staff-visible metrics).

## 1. Goal

Score **two operational speeds** for dine-in service, without gaming, backfill fiction, or unfair individual blame:

1. **Table guest-count confirmation speed** — how fast a server confirms the head count after a table opens.
2. **Kitchen order prep speed** — how fast kitchen lines move from sent to served relative to each station's `sla_minutes`.

## 2. Why current data cannot be scored directly

| Metric | What exists today | Gap / Hazard |
|---|---|---|
| Guest-count confirmation | `table_sessions.opened_at_device`, `heads_server`, `pos.heads_changed` audit row (`packages/domain/src/pos/order.ts:534-548`) | No `heads_confirmed_at` or `heads_confirmed_by` columns on `table_sessions` (`0238_t523_pos_v2_schema.sql:125-141`). `audit_log` must not be parsed as a reporting fact table. |
| Kitchen prep speed | `table_session_lines.added_at_device`, `served_at_device`, `served_by`, `paid_cleared_qty`, `kitchen_stations.sla_minutes` (`pos-v2.ts:382-395`) | On partial serves, `served_at_device` / `served_by` are **overwritten with the latest serve**. `markLineServed(..., { byPayment: true })` marks unpaid-cleared lines as served even though nobody cooked or brought them. `served_by` records who tapped **Serve**, not necessarily who cooked. |

## 3. Schema changes (Phase 2 — 1 migration, reserve number first)

### 3a. `table_sessions`
- `heads_confirmed_at timestamp with time zone` — confirmation time of the **first** server count (`confirmHeads`).
- `heads_confirmed_by uuid REFERENCES persons(id)` — who submitted that first server count.
- **Check constraint:** `(heads_confirmed_at IS NULL) = (heads_confirmed_by IS NULL)`.
- **Grant:** extend `UPDATE` column grant for `shareat_app` to include `heads_confirmed_at`, `heads_confirmed_by`.
- **Index:** `(org_id, store_id, opened_at_device)` where `mode = 'dine_in'`.

### 3b. `table_session_lines`
- `first_served_at_device timestamp with time zone` — written on the **first** non-payment serve (`byPayment = false`), frozen thereafter.
- Update the existing immutability trigger (`0308_t671_paid_cleared.sql:51-52`) to allow setting `first_served_at_device` once when `OLD.first_served_at_device IS NULL` and freeze it afterward.
- **Grant:** add `first_served_at_device` to `shareat_app` column-level `UPDATE` grant.

> **No backfill fiction:** Rows created before the migration keep `NULL` timestamps and are excluded from averages. The screen displays a warning banner naming the date recording began (matching `/findings/scorecard`).

## 4. Exact formulas & exclusions (implemented in `service-speed.ts`)

### 4a. Guest-count confirmation speed
- **Eligible:** `mode === 'dine_in'`, `status !== 'voided'`, `headsConfirmedAt !== null`, `headsConfirmedAt >= openedAtDevice`.
- **Open unconfirmed:** `mode === 'dine_in'`, `status === 'open'`, `headsConfirmedAt === null`.
- **Duration:** `confirmSeconds = (headsConfirmedAt - openedAtDevice) / 1000`.
- **Target:** default **300s (5 minutes)** — passed in as `targetSeconds`.
- **Metrics (overall + per `headsConfirmedBy`):**
  - `confirmedCount`, `medianSeconds`, `withinTargetPct` (`confirmSeconds <= targetSeconds`), `unconfirmedOpenCount`, `clockSkewExcluded`, `suppressed` (`confirmedCount < minSample`, default `5`).

### 4b. Kitchen order prep speed
- **Eligible:** `kitchenStationId !== null`, `cancelledQty < qty`, `paidClearedQty === 0`, `servedAtDevice !== null`, `servedAtDevice >= addedAtDevice`.
- **Duration:** `prepMinutes = (servedAtDevice - addedAtDevice) / 60_000` (SLA judged on last serve — whole order out). When `firstServedAtDevice` is present and valid (`>= addedAtDevice`), also compute `firstServeMedianMinutes`.
- **Target:** each line's own station's `slaMinutes` (never hardcoded).
- **On-time rule:** `prepMinutes <= slaMinutes` (`>` is late).
- **Default grouping:** store summary + per **kitchen station** (fair when multiple cooks share a station), plus optional drill-down labeled **"Marked served by"** (never "Cooked by").
- **Metrics:** `servedLineCount`, `medianMinutes`, `p90Minutes`, `onTimePct`, `lateCount`, `paidClearedExcluded`, `clockSkewExcluded`, `voidedOrCancelledExcluded`, `firstServeMedianMinutes`.

## 5. Permissions & Screen (Phase 2)
- Route: `/reports/service-speed` (store scope via `storeListScope`).
- Gate: `view_financial_reports` (store-scoped; `manager`, `admin`, `super_admin` true, `staff` false in `packages/auth/src/capabilities.ts:1168`).
- Default date range: trailing 7 Manila business days.
