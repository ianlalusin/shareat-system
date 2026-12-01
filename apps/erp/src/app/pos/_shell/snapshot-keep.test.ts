import { describe, expect, it, vi } from 'vitest';
import { createFakeIdb } from '../../../../tests/helpers/fake-idb';
import { guardOverlap } from './snapshot-retry';
import { readSnapshotOrKeep } from './snapshot-sync';

describe('POS-FIX review: a cache read error never blanks the menu', () => {
  it('a rejected read is "kept" with a reason, never a null snapshot', async () => {
    const r = await readSnapshotOrKeep(() => Promise.reject(Object.assign(new Error('x'), { name: 'UnknownError' })));
    expect(r).toEqual({ kept: true, reason: 'this tablet could not read its saved menu (UnknownError)' });
  });
  it('a good read (even null) is passed through', async () => {
    expect(await readSnapshotOrKeep(async () => null)).toEqual({ kept: false, snap: null });
  });
  it('an overlapping refresh does nothing while one is running', async () => {
    let n = 0;
    let release!: () => void;
    const run = guardOverlap(() => { n += 1; return new Promise<void>((r) => { release = r; }); });
    const a = run();
    await run();
    expect(n).toBe(1);
    release();
    await a;
    void run();
    expect(n).toBe(2);
  });
  it('the snapshot fetch times out after 10 s', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('indexedDB', createFakeIdb({ commitDelayMs: 2 }));
      const { refreshSnapshot } = await import('./snapshot-sync');
      const hung = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
      const p = refreshSnapshot({ fetch: hung, nowMs: 0 });
      await vi.advanceTimersByTimeAsync(500); // the cache read first
      await vi.advanceTimersByTimeAsync(10_001);
      const r = await p;
      expect(r.kind).toBe('failed');
      expect(r.reason).toMatch(/could not reach the server/);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
