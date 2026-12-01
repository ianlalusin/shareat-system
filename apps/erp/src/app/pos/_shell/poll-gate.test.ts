import { describe, expect, it, vi } from 'vitest';
import { fetchWithTimeout, makePollGate } from './poll-gate';

describe('POS-FIX the state poll cannot burst', () => {
  it('twenty remounts in the same instant start ONE request; forced callers share one follow-up', async () => {
    let t = 0;
    const gate = makePollGate(() => t);
    let calls = 0;
    const releases: (() => void)[] = [];
    const poll = () => { calls += 1; return new Promise<void>((r) => { releases.push(r); }); };
    const all = Array.from({ length: 20 }, (_, i) => gate.run('s1', poll, i % 2 === 0));
    expect(calls).toBe(1);
    releases[0]!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2); // ONE fresh poll for all ten forced callers
    releases[1]!();
    await Promise.all(all);
    expect(calls).toBe(2);
  });
  it('an ordinary tick right after a finished one does nothing; after the gap it runs', async () => {
    let t = 0;
    const gate = makePollGate(() => t, 1000);
    let calls = 0;
    const poll = async () => { calls += 1; };
    await gate.run('s1', poll);
    t = 400;
    await gate.run('s1', poll);
    expect(calls).toBe(1);
    t = 1500;
    await gate.run('s1', poll);
    expect(calls).toBe(2);
  });
  it('a forced refresh runs inside the gap but still joins one in flight', async () => {
    let t = 0;
    const gate = makePollGate(() => t, 1000);
    let calls = 0;
    const poll = async () => { calls += 1; };
    await gate.run('s1', poll);
    await gate.run('s1', poll, true);
    expect(calls).toBe(2);
  });
  it('stores do not share a gate', async () => {
    const gate = makePollGate(() => 0, 1000);
    let calls = 0;
    const poll = async () => { calls += 1; };
    await gate.run('a', poll);
    await gate.run('b', poll);
    expect(calls).toBe(2);
  });

  it('a forced refresh does not join a poll that started before it (it waits, then starts a fresh one)', async () => {
    const gate = makePollGate(() => 0, 1000);
    let calls = 0;
    let first!: () => void;
    const poll = () => { calls += 1; return calls === 1 ? new Promise<void>((r) => { first = r; }) : Promise.resolve(); };
    void gate.run('s1', poll);
    const forced = gate.run('s1', poll, true);
    first();
    await forced;
    expect(calls).toBe(2);
  });
  it('a first tick on mount ignores the gap but an ordinary tick does not', async () => {
    const gate = makePollGate(() => 0, 1000);
    let calls = 0;
    const poll = async () => { calls += 1; };
    await gate.run('s1', poll);
    await gate.run('s1', poll);
    expect(calls).toBe(1);
    await gate.run('s1', poll, false, true);
    expect(calls).toBe(2);
  });
  it('HIGH: a never-resolving fetch times out, so the next tick fetches again', async () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      const gate = makePollGate(() => t, 1000);
      let fetches = 0;
      const hung = (() => { fetches += 1; return new Promise<Response>(() => undefined); }) as unknown as typeof fetch;
      const f = fetchWithTimeout(hung, 10_000);
      const poll = async () => { await f('/x').catch(() => undefined); };
      void gate.run('s1', poll);
      expect(fetches).toBe(1);
      t = 5000;
      void gate.run('s1', poll); // still in flight: joins
      expect(fetches).toBe(1);
      await vi.advanceTimersByTimeAsync(10_001);
      t = 11_000;
      void gate.run('s1', poll);
      expect(fetches).toBe(2);
    } finally { vi.useRealTimers(); }
  });
  it('an in-flight entry older than 12 s is treated as dead', async () => {
    let t = 0;
    const gate = makePollGate(() => t, 1000);
    let calls = 0;
    void gate.run('s1', () => { calls += 1; return new Promise<void>(() => undefined); });
    t = 13_000;
    void gate.run('s1', () => { calls += 1; return new Promise<void>(() => undefined); });
    expect(calls).toBe(2);
  });
});
