// @vitest-environment happy-dom
import { createElement, act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerProvider, useCustomerData, useRefillWaitUntil } from '@/data/provider';
import type { CustomerData } from '@/data/customer-data';
import type { Result } from '@/data/types';

/**
 * T-738 S4 rule 6: the provider starts the refill countdown from the refusal's `retryAfterMs`, never from the sentence. Any other answer to a refill clears it; an add-on never touches it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 5_000_000;
let answer: Result<unknown> = { ok: false, reason: 'x' };
const source = {
  getMenu: async () => ({ ok: true, value: [] }),
  placeOrder: async () => answer,
  subscribe: () => () => undefined,
} as unknown as CustomerData;

let seen: { until: number | null; data: CustomerData | null } = { until: null, data: null };
function Probe(): ReactNode {
  seen = { until: useRefillWaitUntil(), data: useCustomerData() };
  return null;
}
async function mount() {
  const el = document.createElement('div');
  const root = createRoot(el);
  await act(async () => root.render(createElement(CustomerProvider, { data: source, children: createElement(Probe) })));
  return root;
}
const place = (kind: 'addon' | 'refill') => act(async () => void (await seen.data!.placeOrder('s1', [], 'rq', kind)));

afterEach(() => vi.useRealTimers());

describe('refill countdown from retryAfterMs', () => {
  it('sets the wait to now + retryAfterMs exactly, whatever the sentence says [kills: sentence parsing, minute rounding]', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const root = await mount();
    expect(seen.until).toBeNull();
    answer = { ok: false, reason: 'Your next refill can be asked in 1 min.', retryAfterMs: 41_250 };
    await place('refill');
    expect(seen.until).toBe(NOW + 41_250);
    answer = { ok: false, reason: 'Your next refill can be asked in 9 min.' }; // a sentence alone starts nothing
    await place('refill');
    expect(seen.until).toBeNull();
    await act(async () => root.unmount());
  });

  it('a successful refill clears the wait; an add-on does not touch it [kills: stale countdown, add-on arming it]', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const root = await mount();
    answer = { ok: false, reason: 'r', retryAfterMs: 30_000 };
    await place('refill');
    expect(seen.until).toBe(NOW + 30_000);
    answer = { ok: false, reason: 'r', retryAfterMs: 99_000 };
    await place('addon');
    expect(seen.until).toBe(NOW + 30_000);
    answer = { ok: true, value: {} };
    await place('refill');
    expect(seen.until).toBeNull();
    await act(async () => root.unmount());
  });
});
