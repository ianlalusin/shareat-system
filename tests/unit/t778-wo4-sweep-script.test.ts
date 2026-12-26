/** T-778 WO-4 - the five-minute script runs the count sweep and the unpaid-order expiry; one failing does not stop the other. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ counts: vi.fn(), orders: vi.fn() }));

vi.mock('dotenv', () => ({ config: vi.fn() }));
vi.mock('@shareat/db', () => ({ closeDb: vi.fn(async () => undefined) }));
vi.mock('@shareat/domain', () => ({
  runCountExpirySweepJob: mocks.counts,
  runSiteOrderExpiryJob: mocks.orders,
  storageFaultReason: () => 'none',
}));

const ok = { outcomes: [], hadFailures: false };

async function runScript(): Promise<number> {
  vi.resetModules();
  let done!: (code: number) => void;
  const exit = new Promise<number>((resolve) => (done = resolve));
  const spy = vi.spyOn(process, 'exit').mockImplementation(((code: number) => done(code)) as never);
  await import('../../scripts/count-expiry-sweep');
  const code = await exit;
  spy.mockRestore();
  return code;
}

beforeEach(() => {
  mocks.counts.mockReset().mockResolvedValue(ok);
  mocks.orders.mockReset().mockResolvedValue(ok);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('count-expiry-sweep script', () => {
  it('runs both and exits 0', async () => {
    expect(await runScript()).toBe(0);
    expect(mocks.counts).toHaveBeenCalledTimes(1);
    expect(mocks.orders).toHaveBeenCalledTimes(1);
  });

  it.each(['counts', 'orders'] as const)('still runs the other when %s throws, and exits 1', async (broken) => {
    mocks[broken].mockRejectedValue(new Error('boom'));
    expect(await runScript()).toBe(1);
    expect(mocks.counts).toHaveBeenCalledTimes(1);
    expect(mocks.orders).toHaveBeenCalledTimes(1);
  });

  it.each(['counts', 'orders'] as const)('exits 1 when an org fails in %s', async (broken) => {
    mocks[broken].mockResolvedValue({ outcomes: [{ orgId: 'o', ok: false, error: 'Error' }], hadFailures: true });
    expect(await runScript()).toBe(1);
  });
});
