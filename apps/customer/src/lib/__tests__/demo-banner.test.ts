import { afterEach, describe, expect, it, vi } from 'vitest';
import { showDemoBanner } from '@/lib/demo-banner';

const PAGES = ['/', '/menu', '/cart', '/orders', '/bill', '/join', '/account', '/lobby', '/lobby/check-in', null];

/** T-581 R3 / T-789: the "Demo - sample data" banner shows only where the screens really use the sample data. */
describe('showDemoBanner', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('shows on the fixture pages', () => {
    for (const p of ['/menu', '/cart', '/orders', '/bill', '/join', '/account', '/']) expect(showDemoBanner(p, 'fixture'), p).toBe(true);
  });
  it('hidden on /lobby and everything under it', () => {
    for (const p of ['/lobby', '/lobby/check-in', '/lobby/birthday']) expect(showDemoBanner(p, 'fixture'), p).toBe(false);
  });
  it('shows when the path is unknown (null)', () => {
    expect(showDemoBanner(null, 'fixture')).toBe(true);
  });
  it('never on the real server, on any path (DEF-1092)', () => {
    for (const p of PAGES) expect(showDemoBanner(p, 'http'), String(p)).toBe(false);
  });
  it('never on a production build, on any path, whatever NEXT_PUBLIC_DINER_LIVE says (DEF-1092)', () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const live of ['', '0', '1']) {
      vi.stubEnv('NEXT_PUBLIC_DINER_LIVE', live);
      for (const p of PAGES) expect(showDemoBanner(p), String(p)).toBe(false);
    }
  });
});
