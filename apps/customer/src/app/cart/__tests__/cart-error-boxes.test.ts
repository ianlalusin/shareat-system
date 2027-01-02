// @vitest-environment happy-dom
import { createElement, act, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerProvider, useCart } from '@/data/provider';
import type { CustomerData } from '@/data/customer-data';
import type { MenuItem, Result } from '@/data/types';
import { money } from '@shareat/core/money';
import Page from '../page';

/**
 * T-738 S4 (AUDIT #560): the cart's error boxes follow the error's OWN cooldown flag, not the running countdown. A countdown from an earlier try must never hide why an add-on was refused.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const NOW = 5_000_000;
const item = (id: string, kind: 'addon' | 'refill'): MenuItem => ({ id, name: id, category: kind, kind, price: money('0.00') });
const SESSION = { sessionId: 's1', participantId: 'p1', tableLabel: 'T1', store: { id: 'st', name: 'Store' } };

let answers: Record<'addon' | 'refill', Result<unknown>>;
let sent: { kind: string; id: string }[] = [];
let add: (id: string) => void = () => undefined;
const source = {
  getMenu: async () => ({ ok: true, value: [item('beef', 'addon'), item('pork', 'refill')] }),
  placeOrder: async (_s: string, _l: unknown, id: string, kind: 'addon' | 'refill') => (sent.push({ kind, id }), answers[kind]),
  subscribe: () => () => undefined,
} as unknown as CustomerData;

function Seed({ ids }: { ids: string[] }): ReactNode {
  const { addToCart } = useCart();
  add = addToCart;
  useEffect(() => ids.forEach((i) => addToCart(i)), []); // eslint-disable-line react-hooks/exhaustive-deps -- seed once
  return null;
}
async function mount(ids: string[]) {
  window.sessionStorage.setItem('shareat.customer.session', JSON.stringify(SESSION));
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CustomerProvider, { data: source, children: [createElement(Seed, { key: 's', ids }), createElement(Page, { key: 'p' })] })));
  await act(async () => undefined); // the menu and the stored session load after mount
  return { el, root };
}
const send = (el: HTMLElement) => act(async () => void (el.querySelector('button[title="Send your order to your server"]') as HTMLButtonElement).click());

afterEach(() => {
  sent = [];
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('cart error boxes follow the error, not the countdown', () => {
  it('a running refill countdown does not hide an add-on refusal on a mixed cart [kills: boxes keyed on waitUntil]', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { el, root } = await mount(['beef', 'pork']);
    answers = { addon: { ok: true, value: {} }, refill: { ok: false, reason: 'Your next refill can be asked in 1 min.', retryAfterMs: 30_000 } };
    await send(el); // the earlier try: the add-on goes, the refill is told to wait, the countdown starts
    expect(el.textContent).toContain('Next refill in');
    answers = { addon: { ok: false, reason: 'Beef has no price today.' }, refill: answers.refill };
    await act(async () => add('beef')); // the first beef was sent and left the cart
    await send(el); // the button is enabled (the cart is mixed); the add-on is refused while the countdown still runs
    expect(el.textContent).toContain('Next refill in');
    expect(el.textContent).toContain('Your order was not sent.');
    expect(el.textContent).toContain('Beef has no price today.');
    await act(async () => root.unmount());
  });

  it('a pure cooldown refusal still shows the wait box and no "not sent" box [kills: cooldown shown as a failure]', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { el, root } = await mount(['pork']);
    answers = { addon: { ok: true, value: {} }, refill: { ok: false, reason: 'Your next refill can be asked in 1 min.', retryAfterMs: 30_000 } };
    await send(el);
    expect(el.textContent).toContain('Next refill in 0:30');
    expect(el.textContent).not.toContain('Your order was not sent.');
    await act(async () => root.unmount());
  });

  it('add-ons that went through leave the cart when the refill is refused, and the phone says so [kills: the same drink ordered and billed twice]', async () => {
    const { el, root } = await mount(['beef', 'pork']);
    answers = { addon: { ok: true, value: {} }, refill: { ok: false, reason: 'The store did not answer.' } };
    await send(el);
    expect(el.querySelector('ul')!.textContent).toContain('pork');
    expect(el.querySelector('ul')!.textContent).not.toContain('beef');
    expect(el.textContent).toContain('Your add-ons were sent to your server.');
    expect(el.textContent).toContain('Your refills were not sent.');
    await send(el); // the same refill again: the same id, so a lost answer can never make two
    expect(sent.map((x) => x.kind)).toEqual(['addon', 'refill', 'refill']);
    expect(sent[2]!.id).toBe(sent[1]!.id);
    await act(async () => root.unmount());
  });

  it('the same add-on ordered again after it was sent is a new order [kills: a second round swallowed as a retry]', async () => {
    const { el, root } = await mount(['beef', 'pork']);
    answers = { addon: { ok: true, value: {} }, refill: { ok: false, reason: 'x' } };
    await send(el);
    await act(async () => add('beef'));
    await send(el);
    const ids = sent.filter((x) => x.kind === 'addon').map((x) => x.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    await act(async () => root.unmount());
  });
});
