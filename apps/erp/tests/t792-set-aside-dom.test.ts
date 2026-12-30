// @vitest-environment happy-dom
/** T-792 S1 - the "Set aside" section on /pos-fixes, rendered for real. Each case names the mutant it kills. */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../src/app/pos-fixes/actions', () => ({ replaySetAsideFixAction: vi.fn(), discardSetAsideFixAction: vi.fn() }));

import { SetAside, type DiscardSetAside, type SetAsideEvent, type TrySetAside } from '../src/app/pos-fixes/SetAside';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  refresh.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const draw = async (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const buttons = () => Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
const named = (start: string) => buttons().filter((b) => (b.getAttribute('aria-label') ?? '').startsWith(start));
const confirmButton = () => buttons().find((b) => !b.hasAttribute('aria-label') && (b.textContent ?? '').trim() === 'Discard')!;
const click = async (el: Element | undefined) => {
  expect(el, 'element to click exists').toBeDefined();
  await act(async () => (el as HTMLElement).click());
};
const type = async (value: string) => {
  const input = document.querySelector('dialog input[type="text"]') as HTMLInputElement;
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const ROWS: SetAsideEvent[] = [
  { id: 'ev-1', when: 'Dec 31, 2026, 1:05 PM', what: 'Sale', who: 'Cara Counter', amount: '450.00', why: 'This table is already paid' },
  { id: 'ev-2', when: 'Dec 31, 2026, 1:10 PM', what: 'Order', who: 'Not on the staff list', amount: null, why: 'That person is not active any more' },
];

describe('T-792 - Set aside', () => {
  it('shows each row with when, what, who, amount and why; empty says so [kills: a blank section, a dropped column]', async () => {
    await draw(createElement(SetAside, { storeId: 'store-1', items: ROWS }));
    expect(host.textContent).toContain('Set aside (2)');
    for (const words of ['Dec 31, 2026, 1:05 PM', 'Sale', 'Cara Counter', '₱450.00', 'This table is already paid', 'Order', 'Not on the staff list', 'That person is not active any more']) expect(host.textContent).toContain(words);
    expect(named('Try again')).toHaveLength(2);
    expect(named('Discard')).toHaveLength(2);
    for (const b of [...named('Try again'), ...named('Discard')]) {
      expect(b.title).toBe(b.getAttribute('aria-label'));
      expect(b.textContent).not.toMatch(/[→←»›]/);
    }
    await draw(createElement(SetAside, { storeId: 'store-1', items: [] }));
    expect(host.textContent).toContain('Nothing set aside.');
    expect(buttons().filter((b) => b.closest('td'))).toHaveLength(0);
  });

  it('Try again sends that row and refreshes; a refusal is shown in full and nothing refreshes [kills: the wrong row; a swallowed refusal]', async () => {
    const tryAgain = vi.fn<TrySetAside>(async () => ({ ok: true }));
    await draw(createElement(SetAside, { storeId: 'store-1', items: ROWS, tryAgain }));
    await click(named('Try again')[1]);
    expect(tryAgain).toHaveBeenCalledWith({ storeId: 'store-1', eventId: 'ev-2' });
    expect(refresh).toHaveBeenCalledTimes(1);

    refresh.mockClear();
    const sentence = 'This sale had a senior or PWD discount. Its ID numbers are not kept in the device log, so it cannot be replayed. Discard it and ring the sale again.';
    await draw(createElement(SetAside, { storeId: 'store-1', items: ROWS, tryAgain: vi.fn<TrySetAside>(async () => ({ ok: false, error: sentence })) }));
    await click(named('Try again')[0]);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(sentence);
    expect(host.textContent).toContain('Set aside (2)');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Discard asks for a reason of up to 200 characters, says what happens, then sends it [kills: a one-tap discard; a blank reason]', async () => {
    const discard = vi.fn<DiscardSetAside>(async () => ({ ok: true }));
    await draw(createElement(SetAside, { storeId: 'store-1', items: ROWS, discard }));
    await click(named('Discard')[0]);
    expect(discard).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('The record is kept, but the sale will not be counted.');
    expect(confirmButton().disabled).toBe(true);
    await type('   ');
    expect(confirmButton().disabled).toBe(true);
    await type('x'.repeat(260));
    expect((document.querySelector('dialog input[type="text"]') as HTMLInputElement).value).toHaveLength(200);
    await type('  Rung again on the till  ');
    await click(confirmButton());
    expect(discard).toHaveBeenCalledWith({ storeId: 'store-1', eventId: 'ev-1', reason: 'Rung again on the till' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a refused discard stays in the dialog with its sentence [kills: the refusal swallowed]', async () => {
    const discard = vi.fn<DiscardSetAside>(async () => ({ ok: false, error: 'This event was already handled.' }));
    await draw(createElement(SetAside, { storeId: 'store-1', items: ROWS, discard }));
    await click(named('Discard')[1]);
    await type('Test');
    await click(confirmButton());
    expect(document.querySelector('dialog')?.textContent).toContain('This event was already handled.');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('the page shows it right after the waiting approvals [kills: the section missing from the page]', () => {
    const page = readFileSync(join(__dirname, '../src/app/pos-fixes/page.tsx'), 'utf8');
    expect(page.indexOf('<SetAside')).toBeGreaterThan(page.indexOf('<WaitingApprovals'));
    expect(page.indexOf('<SetAside')).toBeLessThan(page.indexOf('<WalletChecks'));
    expect(page).toMatch(/description="[^"]*set-aside sale[^"]*"/);
  });
});
