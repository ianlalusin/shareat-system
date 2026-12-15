# replay

## Overview

The v1 replay at `/replay` (T-725 R0). Replays what the old ERP holds into this system through the domain, then shows one row per store, day and kind: v1 records and amount, v2 records and amount, refused count, and Match or Differs (equal count AND amount to the centavo, nothing refused or changed).

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/replay` (`?from=`?from=&to=&store=` pick the rangeto=` pick the range, all stores, `?open=<kind>|<storeId>|<date>` shows the refused or changed records behind a red row).
- [actions.ts](./actions.ts) - `replayAction` ("Replay these days"), `wipeAction` ("Wipe these days", behind a confirm panel). Both call `replayRun` / `wipeReplay` in `@shareat/domain`.
- [page.tsx](./page.tsx) - `ReplayPage`.

## Invariants

- Gated by `run_legacy_replay` (super admin and admin, by role only). The domain re-checks it on every call.
- v1 is only READ (`liveV1ErpDocLister`, `.get()` only). Nothing here writes to it.
- A range is at most 92 days and stops at each store's "Last day on v1".
- The route exports `dynamic = 'force-dynamic'`.

## Side Effects

- T-726: the match has three colours. Green = equal count and amount, no refusals, no unresolved checks; amber = landed but a CHECKED field waits for a kind not yet replayed ("Waiting for remittance"); red = a refusal, a change in v1, or a check mismatch (v1 against v2 shown under "Show why"). The **Gaps** tab (`?tab=gaps`) lists every refusal for money v2 has no place for: field, store, day, amount.
- `replayAction` runs the `sales_day` kind and then the `remittance` kind. It creates sales days and remittances as the system actor "v1 replay (system)" and writes `v1_replay_runs` / `v1_replay_links` rows; each landed day has a `replay.sales_day_landed` audit row.
- `wipeAction` reverses only the remittances and voids only the sales days the replay made (remittances first), deletes their links and writes one `replay.wiped` audit row.
