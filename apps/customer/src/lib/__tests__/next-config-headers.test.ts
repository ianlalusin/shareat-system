import { afterEach, describe, expect, it, vi } from 'vitest';

/** T-756 (audit S-10, DEF-1048): the customer server build sends the same four browser-safety headers as the ERP (DEF-845); the static
 *  Capacitor export cannot serve headers, so it must not declare any. */
async function loadConfig(target?: string) {
  vi.resetModules();
  if (target === undefined) delete process.env.BUILD_TARGET;
  else process.env.BUILD_TARGET = target;
  // @ts-expect-error — plain .mjs config, no type declarations
  return (await import('../../../next.config.mjs')).default as {
    poweredByHeader?: boolean;
    output?: string;
    headers?: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>;
  };
}

describe('apps/customer next.config.mjs', () => {
  const saved = process.env.BUILD_TARGET;
  afterEach(() => {
    if (saved === undefined) delete process.env.BUILD_TARGET;
    else process.env.BUILD_TARGET = saved;
  });

  it('server build: browser-safety headers (plus Report-Only CSP) on every path, no X-Powered-By', async () => {
    const cfg = await loadConfig();
    expect(cfg.poweredByHeader).toBe(false);
    expect(cfg.output).toBeUndefined();
    const rules = await cfg.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.source).toBe('/(.*)');
    expect(rules[0]!.headers).toEqual([
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
      {
        key: 'Content-Security-Policy-Report-Only',
        value:
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https:; worker-src 'self' blob:; media-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; report-uri /api/diner/csp-report; report-to csp",
      },
      { key: 'Reporting-Endpoints', value: 'csp="/api/diner/csp-report"' },
    ]);
  });

  it('BUILD_TARGET=capacitor: static export, no headers key', async () => {
    const cfg = await loadConfig('capacitor');
    expect(cfg.output).toBe('export');
    expect('headers' in cfg).toBe(false);
  });
});
