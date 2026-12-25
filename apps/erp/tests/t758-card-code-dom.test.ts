// @vitest-environment happy-dom
/**
 * T-758 (audit S-09): the POS loyalty dialog has a "Card code" button; it asks for the customer's phone number and shows the code in large type with "Good for N minutes".
 * A refusal (a manager is needed for an old card) is shown in words. Rendered for real in happy-dom.
 */
import { createElement, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: ReactNode }) => createElement('a', { href, ...r }, children) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/pos', useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

import { LoyaltyDialog, type LoyaltyDialogApi } from '@/app/pos/_orders/OrderDialogs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMPTY = { card: null, rewards: [] };
let host: HTMLDivElement;
let root: Root;
let cardCode: ReturnType<typeof vi.fn>;

async function mount(answer: Awaited<ReturnType<LoyaltyDialogApi['cardCode']>>) {
  cardCode = vi.fn().mockResolvedValue(answer);
  const api: LoyaltyDialogApi = {
    read: async () => ({ ok: true, bill: EMPTY }),
    find: async () => ({ ok: true, members: [] }),
    link: async () => ({ ok: true, bill: EMPTY }),
    apply: async () => ({ ok: true, bill: EMPTY }),
    removeReward: async () => ({ ok: true, bill: EMPTY }),
    removeCard: async () => ({ ok: true, bill: EMPTY }),
    cardCode: cardCode as unknown as LoyaltyDialogApi['cardCode'],
  };
  await act(async () => {
    root.render(createElement(LoyaltyDialog, { label: 'Table 4', onClose: () => undefined, api }));
  });
}
const button = (name: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) as HTMLButtonElement | undefined;
async function ask(phone: string) {
  await act(async () => button('Card code')!.click());
  const input = document.body.querySelector('input[type="tel"]') as HTMLInputElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, phone);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Show code')!.click());
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('T-758 the loyalty dialog gives a card code', () => {
  it('has a two-word "Card code" button; the phone goes to the server and the code shows large, with its minutes [kills: no button; a code that is not shown]', async () => {
    await mount({ ok: true, code: { code: 'ABCD2345', minutes: 15, parked: false } });
    expect(button('Card code')).toBeTruthy();
    await ask('0917 123 4567');
    expect(cardCode).toHaveBeenCalledWith('0917 123 4567');
    expect(document.body.textContent).toContain('ABCD2345');
    expect(document.body.textContent).toContain('Good for 15 minutes');
    expect(document.body.textContent).not.toContain('old card with points');
  });
  it('an old card with points adds the line for the manager [kills: a manager not told to check the owner]', async () => {
    await mount({ ok: true, code: { code: 'ABCD2345', minutes: 15, parked: true } });
    await ask('09171234567');
    expect(document.body.textContent).toContain('Check that the customer is its owner first.');
  });
  it('a refusal is shown in words and no code appears [kills: a swallowed refusal]', async () => {
    await mount({ ok: false, error: 'This number has an old card with points. A manager must give this code: ask one to sign in on this tablet.' });
    await ask('09171234567');
    expect(document.body.textContent).toContain('A manager must give this code');
    expect(document.body.textContent).not.toContain('Good for');
  });
});
