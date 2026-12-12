import { afterEach, describe, expect, it, vi } from 'vitest';

/** T-703 audit 5 - SPEED_LOG=0 registers no counting hook at all. (No database is opened: the option builder is pure.) */
describe('T-703 SPEED_LOG=0', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('on by default: a drizzle logger is registered', async () => {
    const { speedLoggerOption } = await import('../src/client');
    expect(speedLoggerOption().logger).toBeDefined();
  });

  it('SPEED_LOG=0: no logger option at all', async () => {
    vi.stubEnv('SPEED_LOG', '0');
    const { speedLoggerOption } = await import('../src/client');
    expect(speedLoggerOption()).toEqual({});
  });
});
