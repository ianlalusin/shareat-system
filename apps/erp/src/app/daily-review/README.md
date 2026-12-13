# daily-review

## Overview

The daily review at `/daily-review` (T-717 S1). The stored digest of one business day: what the stores recorded that deserves a human look, ranked by amount, each line linking to its record.

Parent blueprint: [up one directory](../README.md).

## Interface

- Page route `/daily-review` (`?date=YYYY-MM-DD`, default yesterday; `?store=` narrows to one store).
- [lib.ts](./lib.ts) — `viewerScope`, `pickDay`, `reviewFor`, `withOrgPrincipal`.
- [actions.ts](./actions.ts) — `acknowledgeDailyHitAction` ("Mark seen", 30 days, with a note).
- [page.tsx](./page.tsx) — `DailyReviewPage`.

## Invariants

- Gated by `view_daily_review`; a viewer sees only stores they hold it for, and only hits whose record screen they could open there (`visibleHits` in the domain).
- Read-only: marking a line seen reuses the findings acknowledgement and never changes the record.
- The route exports `dynamic = 'force-dynamic'`.

## Side Effects

- `acknowledgeDailyHitAction` writes one `finding_acknowledgements` row.
