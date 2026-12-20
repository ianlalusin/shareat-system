import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';
import { currentProbe, markOutcome, noteStatement, noteTransaction } from '@shareat/core/speed';

/**
 * T-704 S0 - the probe must be findable from a server action, where React's `cache()` does not memoize. The request store here is a real
 * AsyncLocalStorage (the shape Next's `workUnitAsyncStorage` has); the real-app proof is a built `next start` (see the T-704 S0 report).
 */
const als = new AsyncLocalStorage<{ type: string }>();
const afters: Array<() => void> = [];
vi.mock('next/dist/server/app-render/work-unit-async-storage.external', () => ({ workUnitAsyncStorage: als }));
vi.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => (k === 'next-action' ? 'abcdef0123456789' : k === 'referer' ? 'http://x/ap/suppliers' : null) }) }));
vi.mock('next/server', () => ({ after: (fn: () => void) => { afters.push(fn); } }));

describe('T-704 S0 action probe lookup', () => {
  it('one probe per request: statements and outcome land on it, a second begin returns it, one line is scheduled', async () => {
    const { beginSpeed } = await import('../src/lib/speed');
    afters.length = 0;
    await als.run({ type: 'request' }, async () => {
      const probe = await beginSpeed();
      expect(probe?.kind).toBe('action');
      noteStatement();
      await Promise.resolve();
      noteStatement();
      noteTransaction(5);
      markOutcome('refused');
      expect(await beginSpeed()).toBe(probe);
      expect(currentProbe()).toBe(probe);
      expect(probe?.stmts).toBe(2);
      expect(probe?.dbMs).toBe(5);
      expect(probe?.outcome).toBe('refused');
    });
    expect(afters.length).toBe(1);
  });

  it('two requests do not share a probe, and outside any request nothing resolves', async () => {
    const { beginSpeed } = await import('../src/lib/speed');
    const a = await als.run({ type: 'request' }, () => beginSpeed());
    const b = await als.run({ type: 'request' }, () => beginSpeed());
    expect(a).not.toBe(b);
    expect(currentProbe()).toBeUndefined();
  });

  it('a non-request store (cache, prerender) resolves nothing and never throws', async () => {
    await import('../src/lib/speed');
    await als.run({ type: 'cache' }, async () => {
      expect(() => noteStatement()).not.toThrow();
      expect(currentProbe()).toBeUndefined();
    });
  });
});
