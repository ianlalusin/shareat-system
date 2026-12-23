/** T-774 audit 1: the day feed says whether it came from the cache, and says so again when only that changes. */
import { describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ listeners: [] as { args: unknown[] }[] }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, p: string) => p,
  doc: (_db: unknown, p: string) => p,
  query: (c: string) => c,
  where: () => null,
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  Timestamp: {},
  onSnapshot: (...args: unknown[]) => {
    H.listeners.push({ args });
    return () => undefined;
  },
}));

import { watchMirrors } from '../src/lib/terminal/lane';

describe('T-774 audit 1 the day feed freshness', () => {
  it('listens to metadata changes, passes fromCache on, and counts a failed listener as cached', () => {
    const seen: boolean[] = [];
    watchMirrors({} as never, 's', { roster: vi.fn(), dayFeed: (_r, fromCache) => seen.push(fromCache), dayFeedStale: () => seen.push(true), config: vi.fn(), credentials: vi.fn(), error: vi.fn() });
    const [, options, next, fail] = H.listeners.find((l) => String(l.args[0]).endsWith('/dayFeed'))!.args as [unknown, unknown, (s: unknown) => void, (e: Error) => void];
    expect(options).toEqual({ includeMetadataChanges: true });
    next({ docs: [], metadata: { fromCache: true } });
    next({ docs: [], metadata: { fromCache: false } });
    fail(new Error('denied'));
    expect(seen).toEqual([true, false, true]);
  });
});
