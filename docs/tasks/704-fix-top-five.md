# T-704 — Fix the top five slow spots (from the T-703 measurement)

**Status (21 Dec 2026):** S0, S1 and S4 shipped (PRs #609, #616). S5 is on hold until the actions are measured. The rest is open. **Earlier:** specced 20 Dec 2026 (BOSS) from one week of real timing. **Model:** Sonnet builders; S1 touches `packages/auth`, so AUDIT audits it.
**Data:** `webapps\speed-2026-12-19.log` (543 timed requests, 12 to 19 Dec, production) and `webapps\top-queries-2026-12-19.csv`.
**Limits of the sample:** almost all one back-office user (455 lines `firebase`, 0 `pin`), so it says nothing about the till or tablets.
Server-action lines record 0 statements (S0 below), so action causes are read from code.
**Memory (`webapps\memsample-2026-12-19.log`, 2,015 samples, 12 to 19 Dec):** used 591 to 863 MB (median 656), lowest available 1,104 MB,
load never above 1.07. Memory is not what makes pages slow, so no memory fix comes before the speed fixes. Two things to settle:
**the server has 2 GB of memory, 2 processors and no swap** (`free -m; nproc`, run by Ian 20 Dec: total 1967, swap 0, nproc 2),
not the 4 GB every document says (CLAUDE.md, the bible, DEF-238 text: corrected at wrap-up, DEF-1066);
and `erp_rss_mb` sits at 62 to 67 MB all week, too small and too flat for the app's Node process, so the sampler is probably
measuring a wrapper process (DEF-1064).

## The ranked list (signed-in visits, averages)
| # | Where | Wait | In database | Statements (avg / worst) | Cause (code read, 20 Dec) |
|---|---|---|---|---|---|
| 1 | `/channel-settlements/review` | 5.2 s | 5.1 s | 356 / 391 | The per-store permission loop runs about 5 times per load, 3 to 4 statements per store each; plus up to 40 single-day `dayBlockers` calls |
| 2 | `/channel-settlements` | 1.9 s | 1.9 s | 132 / 412 | Six transactions; permissions read three times; a per-store `can` loop |
| 3 | `/` dashboard | 1.8 s | 1.0 s | 124 / 375 | `storesOfWord`: about 20 capability words x stores x 3 to 4 statements; two tiles open their own transactions |
| 4 | `/settings/pos-link` (+ its save, 1.9 s) | 1.1 s | 0.2 s | 26 | The page waits for the old POS (10 s timeout) and the old ERP's Firestore (15 s) per linked store before it paints |
| 5 | Actions on `/sales-days/new` | 2.6 s (to 4.4 s) | not measured | not measured | Import holds a transaction open across two POS calls made one after another, then waits for a 7-day re-check |

Each statement costs 8 to 15 ms end to end, so the lever is fewer round trips, not faster SQL. The database itself is idle: 68 s of
statement time in the whole week.

**Looked at and NOT in the five:** the driver's type lookup (11,475 calls, 33 s) is the 2-minute relay timer starting a new process
each tick (two clients each); it costs 3 ms a tick and no page waits for it. `scheduler_runs` grows about 10,000 rows a week with no
clean-up and no index for the "unfinished runs" read (68 ms, 22 calls): logged as DEF-1063, with a retention question for Ian.
Loading outlines for these pages come with the UI UX branch (`uiux/re-audit-dec19`), not this task.

## S0 — make action lines count statements (measurement, do first with S4 or S5)
`apps/erp/src/lib/speed.ts:22` keeps the probe in a React `cache()` box. Outside a render (every server action) `cache()` does not
memoize, so the counter is lost: 112 of 112 action lines say `stmts 0, dbMs 0`. Fix: `beginSpeed` also puts the probe in an
`AsyncLocalStorage` (`enterWith`), and the resolver reads `box().probe ?? als.getStore()`. Test: a real action path (not the mocked
resolver in `t703-speed-counters.test.ts`) records a non-zero count. `markOutcome` then works in actions too. No behaviour change.

## S1 — one read of a person's permissions, decided per store in memory (fixes most of rows 1 to 3)
- New in `packages/auth` (beside `heldCapabilities`, `authorize.ts:372-401`, which shows the shape):
  `storesWhereAllowed(tx, actor, capability, storeIds): Promise<Set<string>>`. It reads the role, the blocks, the grants, which of the
  stores belong to the organisation and the person's store scope ONCE (a fixed number of statements, whatever the store count), then
  applies EXACTLY the rules `can(tx, actor, capability, { storeId })` applies. It is a second reader of the same rules, never a second
  set of rules: share the decision code with `can` (extract the pure part), do not copy it.
- **The proof (must):** an integration test that builds people across the matrix (each role; a grant; a store-scoped grant; a block;
  a store-scoped block; in scope and out of scope; a store of another organisation; super admin authority) and asserts, for every
  person x capability sample x store, `storesWhereAllowed(...).has(store) === await can(...)`. Plus a statement-count test (helper:
  `queryCounter`, `packages/domain/tests/integration/t511-s5b-review-batch.test.ts:50`): the count with 2 stores equals the count with 8.
  Fail-before by mutation: break one rule in the shared decision code and the equivalence test goes red.
- Callers changed in this slice, each proven to return what it returned before:
  `visibleStoreIds` (`packages/domain/src/settlement-intake/review.ts:100-105`), `listReviewStores` and the channel loop in
  `listMissingFileDays` (`apps/erp/src/app/channel-settlements/review/lib.ts:19-25,51`), `apps/erp/src/app/channel-settlements/page.tsx:94-96`,
  and `storesOfWord` (`apps/erp/src/app/dashboard/tiles.tsx:155-167`).
- `authorize()` itself, its refusal sentences and its audit behaviour are untouched. This helper only LISTS; every write still calls `authorize`.

### S1 conditions (AUDIT, 20 Dec, design approved on these; from `authorize.ts:186-321` on origin/main)
1. **Shape of the extraction.** The shared pure core returns a REASON code, not a boolean: `null` (allowed) or `no_role` / `not_active` /
   `blocked` / `role_may_not` / `no_store` / `store_not_in_org` / `not_in_scope` / `close_period_scope`. `decide()` maps the code to
   today's lazy refusal closures. The savepoint lookups, the refusal wording and `enqueueAuthorizeDenied` stay OUTSIDE the core. The check
   ORDER is preserved exactly, so the same refusal sentence wins as today. No existing `packages/auth` test file is edited (refusal-text,
   T-341, T-688, T-612 suites stay green, untouched).
2. **Copy these semantics exactly; do not "fix" them.** (a) Account status comes from the role row (`access.ts:56-76`): not `active` is
   refused; read it in the same statement. (b) Blocks use EXACT store equality (`person-capability-blocks.ts:59-61`): an org-wide block
   row (store null) does NOT block a store-scoped capability; `super_admin` skips blocks entirely. (c) A grant matches store null OR this
   store (`access.ts:1150-1169`), and only when `grantsConfer(capability)` is true. (d) Neither `storeBelongsToOrg` nor
   `personHasStoreScope` looks at `stores.is_active`: an inactive store in scope is ALLOWED; callers filter active stores themselves.
   (e) The helper THROWS for any capability in `CONDITIONAL_CAPABILITIES` (close-period for a manager reads whole-org cover, which is not
   per store).
3. **Store-scoped capabilities only.** The helper throws for an org-scoped or platform-scoped capability (for those, `can` never looks
   at the store, so an equivalence test would force foreign stores into the list). It uses `actor.orgId`, as `can` does. `canAt` takes
   the organisation from the STORE (`authorize.ts:162-166`; callers `dispositions.ts:67`, `usage-check-report.ts:79`): those callers are
   NOT touched. Each switched caller is proven against the exact function it replaces; if a listed caller turns out to use `canAt`, leave
   it and report.
4. **Matrix additions:** no role; revoked role; account pending / suspended / ended; super admin holding a block row (ignored); org-wide
   block on a store capability (does not block); grant on a role-only capability (`grantsConfer` false, ignored); person-level grant vs a
   store grant at another store; revoked grant; revoked block; inactive store in scope; store in the org without scope; a store id that
   does not exist; duplicate ids in the input; empty input (empty set, zero statements); a foreign-org store id (reads as absent under
   RLS). Statement count measured with 1 store and with 20: equal (expect about 5: role with status, blocks, grants, stores-in-org, scope).
5. **Mutation fail-befores on the shared core**, each turning equivalence tests red: remove the block check; make the grant's store match
   exact-only; drop the status check.
6. The helper's doc comment says it LISTS for display and never gates a write.

## S2 — the review page reads once (row 1) — after S1, same branch chain
- `visibleStoreIds` is computed once per request and passed to `listActiveReviewDays`, `listBookedReviewDays`, `listPeriodCharges` and
  `chargeViews` (`review.ts:252,292,634,~611`), instead of four times.
- `listMissingFileDays` (`review/lib.ts:46-76`): the up-to-40 single-day `dayBlockers` calls become one batched `dayBlockersForLines`
  call for days that already have a line; days with none keep the "no file" sentence. Equivalence test: for a fixture of 12 missing days
  (some with a line, some without, two stores), the new list equals the old list, sentence for sentence.
- Target, on the fixture: the page's loaders run under 60 statements, and the count does not change between 2 and 8 stores.

## S3 — fewer transactions on the list page and the dashboard (rows 2, 3) — after S1
- `channel-settlements/layout.tsx:14` and `page.tsx:91` use the memoized `heldFor` instead of their own `heldCapabilities` reads.
- Dashboard tiles `findingsFor` (`tiles.tsx:492`) and `statutoryTileFor` (`tiles.tsx:569`) take the tiles' shared `ctx.tx`.
- NOT done here: raising the web client's `idle_timeout` (20 s). Nobody has established the database's connection limit or each
  process's pool size (ERP, customer app, relay), and the memory log is unread; the gain is one handshake on a few hundred requests a week.
- Target: dashboard under 60 statements for an administrator on the fixture; same tiles, same figures (snapshot of the tile values before and after).

## S4 — `/settings/pos-link` paints without waiting for the old systems (row 4) — independent
- The per-store old-POS and old-ERP reads (`lib.ts:122-152`, `275-304`) render inside `<Suspense>` with the page's existing skeleton
  style, so the page and its saved settings show at once and each store's live part fills in.
- `linkStoreToPosAction` (`actions.ts:51-98`) keeps its validation read of the POS store list (a save must not trust a stale list).
- No timeout value changes. A failed or slow read shows the sentence it shows today.
- Test: with the POS reader stubbed to hang, the page's first paint still contains the saved link rows.

## S5 — the sales-day import does not hold a transaction across the network (row 5) — ON HOLD until S0 is live and re-measured
**Why on hold:** three action ids were timed on `/sales-days/new` and none is mapped to a function yet (the ids map through the release's
`server-reference-manifest.json`, which is not on this machine). If the slow one is the plain create and not the import, this slice
fixes the wrong thing. S0 makes the next week's lines show statements and time in the database per action; BOSS re-reads, then releases S5.
The same holds for the slowest actions of the week, which this list does not explain yet: `/channel-settlements/review` (5.6 to 6.1 s,
3 calls), `/channel-settlements/upload` (6.2 s, 1 call) and one dashboard action (7.5 s, 1 call). S1 and S2 are EXPECTED to cover the
review ones (an action that redirects renders the slow page again), but that is not proven.
When released, the permission check stays BEFORE the outbound POS call (a short read first), not only inside the write transaction.
- `runImport` (`packages/domain/src/sales-days/import.ts:104…`): fetch `sales` and `sold_items` in parallel and BEFORE the write
  transaction opens; the transaction only checks and writes. Every check that exists today still runs inside the transaction (the link
  re-check included). Same refusal sentences.
- `recheckRecentDays` (`apps/erp/src/app/sales-days/actions.ts:172-176`) moves to `after()`, so the person lands on the new day at
  once. Its results already show on the days it touches; if anything on the landing page reads its result, stop and report.
- Tests: the existing import tests stay green untouched; one new test proves no fetch happens while a transaction is open (order of calls on a stub).

## Order
S0 and S4 first (independent, no auth code). S1's design goes to AUDIT before its build. S2 and S3 after S1. S5 after the re-measure.

## Gates (every slice)
`npx tsc --noEmit -p apps/erp`; the touched integration files; for S1 also the whole `packages/auth` integration folder and
`t412`, `t402-s1b`, `t453` if an audit action or census changes (none should). Full suite runs in CI at the PR.

## Done outputs
Per slice: branch `perf/t704-s<N>-…` (S2 and S3 branch from S1), one commit, statement counts before and after on the fixture,
fail-before lines, what was not run. After all five are live for a week, BOSS pulls the log again and writes the new table here.
