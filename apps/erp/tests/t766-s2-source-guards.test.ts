/**
 * T-766 S2 - source guards. A rule nothing enforces is a comment, so each of these reads the code that carries the rule:
 *   - no clock token ever reaches an action result, a flash, a page or the settings screens;
 *   - the exchange route: POST only, Origin before the cookie, the body never read, no-store, the three limits;
 *   - every other S2 rule that lives in one line: Remove passes the Firebase driver, the sign-in page's two cross rules, the clock page's one call;
 *   - the daily job runs its delete under the system transaction and the app role was NOT given a DELETE grant.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
/** Comments describe the rule; only code commits it. */
const codeOnly = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const fn = (src: string, name: string): string => {
  const start = src.indexOf(`export async function ${name}(`);
  expect(start, `${name} exists`).toBeGreaterThan(-1);
  const next = src.indexOf('\nexport ', start + 10);
  return src.slice(start, next === -1 ? undefined : next);
};

describe('no clock token reaches a person', () => {
  it('switchClockOn drops the token: its body never mentions customToken and returns only the id and whether it changed [kills: the dropped token returned]', () => {
    const body = codeOnly(fn(read('packages/domain/src/attendance/tablet-clock.ts'), 'switchClockOn'));
    expect(body).not.toMatch(/customToken/);
    expect(body).toMatch(/const \{ terminal \} = await provisionTerminal\(/);
    expect(body).toMatch(/return \{ terminalId: terminal\.id, changed: true \}/);
  });

  it('the Tablets page actions, the approve action and the page files never name a custom token', () => {
    for (const f of [
      'apps/erp/src/app/settings/tablets/actions.ts',
      'apps/erp/src/app/settings/tablets/link-actions.ts',
      'apps/erp/src/app/settings/tablets/StoreCard.tsx',
      'apps/erp/src/app/settings/tablets/AddTablet.tsx',
      'apps/erp/src/app/settings/tablets/lib.ts',
      'apps/erp/src/app/settings/tablets/page.tsx',
    ]) {
      expect(codeOnly(read(f)), f).not.toMatch(/customToken|mintCustomToken|mintTerminalToken/);
    }
  });

  it('the clock page keeps the token in a local only: it is passed to signInWithCustomToken and never put in state or markup', () => {
    const page = codeOnly(read('apps/erp/src/app/clock/page.tsx'));
    expect(page.match(/customToken/g) ?? []).toHaveLength(1);
    expect(page).toMatch(/signInWithCustomToken\(auth, out\.customToken\)/);
    expect(page).not.toMatch(/set\w+\(out\.customToken/);
  });
});

describe('the exchange route', () => {
  const route = () => codeOnly(read('apps/erp/src/app/api/clock/device-token/route.ts'));

  it('exports POST and nothing else; never reads the request body; every answer goes through one no-store reply', () => {
    const src = route();
    expect(src.match(/export (async )?(function|const) (\w+)/g)).toEqual(['export async function POST']);
    expect(src).not.toMatch(/request\.(json|text|formData|arrayBuffer|blob|body)\b/);
    expect(src.match(/new Response\(/g)).toHaveLength(1);
    expect(src).toMatch(/'cache-control': 'no-store'/);
  });

  it('the Origin check comes before the cookie is looked at, which comes before the limiter and the exchange [kills: the Origin check removed or moved]', () => {
    const src = route();
    const order = ['sameOrigin(request.headers)', 'resolvePosTablet(null', 'clockTokenAllowed(', 'exchangeClockToken('].map((s) => src.indexOf(s));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the terminal comes from the pairing the cookie names, and the route never logs the token', () => {
    const src = route();
    expect(src).toMatch(/exchangeClockToken\(tx, driver, pairing\)/);
    expect(src).not.toMatch(/logger\.\w+\([^)]*customToken/);
  });

  it('the limit is 10 an hour per pairing and keyed by the pairing id', () => {
    const lim = codeOnly(read('apps/erp/src/lib/clock-token-limit.ts'));
    expect(lim).toMatch(/CLOCK_TOKENS_PER_HOUR = 10/);
    expect(lim).toMatch(/windowMs: 3_600_000/);
    expect(codeOnly(read('apps/erp/src/app/api/clock/device-token/route.ts'))).toMatch(/clockTokenAllowed\(pairing\.pairingId\)/);
  });

  it('the token\'s uid and claims come from ONE function that provisioning, re-pairing and the exchange all use', () => {
    const t = codeOnly(read('packages/domain/src/attendance/terminals.ts'));
    expect(t.match(/terminalTokenInput\(terminal\)/g)).toHaveLength(2);
    expect(codeOnly(read('packages/domain/src/attendance/tablet-clock.ts'))).toMatch(/mintCustomToken\(terminalTokenInput\(terminal\)\)/);
  });
});

describe('the other S2 rules that live in one line', () => {
  it('Remove passes the real Firebase driver, so the terminal\'s Firebase user is disabled [kills: remove no longer disables]', () => {
    expect(codeOnly(read('apps/erp/src/app/settings/pos-tablet/actions.ts'))).toMatch(/terminalDriver: createFirestoreTerminalDriver\(\)/);
    expect(codeOnly(read('packages/auth/src/pos-tablet.ts'))).toMatch(/markRevoked\(tx, \{ id: clock\.id[^}]*reason: 'Tablet removed'/);
  });

  it('the sign-in page sends a clock-only tablet to /clock and shows Clock in only when both jobs are on', () => {
    const page = codeOnly(read('apps/erp/src/app/sign-in/page.tsx'));
    expect(page).toMatch(/if \(jobs === 'clock'\) redirect\('\/clock'\)/);
    expect(page).toMatch(/jobs === 'both' \? <ClockInButton \/> : null/);
    expect(page).toMatch(/if \(jobs === 'none'\)/);
  });

  it('the clock page makes its ONE exchange only when there is no device user, and never calls a Server Action', () => {
    const page = codeOnly(read('apps/erp/src/app/clock/page.tsx'));
    expect(page.match(/requestDeviceToken\(/g)).toHaveLength(1);
    expect(page).toMatch(/if \(!exchangeStarted\.current\)/);
    expect(codeOnly(read('apps/erp/src/app/clock/clock-exchange.ts'))).not.toMatch(/next\/headers|use server/);
  });

  it('a clock terminal\'s last_seen also stamps its tablet in the same function [kills: the pairing stamp removed]', () => {
    const repo = codeOnly(read('packages/db/src/repo/clock-terminals.ts'));
    const body = repo.slice(repo.indexOf('export async function touchLastSeen'), repo.indexOf('export async function getLiveByPairing'));
    expect(body).toMatch(/update\(clockTerminals\)\.set\(\{ lastSeenAt: at \}\)/);
    expect(body).toMatch(/update\(posTabletPairings\)/);
    expect(body).toMatch(/lastUsedAt/);
  });
});

describe('the daily job', () => {
  it('deletes old link requests only inside systemTransaction (the scheduler\'s one call site), and the app role got no DELETE grant on that table', () => {
    const job = codeOnly(read('packages/domain/src/scheduler/tablet-nightly.ts'));
    expect(job).toMatch(/deleteOldTabletLinkRequests\(TABLET_LINK_REQUEST_KEEP_DAYS\)/);
    expect(job).not.toMatch(/systemTransaction|deleteOlderThan/);
    expect(codeOnly(read('packages/domain/src/scheduler/index.ts'))).toMatch(/return systemTransaction\(\(tx\) => tabletLinkRequestsRepo\.deleteOlderThan\(tx, days\)\)/);
    expect(read('packages/db/migrations/0354_t766_s1_tablet_link.sql')).toMatch(/shareat_app SELECT, INSERT, and UPDATE on wrong_codes[^\n]*No DELETE/);
    const all = execFileSync('git', ['ls-files', 'packages/db/migrations'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.sql'));
    const grantsDelete = all.filter((f) => /GRANT[^;]*DELETE[^;]*ON\s+"?tablet_link_requests"?[^;]*shareat_app/i.test(read(f)));
    expect(grantsDelete).toEqual([]);
  });

  it('the script, the unit pair and the npm script exist', () => {
    expect(read('package.json')).toMatch(/"tablet-nightly": "tsx scripts\/tablet-nightly\.ts"/);
    expect(read('docs/ops/shareat-tablet-nightly.service')).toMatch(/ExecStart=\/usr\/bin\/npm run tablet-nightly/);
    expect(read('docs/ops/shareat-tablet-nightly.timer')).toMatch(/OnCalendar=\*-\*-\* 05:45:00 Asia\/Manila/);
  });
});
