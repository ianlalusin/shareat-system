import { describe, expect, it, vi } from 'vitest';
import { initialPosState, pollPosState, reducePosState } from '../src/app/pos/_shell/pos-state';

const BODY = {
  stateVersion: 4,
  openStands: [],
  kitchenQueue: null,
  refillQueue: null,
};

function responseWith(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(status === 304 ? null : JSON.stringify(body), { status, headers });
}

describe('POS poll consolidation — x-pos-signals header', () => {
  it('leaves state.signals undefined when the server sends no x-pos-signals header (backwards compatible)', async () => {
    const next = await pollPosState(
      { fetch: vi.fn(async () => responseWith(200, BODY)), storeId: 's1', visibilityState: () => 'visible' },
      initialPosState,
    );
    expect(next.signals).toBeUndefined();
    expect('signals' in next).toBe(false);
  });

  it('parses valid signals on both 200 and 304 and preserves reference equality when unchanged', async () => {
    const sig1 = { p: '1:t1|0:', l: '10:2:1:t2:t3', b: '0:0::', f: 3 };
    const s1 = await pollPosState(
      {
        fetch: vi.fn(async () => responseWith(200, BODY, { 'x-pos-signals': JSON.stringify(sig1) })),
        storeId: 's1',
        visibilityState: () => 'visible',
      },
      initialPosState,
    );
    expect(s1.signals).toEqual(sig1);

    const s2 = await pollPosState(
      {
        fetch: vi.fn(async () => responseWith(304, null, { 'x-pos-signals': JSON.stringify(sig1) })),
        storeId: 's1',
        visibilityState: () => 'visible',
      },
      s1,
    );
    expect(s2.signals).toBe(s1.signals);

    const sig2 = { ...sig1, l: '10:3:1:t4:t3' };
    const s3 = await pollPosState(
      {
        fetch: vi.fn(async () => responseWith(304, null, { 'x-pos-signals': JSON.stringify(sig2) })),
        storeId: 's1',
        visibilityState: () => 'visible',
      },
      s2,
    );
    expect(s3.signals).toEqual(sig2);
    expect(s3.signals).not.toBe(s2.signals);
  });

  it('ignores malformed x-pos-signals header and keeps the previous signals', async () => {
    const seeded = reducePosState(initialPosState, { type: 'ok', body: BODY, signals: { p: '1:a|0:', f: 2 } });
    const next = await pollPosState(
      {
        fetch: vi.fn(async () => responseWith(304, null, { 'x-pos-signals': '{not-json' })),
        storeId: 's1',
        visibilityState: () => 'visible',
      },
      seeded,
    );
    expect(next.signals).toBe(seeded.signals);
  });
});

describe('a header without a key clears that key', () => {
  it('drops a signal the new header no longer carries, and an empty header clears them all [kills: a stale value kept after the server stopped sending it]', async () => {
    const seeded = reducePosState(initialPosState, { type: 'ok', body: BODY, signals: { p: '1:a|0:', l: '11:0:0::', f: 2 } });
    const dropL = await pollPosState(
      { fetch: vi.fn(async () => responseWith(304, null, { 'x-pos-signals': JSON.stringify({ p: '1:a|0:', f: 2 }) })), storeId: 's1', visibilityState: () => 'visible' },
      seeded,
    );
    expect(dropL.signals).toEqual({ p: '1:a|0:', f: 2 });
    expect(dropL.signals && 'l' in dropL.signals).toBe(false);
    const none = await pollPosState(
      { fetch: vi.fn(async () => responseWith(304, null, { 'x-pos-signals': '{}' })), storeId: 's1', visibilityState: () => 'visible' },
      seeded,
    );
    expect(none.signals).toEqual({});
  });
});
