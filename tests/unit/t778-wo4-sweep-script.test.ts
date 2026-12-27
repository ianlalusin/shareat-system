/** T-778 WO-4 - the five-minute script runs the count sweep, the unpaid-order expiry and (WO-33) the contact clearing; one failing does not stop the others. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ counts: vi.fn(), orders: vi.fn(), contacts: vi.fn(), close: vi.fn() }));

vi.mock('dotenv', () => ({ config: vi.fn() }));
vi.mock('@shareat/db', () => ({ closeDb: mocks.close }));
vi.mock('@shareat/domain', () => ({
  runCountExpirySweepJob: mocks.counts,
  runSiteOrderExpiryJob: mocks.orders,
  runSiteOrderContactClearJob: mocks.contacts,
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
  mocks.contacts.mockReset().mockResolvedValue(ok);
  mocks.close.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('count-expiry-sweep script', () => {
  it('runs all three and exits 0', async () => {
    expect(await runScript()).toBe(0);
    expect(mocks.counts).toHaveBeenCalledTimes(1);
    expect(mocks.orders).toHaveBeenCalledTimes(1);
    expect(mocks.contacts).toHaveBeenCalledTimes(1);
  });

  it('prints only the count of blanked orders', async () => {
    mocks.contacts.mockResolvedValue({ outcomes: [{ orgId: 'o', ok: true, cleared: 2 }], hadFailures: false });
    await runScript();
    expect(vi.mocked(console.log).mock.calls).toContainEqual(['  org o: blanked contact details on 2 old online order(s)']);
  });

  it('exits 1 without printing the error when closing the database fails', async () => {
    mocks.close.mockRejectedValue(new Error('row value'));
    expect(await runScript()).toBe(1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('row value');
  });

  it.each(['counts', 'orders', 'contacts'] as const)('still runs the others when %s throws, and exits 1', async (broken) => {
    mocks[broken].mockRejectedValue(new Error('boom'));
    expect(await runScript()).toBe(1);
    expect(mocks.counts).toHaveBeenCalledTimes(1);
    expect(mocks.orders).toHaveBeenCalledTimes(1);
    expect(mocks.contacts).toHaveBeenCalledTimes(1);
  });

  it.each(['counts', 'orders', 'contacts'] as const)('exits 1 when an org fails in %s', async (broken) => {
    mocks[broken].mockResolvedValue({ outcomes: [{ orgId: 'o', ok: false, error: 'Error' }], hadFailures: true });
    expect(await runScript()).toBe(1);
  });
});
