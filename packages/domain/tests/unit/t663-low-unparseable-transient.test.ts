import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ upserts: [] as unknown[] }));
vi.mock('@shareat/db', async (orig) => {
  const real = await orig<typeof import('@shareat/db')>();
  return { ...real, inboxQuarantineRepo: { ...real.inboxQuarantineRepo, upsertQuarantine: async (_tx: unknown, row: unknown) => void h.upserts.push(row) } };
});
import { ingestEvents } from '../../src/sync/ingestor';

const transientError = () => Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('terminating connection'), { code: '08006' }) });
const tx = {
  transaction: async () => {
    throw transientError();
  },
  execute: async () => [{ org: '00000000-0000-0000-0000-000000000001' }],
} as never;

/** T-663 LOW - a transient fault on an event with NO readable clientPunchId cannot be matched back to its document, so it is quarantined (not left, not stamped with no trace). MUTANT: the old unconditional transient branch. */
describe('ingestEvents: transient fault on an unreadable id', () => {
  it('unreadable id -> quarantined, not transient', async () => {
    h.upserts.length = 0;
    const report = await ingestEvents(tx, [{ no: 'id' }]);
    expect(report.quarantined).toBe(1);
    expect(Object.keys(report.transient)).toHaveLength(0);
    expect(h.upserts).toHaveLength(1);
  });
  it('readable id -> transient, nothing quarantined', async () => {
    h.upserts.length = 0;
    const report = await ingestEvents(tx, [{ clientPunchId: 'c-1' }]);
    expect(report.transient['c-1']).toMatch(/08006/);
    expect(report.quarantined).toBe(0);
    expect(h.upserts).toHaveLength(0);
  });
});
