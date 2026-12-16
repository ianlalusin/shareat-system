import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ report: null as unknown, quarantined: [] as unknown[] }));
vi.mock('@shareat/db', async (orig) => ({
  ...(await orig<typeof import('@shareat/db')>()),
  withOrgPrincipal: async (_org: string, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));
vi.mock('../../src/sync', async (orig) => ({
  ...(await orig<typeof import('../../src/sync')>()),
  ingestEvents: async () => h.report,
  quarantineTransientExhausted: async (...a: unknown[]) => {
    h.quarantined.push(a);
  },
}));
vi.mock('../../src/attendance/face-clock', async (orig) => ({
  ...(await orig<typeof import('../../src/attendance/face-clock')>()),
  createPhotoLedger: () => ({ abandon: async () => undefined, commit: async () => undefined }),
}));
import { relayPass, transientPassesOf, transientRunFailures } from '../../src/scheduler';
import { TRANSIENT_PASS_LIMIT } from '../../src/sync';

const emptyReport = (transient: Record<string, string>) => ({
  ingested: 0, alreadyProcessed: 0, refusedDiscarded: 0, quarantined: 0, byReason: {}, processed: {}, deferred: {}, refused: {}, transient, adjudicated: 0, adjudicationFailed: 0, adjudicationFailures: [],
});
const doc = (relayTransientAttempts?: number) => ({ docId: 'd1', data: { clientPunchId: 'c1', storeId: 's', ...(relayTransientAttempts ? { relayTransientAttempts } : {}) } });
const driver = () => ({ readUnprocessed: vi.fn(), markProcessed: vi.fn(async () => undefined), noteTransient: vi.fn(async () => undefined) });

/** T-663 C2 - a transient event is retried TRANSIENT_PASS_LIMIT times, counted on the inbox document, shown as run failures (amber), then quarantined with 'transient_exhausted'. MUTANT: the old unconditional `continue`. */
describe('relayPass transient cap', () => {
  beforeEach(() => {
    h.quarantined.length = 0;
  });
  it('first pass: left unprocessed, count written back, one run failure', async () => {
    h.report = emptyReport({ c1: '[08006] connection failure' });
    const d = driver();
    const r = await relayPass({ id: 'o1' }, d as never, [doc()]);
    expect(d.markProcessed).not.toHaveBeenCalled();
    expect(d.noteTransient).toHaveBeenCalledWith({ docId: 'd1', attempts: 1 });
    expect(r.stamped).toBe(0);
    expect(r.exhausted).toBe(0);
    const failures = transientRunFailures({ id: 'o1', name: 'Org' }, r.transientLeft, r.exhausted);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.reason).toMatch(/^transient: /);
  });
  it('the last allowed pass: quarantined, stamped, and a transient_exhausted failure line', async () => {
    h.report = emptyReport({ c1: '[08006] connection failure' });
    const d = driver();
    const r = await relayPass({ id: 'o1' }, d as never, [doc(TRANSIENT_PASS_LIMIT - 1)]);
    expect(h.quarantined).toHaveLength(1);
    expect(d.markProcessed).toHaveBeenCalledTimes(1);
    expect(r.exhausted).toBe(1);
    expect(transientRunFailures({ id: 'o1', name: 'Org' }, r.transientLeft, r.exhausted)[0]!.reason).toBe('quarantined: transient_exhausted');
  });
  it('C2: a noteTransient that throws (a scrubbed document) does not abort the pass: the event is still left, and counted', async () => {
    h.report = emptyReport({ c1: '[08006] connection failure' });
    const d = driver();
    d.noteTransient.mockRejectedValueOnce(Object.assign(new Error('5 NOT_FOUND: no document to update'), { code: 5 }));
    const r = await relayPass({ id: 'o1' }, d as never, [doc()]);
    expect(r.stamped).toBe(0);
    expect(r.transientLeft).toHaveLength(1);
  });
  it('C2: the same document read again in a later round of ONE run is counted once, with one failure line', async () => {
    h.report = emptyReport({ c1: '[08006] connection failure' });
    const d = driver();
    const seen = new Set<string>();
    const first = await relayPass({ id: 'o1' }, d as never, [doc()], seen);
    const second = await relayPass({ id: 'o1' }, d as never, [doc(1)], seen);
    expect(d.noteTransient).toHaveBeenCalledTimes(1);
    expect(first.transientLeft).toHaveLength(1);
    expect(second.transientLeft).toHaveLength(0);
    expect(second.exhausted).toBe(0);
    expect(h.quarantined).toHaveLength(0);
  });
  it('transientPassesOf reads only a positive integer', () => {
    expect(transientPassesOf({ data: { relayTransientAttempts: 3 } })).toBe(3);
    expect(transientPassesOf({ data: { relayTransientAttempts: 'x' } })).toBe(0);
    expect(transientPassesOf({ data: null })).toBe(0);
  });
});
