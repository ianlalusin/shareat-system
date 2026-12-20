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

  it('server build: four browser-safety headers on every path, no X-Powered-By', async () => {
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
    ]);
  });

  it('BUILD_TARGET=capacitor: static export, no headers key', async () => {
    const cfg = await loadConfig('capacitor');
    expect(cfg.output).toBe('export');
    expect('headers' in cfg).toBe(false);
  });
});
