import { describe, expect, it } from 'vitest';
import { makePollGate } from './poll-gate';

describe('POS-FIX the state poll cannot burst', () => {
  it('twenty remounts in the same instant start ONE request', async () => {
    let t = 0;
    const gate = makePollGate(() => t);
    let calls = 0;
    let release!: () => void;
    const poll = () => { calls += 1; return new Promise<void>((r) => { release = r; }); };
    const all = Array.from({ length: 20 }, (_, i) => gate.run('s1', poll, i % 2 === 0));
    expect(calls).toBe(1);
    release();
    await Promise.all(all);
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
});
