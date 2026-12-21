# T-772 — Collect CSP Report-Only violations (ERP + customer server)

Status: SPEC (BOSS, 21 Dec 2026). Ian: "Go" (21 Dec) on "add a small page that receives CSP reports and writes them to the server log".

## Why
#630 put `Content-Security-Policy-Report-Only` on the ERP and the customer server, with no report address. Violations show only in each device's console, so nobody sees them. Before the policy can be ENFORCED, we need a few days of real reports from tablets (POS, clock face engine) and phones. Goal: every violation a real browser sees lands in the server log, safely, cheaply, with no personal data.

## Build
1. **Shared sanitiser** — `packages/core/src/csp-report.ts` (new subpath `@shareat/core/csp-report`; add its exact alias to `apps/customer/vitest.config.mts`, per the core-subpath rule):
   - `parseCspReports(contentType: string, body: string): CspViolation[]` — accepts BOTH formats:
     - legacy `report-uri`: `application/csp-report`, body `{"csp-report": {...}}`;
     - Reporting API `report-to`: `application/reports+json`, body `[{type:"csp-violation", url, body:{...}}]` (ignore other `type`s).
   - Each `CspViolation` keeps ONLY: `directive` (effective/violated directive), `blocked` (blocked URI reduced to scheme+host, or the keyword as sent: `inline`, `eval`, `wasm-eval`, `data`, `blob`, `self`), `page` (document URL PATH only — no query, no fragment: join links carry bearer tokens in `?t=`), `source` (source file reduced to origin+path, no query), `line`/`column` (numbers), `disposition` (`report`/`enforce`), `sample` (first 40 chars of `script-sample`/`sample`, only when it is not a URL). Anything malformed → skipped, never thrown. At most 20 violations per request.
   - Unit tests: both formats; query/fragment/token stripped from page and source; blocked URL reduced to origin; keywords kept; malformed JSON → []; non-csp `type` ignored; cap at 20.
2. **Routes** — ERP `apps/erp/src/app/api/csp-report/route.ts` and customer `apps/customer/src/app/api/diner/csp-report/route.ts` (a thin delegate to `apps/customer/src/server/csp/report.ts`; the app's route rules allow handlers only under `app/api/lobby|diner` and `@shareat/domain` only in server-zone code) (thin; same shape as other thin routes):
   - `POST` only, `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`. No session, no auth (browsers send reports without credentials) and no DB writes.
   - Refuse content types other than the two above → 415. Body capped at 16 KB (read capped, as `readCappedText` / the upload route do) → 413.
   - Throttle per process with the existing `createRateLimiter` (`@shareat/domain`) on `globalThis`, like `apps/erp/src/lib/clock-token-limit.ts`: at most 120 logged violations per minute across all callers (key `'all'`); beyond that, count and drop silently.
   - Log each violation with the shared logger (`@shareat/core/logger`) at `warn`, event `csp.violation`, fields from the sanitiser plus `surface: 'erp' | 'customer'`. Never log the raw body, IP, cookies or user agent beyond a coarse `ua` family (optional: omit entirely).
   - Always answer `204` (also on throttle). 415/413 for wrong type/size.
   - Route tests: 204 + one log line per violation (spy the logger); 415; 413; throttle stops logging after 120 in a window; a join URL `?t=abc` never appears in any log field.
3. **Headers** — in `apps/erp/next.config.js` and `apps/customer/next.config.mjs` (server build only for customer):
   - append `report-uri /api/csp-report` (customer: `/api/diner/csp-report`) and `report-to csp` to the Report-Only policy string;
   - add header `Reporting-Endpoints: csp="/api/csp-report"` (customer: `/api/diner/csp-report`).
   - Update the header tests (`apps/customer/src/lib/__tests__/next-config-headers.test.ts`, the ERP security-header test that pins the list — grep `Content-Security-Policy-Report-Only` in apps/erp/tests).
   - The ERP proxy (`apps/erp/src/proxy.ts`) only matches `/clock` and `/pos`, so `/api/csp-report` is reachable unauthenticated; assert that in a test (the matcher does not cover it).
4. **Ops note** — `docs/ops/README.md`: one short section "CSP reports": where they go (the app log, event `csp.violation`), the read command shape (`journalctl -u shareat-erp | grep csp.violation`, and the customer service's name if it has one — check the doc), and that enforcing the policy is a later decision for BOSS + Ian once a few days of real tablet/phone traffic show no unexpected violations.

## Not in scope
Storing reports in the DB; a screen to browse them; enforcing the CSP; changing any directive.

## Gates
`tsc -p apps/erp`, `tsc -p apps/customer`; the new unit + route tests; the header tests; t598 security headers; `domain-actions-have-callers` / production-caller ratchet / any route census that counts `app/api` routes (grep apps/erp/tests for `api/` census and update pins with their script). Mutants: drop the query-strip → a test goes red; drop the cap → red; drop the throttle → red.

## As built
- `packages/core/src/csp-report.ts` holds `parseCspReports` AND `handleCspReport` (415/413/throttle/log/204 in one place, so the two routes are 3-line wrappers). Core cannot import `@shareat/domain`, so each route builds its own `createRateLimiter` (120/min, key `'all'`) on `globalThis` (`__shareat_csp_report_limiter__`) and hands `allow` in; the throttle counts per violation.
- Alias added to the root `vitest.config.mts` as well as the customer config. `tests/unit/app-workspaces.test.ts` allow-list gained `csp-report` (under `diner`) (the customer's "no API routes" rule; it is vacuous on Windows, real on Linux CI).
- The log field is `surface` (`erp`/`customer`), not `app`, so pino's base `app: 'shareat-system'` tag stays intact.
- Tests: core 8, ERP route 6 (incl. proxy matcher does not cover `/api/csp-report`), customer route 5; header tests updated (customer + t598). Mutants (query-strip, 20-cap, throttle) each red.
