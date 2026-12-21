// @vitest-environment happy-dom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomerData } from '@/data/customer-data';
import type { MenuItem } from '@/data/types';

const state = vi.hoisted(() => ({
  data: null as unknown as Partial<CustomerData>,
  session: { sessionId: 'sess-1' },
}));

vi.mock('@/data/provider', () => ({
  useCustomerData: () => state.data,
  useSession: () => ({ session: state.session }),
}));

import { useMenu } from '@/lib/use-menu';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const makeItem = (id: string, name: string): MenuItem =>
  ({ id, name, category: 'Meats', kind: 'addon', price: '100.00', soldOut: false }) as MenuItem;

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

describe('useMenu 1-RT cold load and fallback ordering', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let latest: ReturnType<typeof useMenu> | null = null;

  function Harness({ pollMs }: { pollMs: number }) {
    latest = useMenu(pollMs);
    return h('div', { 'data-count': latest.value?.length ?? -1 });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    latest = null;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('cold load calls getMenuWithHash once and skips getMenuHash', async () => {
    const getMenuWithHash = vi.fn().mockResolvedValue({ ok: true, value: { items: [makeItem('1', 'Pork')], hash: 'h1' } });
    const getMenuHash = vi.fn().mockResolvedValue({ ok: true, value: 'h1' });
    const getMenu = vi.fn();
    state.data = { getMenuWithHash, getMenuHash, getMenu };

    await act(async () => {
      root.render(h(Harness, { pollMs: 1000 }));
      await flush();
    });

    expect(getMenuWithHash).toHaveBeenCalledTimes(1);
    expect(getMenuHash).toHaveBeenCalledTimes(0);
    expect(getMenu).toHaveBeenCalledTimes(0);
    expect(latest?.value?.map((i) => i.name)).toEqual(['Pork']);

    // Unchanged hash on poll beat does not re-fetch menu
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    });
    expect(getMenuHash).toHaveBeenCalledTimes(1);
    expect(getMenuWithHash).toHaveBeenCalledTimes(1);

    // Changed hash re-fetches via getMenuWithHash once and updates items
    getMenuHash.mockResolvedValueOnce({ ok: true, value: 'h2' });
    getMenuWithHash.mockResolvedValueOnce({ ok: true, value: { items: [makeItem('1', 'Pork'), makeItem('2', 'Beef')], hash: 'h2' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    });
    expect(getMenuWithHash).toHaveBeenCalledTimes(2);
    expect(latest?.value?.map((i) => i.name)).toEqual(['Pork', 'Beef']);
  });

  it('falls back to getMenuHash BEFORE getMenu when getMenuWithHash is absent', async () => {
    const order: string[] = [];
    const getMenuHash = vi.fn(async () => {
      order.push('hash');
      return { ok: true as const, value: 'h1' };
    });
    const getMenu = vi.fn(async () => {
      order.push('menu');
      return { ok: true as const, value: [makeItem('1', 'Chicken')] };
    });
    state.data = { getMenuHash, getMenu };

    await act(async () => {
      root.render(h(Harness, { pollMs: 60_000 }));
      await flush();
    });

    expect(order).toEqual(['hash', 'menu']);
    expect(latest?.value?.map((i) => i.name)).toEqual(['Chicken']);
  });
});
