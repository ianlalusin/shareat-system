import { beforeEach, describe, expect, it, vi } from 'vitest';

/** T-703 R2/R6 - the app hook: page vs action, the name carries no query value, `after()` emits exactly once. */
const state = vi.hoisted(() => ({ hdr: {} as Record<string, string>, afters: [] as Array<() => void> }));
vi.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => state.hdr[k] ?? null }) }));
vi.mock('next/server', () => ({ after: (fn: () => void) => { state.afters.push(fn); } }));
vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), cache: (fn: (...a: never[]) => unknown) => { let has = false; let v: unknown; return () => { if (!has) { v = fn(); has = true; } return v; }; } }));

async function load() {
  const { logger } = await import('@shareat/core/logger');
  const { currentProbe } = await import('@shareat/core/speed');
  const mod = await import('../src/lib/speed');
  return { logger, currentProbe, ...mod };
}

describe('T-703 beginSpeed', () => {
  beforeEach(() => {
    state.hdr = {};
    state.afters = [];
    vi.resetModules();
  });

  it('a page request: kind page, name = the route given, one line when after() runs', async () => {
    const { logger, currentProbe, beginSpeed, speedWho } = await load();
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const p = await beginSpeed('/expenses/3f2b8c1e-1111-4222-8333-444455556666');
    expect(p).not.toBeNull();
    speedWho(p, { storeId: 's1', cred: 'pin' });
    expect(currentProbe()).toBe(p);
    expect(state.afters).toHaveLength(1);
    state.afters[0]!();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toMatchObject({ kind: 'page', name: '/expenses/[id]', store: 's1', cred: 'pin' });
    info.mockRestore();
  });

  it('an action request (next-action header): kind action, name = referer path + action id, never the query or the form', async () => {
    state.hdr = { 'next-action': 'a1b2c3d4e5f60718293a', referer: 'https://erp2.shareat.net/admin/stores?name=Juan%20dela%20Cruz' };
    const { logger, currentProbe, beginSpeed } = await load();
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    await beginSpeed();
    state.afters[0]!();
    const line = info.mock.calls[0]![0] as Record<string, unknown>;
    expect(line).toMatchObject({ kind: 'action', name: '/admin/stores#a1b2c3d4e5f6' });
    expect(JSON.stringify(line)).not.toMatch(/Juan/);
    info.mockRestore();
  });

  it('is idempotent inside one request: a second call neither restarts the clock nor schedules a second line', async () => {
    const { beginSpeed } = await import('../src/lib/speed');
    const a = await beginSpeed('/x');
    const b = await beginSpeed('/y');
    expect(b).toBe(a);
    expect(state.afters).toHaveLength(1);
  });

  it('SPEED_LOG=0 switches it off', async () => {
    vi.stubEnv('SPEED_LOG', '0');
    const { beginSpeed } = await import('../src/lib/speed');
    expect(await beginSpeed('/x')).toBeNull();
    expect(state.afters).toHaveLength(0);
    vi.unstubAllEnvs();
  });
});
