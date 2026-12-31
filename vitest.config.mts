import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// T-400: >1 runs integration files in parallel, one cloned database per worker.
const ISOLATED_FILE = 'packages/domain/tests/unit/t511-s3-worker-containment.test.ts';
const integrationWorkers = Number(process.env.INTEGRATION_WORKERS ?? 1);

// Workspace packages are resolved from source, matching tsconfig paths and
// next.config's transpilePackages. One copy of the truth, three resolvers agreeing.
const alias = {
  // T-348 S2 — apps/erp's own tsconfig maps `@/*` -> `./src/*` (Next's own resolver honours it
  // fine), but nothing here did: every prior `@/components/...` import in a rendered page was
  // covered by a `vi.mock`, so the gap was silent until `PageDescription` became a SECOND,
  // unmocked `@/components/shell/*` import next to the always-mocked `Page` — "Cannot find
  // package '@/components/shell/PageDescription'" is this alias missing, not the component.
  // ⚠️ Single-app assumption, kept at ROOT deliberately, not scoped into a project's own
  // `resolve.alias`: the only project that runs `apps/erp/tests/*.test.ts` is `unit` below, and
  // `unit`'s own include glob already spans `packages/**` and `tests/unit/**` — repo-wide, not
  // erp-scoped — plus `apps/**` for EVERY app, so a future `apps/customer` test would
  // land in that same project and inherit this alias either way. Moving it into `unit`'s block
  // would look narrower without being narrower. `apps/customer` is reserved, not
  // built today (RULES §"out of scope") — the day it gets its own `@/` imports under test,
  // `unit`'s glob needs splitting into a per-app project FIRST, and this alias follows that split.
  '@': `${root}apps/erp/src`,
  '@shareat/core/money': `${root}packages/core/src/money.ts`,
  '@shareat/core/backdrop': `${root}packages/core/src/backdrop.ts`,
  '@shareat/core/datetime': `${root}packages/core/src/datetime.ts`,
  '@shareat/core/logger': `${root}packages/core/src/logger.ts`,
  '@shareat/core/speed': `${root}packages/core/src/speed.ts`,
  '@shareat/core/env': `${root}packages/core/src/env.ts`,
  '@shareat/core/exif': `${root}packages/core/src/exif.ts`,
  '@shareat/core/sentence': `${root}packages/core/src/sentence.ts`,
  '@shareat/core/csv': `${root}packages/core/src/csv.ts`,
  '@shareat/core/face-seal': `${root}packages/core/src/face-seal.ts`,
  '@shareat/core/face-constants': `${root}packages/core/src/face-constants.ts`,
  '@shareat/core/production-hosts': `${root}packages/core/src/production-hosts.ts`,
  '@shareat/core/pin-rules': `${root}packages/core/src/pin-rules.ts`,
  '@shareat/core/lobby-limits': `${root}packages/core/src/lobby-limits.ts`,
  '@shareat/core/site-limits': `${root}packages/core/src/site-limits.ts`,
  '@shareat/core/csp-report': `${root}packages/core/src/csp-report.ts`,
  '@shareat/core': `${root}packages/core/src/index.ts`,
  '@shareat/db/pos-v1/wire': `${root}packages/db/src/pos-v1/wire.ts`,
  '@shareat/db/schema': `${root}packages/db/schema/index.ts`,
  '@shareat/db/client': `${root}packages/db/src/client.ts`,
  '@shareat/db/pg-error': `${root}packages/db/src/pg-error.ts`,
  '@shareat/db': `${root}packages/db/src/index.ts`,
  // ⚠️ Subpath BEFORE the bare name — same ordering rule as `@shareat/auth/errors` below.
  '@shareat/domain/money-lines': `${root}packages/domain/src/shared/money-lines.ts`,
  // T-326 — mirrors '@shareat/domain/money-lines' above; same exact-match-before-bare-name rule.
  '@shareat/domain/money-input': `${root}packages/domain/src/shared/money-input.ts`,
  // T-386 - the item-code rule is a client-safe leaf (ItemCodeField imports it in the browser); exact entry before the bare name.
  '@shareat/domain/item-code': `${root}packages/domain/src/item-code.ts`,
  // T-502 S4 - the item import caps (db-free leaf for the upload screen); exact entry before the bare name.
  '@shareat/domain/pack': `${root}packages/domain/src/shared/pack.ts`,
  '@shareat/domain/item-import-limits': `${root}packages/domain/src/items/import-limits.ts`,
  // T-441 - the upload control's db-free limits leaf (browser import); exact entry before the bare name.
  '@shareat/domain/files/limits': `${root}packages/domain/src/files/limits.ts`,
  // T-343 S5.0 — mirrors the two subpaths above: `refusal-leaf.ts` has no `@shareat/db` import
  // deliberately (a `'use client'` component may reach for `humanDate`/`internalFault` directly),
  // so it needs its own exact entry the same reason the other leaves above do.
  '@shareat/domain/refusal-leaf': `${root}packages/domain/src/shared/refusal-leaf.ts`,
  // ⭐ T-314 slice A — the clock terminal is a CLIENT path and must reach the fingerprint logic
  // without dragging `@shareat/db` into the browser bundle. T-266 proved that exact failure once
  // (`Module not found: Can't resolve 'net'`), which is why this leaf exists at all.
  '@shareat/domain/attendance/fingerprint': `${root}packages/domain/src/attendance/fingerprint/index.ts`,
  // T-187 slice 1 — mirrors the two subpaths above: `apps/erp`'s own tsconfig has no generic
  // `@shareat/domain/*` wildcard (only the root tsconfig does), so this leaf needs its own exact
  // entry rather than relying on the wildcard the way `npm run typecheck` (root config) does.
  '@shareat/domain/service-charge': `${root}packages/domain/src/service-charge/index.ts`,
  // T-440 - the field-rule leaf (CheckedForm / FieldCheck import it in the browser); exact entry before the bare name.
  '@shareat/domain/field-rules': `${root}packages/domain/src/field-rules/index.ts`,
  // T-475 - the business-rule leaf (RuleCheck imports it in the browser); exact entry before the bare name.
  '@shareat/domain/business-rules': `${root}packages/domain/src/business-rules/index.ts`,
  // T-502 s12 - the batch-payment allocator is a client-safe leaf (the invoice page's live preview imports it); exact entry before the bare name.
  '@shareat/domain/expenses/allocate': `${root}packages/domain/src/expenses/allocate.ts`,
  // T-637 - the document model (editor, renderer and server share it); db-free leaf, exact entry before the bare name.
  '@shareat/domain/documents/doc': `${root}packages/domain/src/documents/doc.ts`,
  // T-528 — the pure pricing leaf the POS tablet runs on the device; exact match before the bare name.
  '@shareat/domain/pos/price': `${root}packages/domain/src/pos/price.ts`,
  '@shareat/domain/pos/stand-label': `${root}packages/domain/src/pos/stand-label.ts`,
  // T-670 - how a refill reads and when a refill is early: db-free leaves the POS tablet bundle imports; exact entries before the bare name.
  '@shareat/domain/pos/refill-text': `${root}packages/domain/src/pos/refill-text.ts`,
  '@shareat/domain/pos/refill-flavours': `${root}packages/domain/src/pos/refill-flavours.ts`,
  '@shareat/domain/pos/refill-pacing': `${root}packages/domain/src/pos/refill-pacing.ts`,
  '@shareat/domain/pos/id-mask': `${root}packages/domain/src/pos/id-mask.ts`,
  '@shareat/domain/pos/rules-leaf': `${root}packages/domain/src/pos/rules-leaf.ts`,
  // T-651 - the menu order rule, a db-free leaf the POS tablet bundle imports; exact entry before the bare name.
  '@shareat/domain/menu/order': `${root}packages/domain/src/menu/order.ts`,
  '@shareat/domain/menu/online-price-rule': `${root}packages/domain/src/menu/online-price-rule.ts`,
  '@shareat/domain': `${root}packages/domain/src/index.ts`,
  // ⚠️ The subpath goes BEFORE the bare name: these are exact-match aliases applied in order, and
  // T-237's `@shareat/auth/errors` leaf (the error classes without `@shareat/db` behind them) is
  // otherwise left to node resolution, which does not read this workspace's `exports` map here.
  // Same reason `@shareat/core/env` and `@shareat/db/schema` are listed above.
  // T-640 - the AI package: the only code that talks to a model provider (adapters, model list, prices, privacy guard, key cipher).
  '@shareat/ai': `${root}packages/ai/src/index.ts`,
  '@shareat/auth/errors': `${root}packages/auth/src/errors.ts`,
  '@shareat/auth': `${root}packages/auth/src/index.ts`,
  '@shareat/etl/run': `${root}packages/etl/src/run.ts`,
  '@shareat/etl/capture': `${root}packages/etl/src/capture.ts`,
  '@shareat/etl/source-reader': `${root}packages/etl/src/source-reader.ts`,
  '@shareat/etl': `${root}packages/etl/src/index.ts`,
  '@shareat/etl-firestore': `${root}packages/etl-firestore/src/index.ts`,
  '@shareat/storage-firebase': `${root}packages/storage-firebase/src/index.ts`,
  '@shareat/sync-firestore': `${root}packages/sync-firestore/src/index.ts`,
};

export default defineConfig({
  resolve: { alias },
  test: {
    // ⭐ Let a test's own console output through. The golden master REPORTS its triage summary —
    // which classes of v1-vs-v2 divergence exist and how many — and a summary nobody can see is
    // not a report.
    disableConsoleIntercept: true,
    projects: [
      {
        // T-511 S3: this file feeds hostile xlsx files to memory-limited worker threads (~200 MB RSS each). It runs ALONE, after `unit`
        // (`npm run test`), so a hostile worker never shares the runner's RAM with the other unit forks (CI crashed with "heap out of memory").
        extends: true,
        test: {
          name: 'unit-isolated',
          include: [ISOLATED_FILE],
          environment: 'node',
          setupFiles: ['apps/erp/tests/helpers/flash-jar-setup.ts', 'apps/erp/tests/helpers/form-status-setup.ts'],
          maxWorkers: 1,
          execArgv: ['--max-old-space-size=512'],
        },
      },
      {
        extends: true,
        test: {
          name: 'unit',
          // ⭐ DEF-081: `tests/invariants/` and `tests/golden/` existed as empty directories and
          // matched NO include glob, so a test placed in either would never have run — while both
          // are named in the definition of done. A guard that does not execute is worse than no
          // guard, because it is credited. T-157 adds the first golden test and needs the glob to
          // be real; proven by watching a deliberately failing golden test actually fail.
          // `tests/invariants/` moved OUT to the integration project below (T-111) — the standing
          // invariant checks it holds post through the real `postEntry` against real Postgres, so
          // they are DB-touching by nature and belong with every other suite this file already
          // routes there, not here.
          include: [
            'tests/unit/**/*.test.ts',
            'tests/golden/**/*.test.ts',
            'packages/**/*.test.ts',
            'apps/**/*.test.ts',
          ],
          // A test that needs a database is not a unit test. CI runs the unit project
          // BEFORE migrations are applied, so a DB-touching test here fails on a fresh
          // database with "relation does not exist". Convention: anything under a
          // `tests/integration/` directory, anywhere, is an integration test.
          // T-437: apps/customer has its own vitest config too (same reason).
          exclude: ['**/node_modules/**', '**/.next/**', '**/tests/integration/**', 'apps/customer/**', ISOLATED_FILE],
          environment: 'node',
          // T-380 S1a / REV-2: an empty `next/headers` jar for any test that renders a page which
          // calls `withFlash` without mocking cookies itself (a test's own vi.mock still wins).
          setupFiles: ['apps/erp/tests/helpers/flash-jar-setup.ts', 'apps/erp/tests/helpers/form-status-setup.ts'],
          // T-604 S1c: tests that read every task file or page (deferral-staleness, toc-freshness, pages ledger) overran 5 s on a cold disk.
          testTimeout: 15_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          // T-111 (DEF-081): `tests/invariants/` holds the standing, continuous invariant checks
          // (bible §16.1) — they post through the real `postEntry`, so they need real Postgres and
          // run here, not under `unit`.
          include: [
            'tests/integration/**/*.test.ts',
            'tests/invariants/**/*.test.ts',
            'packages/**/tests/integration/**/*.test.ts',
            // T-247 (DEF-221): apps/erp/tests/integration/** matched no include glob here and
            // was excluded from the unit project below — a file placed there the obvious way
            // (mirroring packages/**/tests/integration/** above) was collected by no project and
            // silently never ran. See tests/unit/integration-glob-guard.test.ts for the durable
            // guard against the next such directory.
            'apps/**/tests/integration/**/*.test.ts',
          ],
          exclude: ['**/node_modules/**', '**/.next/**'],
          environment: 'node',
          setupFiles: ['tests/integration/setup.ts', 'apps/erp/tests/helpers/flash-jar-setup.ts', 'apps/erp/tests/helpers/form-status-setup.ts'],
          // T-400: opt-in parallel files, one DB per worker (tests/integration/setup.ts).
          fileParallelism: integrationWorkers > 1,
          maxWorkers: integrationWorkers > 1 ? integrationWorkers : undefined,
          testTimeout: 30_000,
          // T-285 (DEF-313): `testTimeout` and `hookTimeout` are SEPARATE vitest settings — raising
          // one does not raise the other. Whoever set `testTimeout: 30_000` above for exactly this
          // package's slow-under-load Postgres fixtures did not also set `hookTimeout`, so every
          // `beforeEach` truncate here was silently defaulting to vitest's global 10_000ms. Measured
          // (docs/tasks/285-def-313-truncate-hook-timeout.md): a `TRUNCATE … CASCADE` from
          // `organizations` reaches 124 of 128 tables regardless of how narrow the caller's explicit
          // list is (every test creates its own org/store/persons, so all three — and everything
          // that references them — must be cleared every time; narrowing the list does not shrink
          // the closure). Under real concurrent load this legitimately runs several seconds, and
          // self-induced contention measurements reached 32.9s. `hookTimeout: 30_000` matches the
          // precedent already adopted in `firebase/vitest.config.ts:8,10` and
          // `spike/firestore-two-lane/vitest.config.ts:8,10 (removed in T-763; last present at commit 9e7c17cc6)`, which pair the same two settings for
          // the same reason. Deliberately NOT set on the `unit` project above — those tests never
          // touch a database, and a hung unit hook has no business taking 30s to say so.
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
