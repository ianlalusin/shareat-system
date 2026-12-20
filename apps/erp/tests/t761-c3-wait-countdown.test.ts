// @vitest-environment happy-dom
/**
 * T-761 (C3): after a wrong Employee ID + PIN the server refuses another try for that ID for a few seconds. These tests are the SCREEN half: the clock's keypad and the till's sign-in form are
 * disabled for that wait and say how long is left ("Try again in 5 s"), one number that changes (no animation, so reduced motion needs nothing). Fake timers drive the clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/sign-in/actions', () => ({ signInWithTabletPinAction: () => undefined }));
vi.mock('../src/app/sign-in/EmailSignInForm', () => ({ EmailSignInForm: () => null }));

import { IdPinPad, Keypad } from '../src/app/clock/Keypad';
import { TabletSignInForm } from '../src/app/sign-in/TabletSignInForm';
import { waitFromNow } from '../src/lib/pin-wait';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: Array<() => void> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function mount(node: ReturnType<typeof h>): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(node);
  });
  mounted.push(() => root.unmount());
  return host;
}
const tick = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });
const digitKeys = (host: HTMLElement) => [...host.querySelectorAll('button')].filter((b) => /^[0-9]$/.test(b.textContent ?? ''));
const note = (host: HTMLElement) => host.querySelector('[role="status"]');

describe('the clock keypad waits after a wrong try', () => {
  const pad = (waitUntil: number | null) => h(Keypad, { title: 'Clock in or out', hint: 'Type your Employee ID.', error: 'That Employee ID and PIN do not match. 4 tries left.', busy: false, onComplete: () => undefined, length: 3, okLabel: 'OK', waitUntil });

  it('is disabled for 5 seconds with a visible countdown, then opens again', async () => {
    // mutant: the keypad ignores the wait (the keys stay enabled)
    const host = await mount(pad(waitFromNow(5)));
    expect(digitKeys(host)).toHaveLength(10);
    expect(digitKeys(host).every((b) => b.disabled)).toBe(true);
    expect(note(host)?.textContent).toBe('Try again in 5 s');
    await tick(2000);
    expect(note(host)?.textContent).toBe('Try again in 3 s');
    expect(digitKeys(host).every((b) => b.disabled)).toBe(true);
    await tick(3100);
    expect(note(host), 'the countdown is gone').toBeNull();
    expect(digitKeys(host).every((b) => !b.disabled)).toBe(true);
  });

  it('is an ordinary pad when there is no wait', async () => {
    const host = await mount(pad(null));
    expect(digitKeys(host).every((b) => !b.disabled)).toBe(true);
    expect(note(host)).toBeNull();
  });

  it('the countdown is one changing number: nothing animates (reduced motion needs no special case)', async () => {
    const host = await mount(pad(waitFromNow(5)));
    const el = note(host)!;
    expect(el.className).not.toMatch(/animate|transition|duration|pulse|spin/);
    expect(el.querySelector('*')).toBeNull();
  });

  it('the Employee ID + PIN pad passes the wait to its pad', async () => {
    const host = await mount(h(IdPinPad, { title: 'Clock in or out', idHint: 'Type your Employee ID.', pinHint: 'Now your PIN.', error: null, busy: false, onComplete: () => undefined, waitUntil: waitFromNow(5) }));
    expect(digitKeys(host).every((b) => b.disabled)).toBe(true);
    expect(note(host)?.textContent).toBe('Try again in 5 s');
  });
});

describe("the till's sign-in form waits after a wrong try", () => {
  const form = (waitSeconds: number) => h(TabletSignInForm, { next: '', label: 'Counter', waitSeconds });
  const fields = (host: HTMLElement) => ({
    id: host.querySelector('input[name="staffCode"]') as HTMLInputElement,
    pin: host.querySelector('input[name="pin"]') as HTMLInputElement,
    submit: host.querySelector('button[type="submit"]') as HTMLButtonElement,
  });

  it('is disabled for 5 seconds with a visible countdown, then opens again', async () => {
    // mutant: the form ignores the wait
    const host = await mount(form(5));
    let f = fields(host);
    expect(f.id.disabled && f.pin.disabled && f.submit.disabled).toBe(true);
    expect(note(host)?.textContent).toBe('Try again in 5 s');
    await tick(4000);
    expect(note(host)?.textContent).toBe('Try again in 1 s');
    await tick(1100);
    f = fields(host);
    expect(f.id.disabled || f.pin.disabled || f.submit.disabled).toBe(false);
    expect(note(host)).toBeNull();
  });

  it('is an ordinary form when no wait was named', async () => {
    const host = await mount(form(0));
    const f = fields(host);
    expect(f.id.disabled || f.pin.disabled || f.submit.disabled).toBe(false);
    expect(note(host)).toBeNull();
  });
});
