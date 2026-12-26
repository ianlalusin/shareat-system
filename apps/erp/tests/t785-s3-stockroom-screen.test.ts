// @vitest-environment happy-dom
/**
 * T-785 S3 - the stockroom phone's screen in happy-dom: what stays typed, for whom, and what Confirm sends.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ signIn: vi.fn(), touch: vi.fn(), putAway: vi.fn(), signOut: vi.fn() }));
vi.mock('../src/app/stockroom/actions', () => ({ stockroomSignInAction: H.signIn, stockroomTouchAction: H.touch, stockroomPutAwayAction: H.putAway, stockroomSignOutAction: H.signOut }));
vi.mock('next/navigation', () => ({ usePathname: () => '/stockroom', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

import { IDLE_MS, Stockroom } from '../src/app/stockroom/Stockroom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PORK = { itemId: 'i-pork', name: 'Pork', unit: 'kg' };
const RICE = { itemId: 'i-rice', name: 'Rice', unit: 'sack' };
const view = (personId = 'p-ann', over: Record<string, unknown> = {}) => ({
  personId,
  personName: personId === 'p-ann' ? 'Ann' : 'Bea',
  storeName: 'Lipa',
  rooms: [{ id: 'r-kitchen', name: 'Kitchen', use: true, holds: [] }],
  out: { move: false, used: false, waste: false, return: false },
  waiting: [PORK, RICE],
  items: [PORK, RICE, { itemId: 'i-oil', name: 'Oil', unit: 'l' }],
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  for (const m of Object.values(H)) m.mockReset();
  H.touch.mockResolvedValue(true);
  window.localStorage?.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const render = async (initial: unknown) => act(async () => root.render(createElement(Stockroom as never, { storeName: 'Lipa', initial })));
const buttons = (within: ParentNode = host) => Array.from(within.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string, within: ParentNode = host) => buttons(within).find((b) => b.textContent?.trim() === name);
const press = async (name: string, within: ParentNode = host) => {
  const b = button(name, within);
  if (!b) throw new Error(`no button "${name}"; have: ${buttons(within).map((x) => x.textContent).join(' | ')}`);
  await act(async () => void b.click());
};
const box = (label: string) => host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
const type = async (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const tick = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const confirmWindow = () => host.querySelector('dialog') as HTMLDialogElement;
const confirm = async () => {
  await press('Confirm');
  await press('Confirm', confirmWindow());
};
const signIn = async (who: ReturnType<typeof view>) => {
  H.signIn.mockResolvedValue({ ok: true, view: who });
  await press('7');
  await press('OK');
  for (const d of ['1', '2', '3', '4', '5', '6']) await press(d);
  const sent = H.signIn.mock.calls.at(-1)![0] as FormData;
  expect([sent.get('staffCode'), sent.get('pin')]).toEqual(['7', '123456']);
};

describe('what is on the screen', () => {
  it('each waiting item has its name, unit and an EMPTY box; no Out button for a person with no right to take goods out', async () => {
    await render(view());
    expect(box('Pork, kg')!.value).toBe('');
    expect(box('Rice, sack')!.value).toBe('');
    expect(button('Out')).toBeUndefined();
    expect(button('Confirm')!.disabled).toBe(true);
    expect(host.textContent).not.toContain('More');
  });

  it('a delivery this person recorded has no box, only the sentence', async () => {
    await render(view('p-ann', { waiting: [{ ...PORK, recorded: true }] }));
    expect(box('Pork, kg')).toBeNull();
    expect(host.textContent).toContain('Another person must count it in.');
  });
});

describe('the PIN after 5 minutes', () => {
  it('the list leaves the page; the same person finds what they typed, another finds nothing', async () => {
    await render(view());
    await type(box('Pork, kg')!, '7');
    await tick(IDLE_MS + 5000);
    expect(host.textContent).toContain('Enter your PIN again');
    expect(box('Pork, kg')).toBeNull();
    expect(host.innerHTML).not.toContain('value="7"');

    await signIn(view('p-ann'));
    expect(box('Pork, kg')!.value).toBe('7');

    await tick(IDLE_MS + 5000);
    await signIn(view('p-bea'));
    expect(box('Pork, kg')!.value).toBe('');
  });

  it('Sign out clears what was typed, even for the same person next time', async () => {
    H.signOut.mockResolvedValue(undefined);
    await render(view());
    await type(box('Pork, kg')!, '7');
    await press('Sign out');
    await signIn(view('p-ann'));
    expect(box('Pork, kg')!.value).toBe('');
  });

  it('a server that says the session is gone locks at once and keeps the numbers', async () => {
    H.putAway.mockResolvedValue({ ok: false, locked: true });
    await render(view());
    await type(box('Pork, kg')!, '7');
    await confirm();
    expect(host.textContent).toContain('Enter your PIN again');
    await signIn(view('p-ann'));
    expect(box('Pork, kg')!.value).toBe('7');
  });
});

describe('Confirm', () => {
  it('sends only the filled lines, after a window that repeats room, items and numbers', async () => {
    H.putAway.mockResolvedValue({ ok: true, lines: [{ itemId: 'i-pork', outcome: 'moved', message: 'Moved.', unit: 'kg' }], view: view('p-ann', { waiting: [RICE] }) });
    await render(view());
    await type(box('Pork, kg')!, '7');
    await press('Confirm');
    expect(confirmWindow().textContent).toContain('Kitchen');
    expect(confirmWindow().textContent).toContain('Pork7 kg');
    expect(confirmWindow().textContent).not.toContain('Rice');
    await press('Confirm', confirmWindow());
    expect(H.putAway.mock.calls[0]![0]).toMatchObject({ roomId: 'r-kitchen', lines: [{ itemId: 'i-pork', quantity: '7' }], answer: null });
    expect(host.querySelector('[data-finished]')!.textContent).toContain('Moved.');
    expect(box('Pork, kg')).toBeNull();
  });

  it('with no connection the number stays, and Confirm again carries the same request id', async () => {
    H.putAway.mockRejectedValue(new TypeError('Failed to fetch'));
    await render(view());
    await type(box('Pork, kg')!, '7');
    await confirm();
    expect(host.textContent).toContain('Check the internet');
    expect(box('Pork, kg')!.value).toBe('7');
    H.putAway.mockResolvedValue({ ok: true, lines: [{ itemId: 'i-pork', outcome: 'moved', message: 'Moved.', unit: 'kg' }], view: view('p-ann', { waiting: [RICE] }) });
    await confirm();
    expect(H.putAway.mock.calls[1]![0].requestId).toBe(H.putAway.mock.calls[0]![0].requestId);
  });

  it('a mismatch empties the box and offers Count again and More coming; the next one says Last count and nothing about higher or lower', async () => {
    const mismatch = { itemId: 'i-pork', outcome: 'fewer', message: 'This does not match what was recorded.', unit: 'kg' };
    H.putAway.mockResolvedValue({ ok: true, lines: [mismatch], view: view() });
    await render(view());
    await type(box('Pork, kg')!, '7');
    await confirm();
    expect(box('Pork, kg')!.value).toBe('');
    expect(button('Count again')).toBeDefined();
    expect(host.textContent).not.toContain('Last count');

    H.putAway.mockResolvedValue({ ok: true, lines: [{ ...mismatch, lastTry: true }], view: view() });
    await type(box('Pork, kg')!, '8');
    await confirm();
    expect(host.textContent).toContain('Last count');
    expect(host.textContent).not.toMatch(/higher|lower|too (many|few)/i);

    H.putAway.mockResolvedValue({ ok: true, lines: [{ ...mismatch, outcome: 'more_to_come', message: 'Moved. The rest keeps waiting.' }], view: view() });
    await press('More coming');
    await press('Confirm', confirmWindow());
    expect(H.putAway.mock.calls[2]![0]).toMatchObject({ lines: [{ itemId: 'i-pork', quantity: '8' }], answer: 'more_to_come' });
  });

  it('a number counted high offers no More coming', async () => {
    H.putAway.mockResolvedValue({ ok: true, lines: [{ itemId: 'i-pork', outcome: 'more', message: 'This does not match what was recorded.', unit: 'kg' }], view: view() });
    await render(view());
    await type(box('Pork, kg')!, '70');
    await confirm();
    expect(button('Count again')).toBeDefined();
    expect(button('More coming')).toBeUndefined();
  });
});
