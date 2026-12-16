/**
 * T-734/T-735 - the live v1 loyalty reader, over a FAKE Firestore. No test here touches the real one.
 * Proves: key var unset / file missing = no reader (the loyalty kinds then refuse, naming the variable); documents map to the S5 shapes; big collections are paged; reads are counted.
 */
import { describe, expect, it } from 'vitest';
import { RefusalError } from '../src/shared/refusal';
import { liveLoyaltyReader, readerOver, type LoyaltyFirestoreLike } from '../src/replay/loyalty-live';
import { loyaltyMemberKind } from '../src/replay/loyalty';

type Row = { id: string; data: Record<string, unknown> };
/** A fake Firestore: collections of {id,data}; supports orderBy('__name__') + limit + startAfter(id) + get, doc().get and listCollections. */
function fakeDb(cols: Record<string, Row[]>, log: string[] = []): LoyaltyFirestoreLike {
  const collection = (path: string) => {
    let lim = Infinity;
    let after: string | undefined;
    const q = {
      orderBy: () => q,
      limit: (n: number) => ((lim = n), q),
      startAfter: (id: unknown) => ((after = String(id)), q),
      get: async () => {
        log.push(`get ${path}`);
        const rows = [...(cols[path] ?? [])].sort((a, b) => a.id.localeCompare(b.id)).filter((r) => after === undefined || r.id > after).slice(0, lim);
        return { docs: rows.map((r) => ({ id: r.id, data: () => r.data })) };
      },
    };
    return q;
  };
  return {
    collection,
    doc: (path) => ({
      get: async () => {
        log.push(`doc ${path}`);
        const i = path.lastIndexOf('/');
        const row = (cols[path.slice(0, i)] ?? []).find((r) => r.id === path.slice(i + 1));
        return { exists: !!row, id: path.slice(i + 1), data: () => row?.data };
      },
    }),
    listCollections: async () => Object.keys(cols).filter((k) => !k.includes('/')).map((id) => ({ id })),
  };
}
const ts = (ms: number) => ({ toMillis: () => ms });

describe('T-734/T-735 no key = no reader, and the refusal names the variable', () => {
  it('unset, blank-less missing file -> null (no crash)', () => {
    expect(liveLoyaltyReader(undefined)).toBeNull();
    expect(liveLoyaltyReader('C:/definitely/not/here/key.json')).toBeNull();
  });
  it('the loyalty kinds refuse with a sentence that names V1_POS_FIRESTORE_KEY_PATH', async () => {
    const err = await loyaltyMemberKind.listOrg({}, 'org').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect((err as RefusalError).userMessage).toContain('V1_POS_FIRESTORE_KEY_PATH');
  });
});

describe('T-734/T-735 the reader maps fake Firestore documents to the shapes S5 expects', () => {
  const db = fakeDb({
    customers: [{ id: '09171110000', data: { name: 'Mia', pointsBalance: 12, createdAt: ts(1000) } }, { id: '09172220000', data: { name: 'Jo' } }],
    'customers/09171110000/secrets': [{ id: 'auth', data: { passwordHash: '$2a$10$x' } }],
    'customers/09171110000/pointsLedger': [{ id: 'l1', data: { points: 5 } }, { id: 'l2', data: { points: 7 } }],
    legacyLoyaltyCustomers: [{ id: 'old1', data: { status: 'parked', newPoints: 40 } }],
    loyaltyRewards: [{ id: 'r1', data: { name: 'Free rice' } }],
    loyaltyRedemptions: [{ id: 'x1', data: { rewardId: 'r1' } }],
    loyaltyLogs: [{ id: 'g1', data: { action: 'login' } }],
    loyaltyLogsArchive: [{ id: 'g2', data: { action: 'login_failed' } }],
    somethingElse: [{ id: 'z', data: {} }],
  });

  it('paths, data (timestamps as milliseconds), secrets, ledger, parked, rewards, redemptions, every loyaltyLogs* collection', async () => {
    const { reader, readCount } = readerOver(db);
    const members = await reader.members();
    expect(members.map((m) => m.path)).toEqual(['customers/09171110000', 'customers/09172220000']);
    expect(members[0]!.data).toEqual({ name: 'Mia', pointsBalance: 12, createdAt: 1000 });
    expect((await reader.secretOf('09171110000'))).toEqual({ path: 'customers/09171110000/secrets/auth', data: { passwordHash: '$2a$10$x' } });
    expect(await reader.secretOf('09172220000')).toBeNull();
    expect((await reader.ledgerOf('09171110000')).map((e) => e.path)).toEqual(['customers/09171110000/pointsLedger/l1', 'customers/09171110000/pointsLedger/l2']);
    expect((await reader.legacyMembers())[0]!.path).toBe('legacyLoyaltyCustomers/old1');
    expect((await reader.rewards())[0]!.path).toBe('loyaltyRewards/r1');
    expect((await reader.redemptions())[0]!.path).toBe('loyaltyRedemptions/x1');
    expect((await reader.logs()).map((l) => l.path)).toEqual(['loyaltyLogs/g1', 'loyaltyLogsArchive/g2']);
    // 2 members + 2 secret reads (one missing still counts) + 2 ledger + 1 + 1 + 1 + 2 logs
    expect(readCount()).toBe(2 + 2 + 2 + 1 + 1 + 1 + 2);
  });

  it('a large collection is read in pages, once each, and every document is counted', async () => {
    const rows: Row[] = Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, data: { n: i } }));
    const log: string[] = [];
    const { reader, readCount } = readerOver(fakeDb({ customers: rows }, log), 3);
    expect((await reader.members()).map((m) => m.path)).toEqual(rows.map((r) => `customers/${r.id}`));
    expect(log.filter((l) => l === 'get customers')).toHaveLength(3); // 3 + 3 + 1
    expect(readCount()).toBe(7);
  });

  it('a Firestore failure is a plain unavailable error, never the raw message', async () => {
    const bad: LoyaltyFirestoreLike = { ...db, collection: () => { throw Object.assign(new Error('key=SECRET'), { code: 7 }); } };
    const err = await readerOver(bad).reader.members().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RefusalError);
    expect(String((err as Error).message)).not.toContain('SECRET');
    expect((err as RefusalError).userMessage).toContain('permission');
  });
});
