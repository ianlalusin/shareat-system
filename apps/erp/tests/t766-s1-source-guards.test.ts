import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-766 S1 - source guards: what a running test cannot show.
 *   - the QR secret, the tablet's cookie secret and the match code never reach a URL, a log line, browser storage, the history, the clipboard or an audit payload;
 *   - EVERY POS caller of `resolvePosTablet` reads `posEnabled` (C1): a new caller that forgets it fails here;
 *   - the claim and the poll are the only no-session lookups the link adds, and they live in the one file the auth door allows.
 */
const root = path.resolve(__dirname, '..', '..', '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => (l.includes('//') && !/['"`][^'"`]*\/\/[^'"`]*['"`]/.test(l) ? l.slice(0, l.indexOf('//')) : l))
    .join('\n');
const tracked = (): string[] =>
  execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);

const LINK_FILES = [
  'apps/erp/src/app/sign-in/tablet-link-actions.ts',
  'apps/erp/src/app/sign-in/TabletLinkPanel.tsx',
  'apps/erp/src/app/sign-in/CodeScanner.tsx',
  'apps/erp/src/app/settings/tablets/link-actions.ts',
  'apps/erp/src/app/settings/tablets/AddTablet.tsx',
  'apps/erp/src/app/settings/tablets/TabletQr.tsx',
  'apps/erp/src/lib/tablet-link-limit.ts',
  'packages/domain/src/pos/tablet-link.ts',
  'packages/auth/src/tablet-link.ts',
  'packages/db/src/repo/tablet-link-requests.ts',
];

describe('no secret reaches a URL, a log, storage, the history or the clipboard', () => {
  it.each(LINK_FILES)('%s', (file) => {
    const code = codeOnly(read(file));
    for (const [what, re] of [
      ['console', /\bconsole\s*\./],
      ['the logger', /\blogger\s*\./],
      ['local/session storage', /\b(localStorage|sessionStorage)\b/],
      ['the history', /\bhistory\.(pushState|replaceState)|router\.(push|replace)\s*\(/],
      ['the clipboard', /\bclipboard\b/],
      ['document.cookie', /document\.cookie/],
      ['a redirect or address built from a value', /redirect\s*\(\s*`|href=\{`|location\.(href|search|hash)\s*=/],
      ['the query string', /searchParams|URLSearchParams|useSearchParams/],
    ] as const) {
      expect(code, `${file} touches ${what}`).not.toMatch(re);
    }
  });

  it('no audit payload of the flow names a secret, a digest, the QR string or the match code', () => {
    const code = codeOnly(read('packages/domain/src/pos/tablet-link.ts')) + codeOnly(read('packages/auth/src/sessions.ts').slice(read('packages/auth/src/sessions.ts').indexOf('T-766 S1 - linking a tablet by QR')));
    const blocks = [...code.matchAll(/auditLogRepo\.append(?:System)?\s*\(([\s\S]*?)\n\s{2,8}\}\);/g)].map((m) => m[1]!);
    expect(blocks.length, 'the audit calls were found').toBeGreaterThanOrEqual(5);
    // `via: 'qr'` (HOW the tablet was linked) is the one allowed use of the word; the QR STRING, a secret, a digest, a cookie value or the match code are not.
    for (const b of blocks) expect(b).not.toMatch(/\b(qr(?!')|secret|digest|deviceToken|matchCode|typedCode|token)\b/i);
    // The helper that wraps the decline row takes only words: its calls pass ids and a reason sentence.
    for (const m of code.matchAll(/auditDeclined\(([^\n]*)\)/g)) expect(m[1]).not.toMatch(/\b(qr|secret|digest|deviceToken|matchCode|typedCode|token)\b/i);
  });

  it('the QR string appears in exactly one return value (the manager action) and is never stored by the repo', () => {
    const repo = codeOnly(read('packages/db/src/repo/tablet-link-requests.ts'));
    expect(repo).not.toMatch(/qr|secret/i);
    const domain = codeOnly(read('packages/domain/src/pos/tablet-link.ts'));
    expect((domain.match(/tabletLinkQrString\(/g) ?? []).length).toBe(1);
  });

  it('the page never renders the match code: the manager view type has no field for it', () => {
    const domain = codeOnly(read('packages/domain/src/pos/tablet-link.ts'));
    const view = /export type TabletLinkView =[\s\S]*?;\n/.exec(domain)?.[0] ?? '';
    expect(view.length).toBeGreaterThan(50);
    expect(view).not.toMatch(/matchCode|match_code|digits|code:/i);
  });
});

describe('C1 - every caller of resolvePosTablet refuses a switched-off tablet', () => {
  it('each file under apps/erp/src that calls resolvePosTablet( also reads posEnabled', () => {
    const callers = tracked().filter((f) => /^apps\/erp\/src\/.*\.(ts|tsx)$/.test(f) && /\bresolvePosTablet\s*\(/.test(codeOnly(read(f))));
    expect(callers.sort(), 'the closed list of POS callers (add a new one here ON PURPOSE, with its posEnabled refusal)').toEqual([
      'apps/erp/src/app/api/clock/device-token/route.ts', // T-766 S2: mints the clock token for a tablet whatever its POS switch says; it reports posEnabled and does not refuse on it
      'apps/erp/src/app/clock/layout.tsx', // T-766 S2: reads posEnabled to offer Cashier sign-in
      'apps/erp/src/app/pos/layout.tsx',
      'apps/erp/src/app/pos/lib.ts',
      'apps/erp/src/lib/back-to-pos-server.ts',
      'apps/erp/src/lib/pos-api.ts',
    ]);
    for (const f of callers) expect(codeOnly(read(f)), `${f} resolves a tablet but never reads posEnabled`).toMatch(/posEnabled/);
  });

  it('the sign-in page and the cashier sign-in read it too', () => {
    expect(codeOnly(read('apps/erp/src/app/sign-in/page.tsx'))).toMatch(/posEnabled/);
    expect(codeOnly(read('packages/auth/src/sessions.ts'))).toMatch(/!pairing\.posEnabled\) throw new AuthenticationError\(TABLET_POS_OFF\)/);
  });
});

describe('the auth door', () => {
  it('the claim and the poll are in sessions.ts, the one file that may call authTransaction, and nowhere else', () => {
    const sessions = codeOnly(read('packages/auth/src/sessions.ts'));
    expect(sessions).toMatch(/export async function claimTabletLink\(/);
    expect(sessions).toMatch(/export async function resolveTabletLinkStatus\(/);
    const others = tracked().filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes('/tests/') && !/^tests\//.test(f) && f !== 'packages/auth/src/sessions.ts' && f !== 'packages/db/src/client.ts' && f !== 'packages/db/src/index.ts');
    for (const f of others) expect(codeOnly(read(f)), `${f} calls authTransaction`).not.toMatch(/(^|[^A-Za-z0-9_.'"`])authTransaction\s*\(/);
  });

  it('the claim checks the SHAPE before opening any transaction', () => {
    const body = codeOnly(read('packages/auth/src/sessions.ts'));
    const start = body.indexOf('export async function claimTabletLink(');
    const claim = body.slice(start, body.indexOf('export type TabletLinkStatus'));
    expect(claim.indexOf('parseTabletLinkCode(')).toBeGreaterThan(-1);
    expect(claim.indexOf('parseTabletLinkCode(')).toBeLessThan(claim.indexOf('authTransaction('));
    expect(claim.indexOf('parseTabletLinkCode(')).toBeLessThan(claim.indexOf('tabletLinkRequestsRepo.'));
  });
});

describe('the claim action', () => {
  it('shape first, then the limiter, then any read', () => {
    const src = codeOnly(read('apps/erp/src/app/sign-in/tablet-link-actions.ts'));
    const claim = src.slice(src.indexOf('export async function claimTabletLinkAction'), src.indexOf('export async function pollTabletLinkAction'));
    const order = ['parseTabletLinkCode(', 'tabletLinkClaimAllowed(', 'resolvePosTabletState(', 'claimTabletLink('].map((s) => claim.indexOf(s));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const poll = src.slice(src.indexOf('export async function pollTabletLinkAction'));
    expect(poll, 'the poll is not counted against the claim limit').not.toMatch(/tabletLinkClaimAllowed/);
  });
});
