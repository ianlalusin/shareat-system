// @vitest-environment happy-dom
/**
 * T-663 (POS masked errors) C-14 / C-15: the terminal form's own failure sentences.
 *   C-14 a verifyTerminalAction that THROWS must not leave the button on "Connecting…" (try/finally), and says the server failed, not "check the internet".
 *   C-15 a fault that is not a credential refusal must not read "Wrong email or password."
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock('@shareat/core/env', () => ({ publicEnv: () => ({}) }));
vi.mock('firebase/auth', () => ({ signInWithEmailAndPassword: vi.fn(async () => ({ user: { getIdToken: async () => 'tok' } })) }));
vi.mock('@/app/sign-in/firebase-client', () => ({ signInFirebase: () => ({ auth: {} }), prepareSignInPersistence: async () => undefined }));
vi.mock('@/app/sign-in/actions', () => ({ verifyTerminalAction: h.verify, signInWithTerminalPinAction: vi.fn() }));

import { TerminalSignInForm, firebaseSignInMessage } from '@/app/sign-in/TerminalSignInForm';
import { SERVER_FAILED_SENTENCE } from '@/lib/action-failure';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('C-14: the terminal button never sticks on Connecting', () => {
  it('a throwing verifyTerminalAction ends in the server sentence and a live button [kills: busy never cleared; internet blame]', async () => {
    h.verify.mockRejectedValue(new Error('boom'));
    await act(async () => root.render(createElement(TerminalSignInForm, { next: '/' })));
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const button = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(button.textContent).not.toContain('Connecting');
    expect(button.disabled).toBe(false);
    expect(host.textContent).toContain(SERVER_FAILED_SENTENCE);
    expect(host.textContent).not.toMatch(/internet/i);
  });
});

describe('C-15: only a credential refusal says wrong email or password', () => {
  it.each(['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'])('%s is the person\'s typing', (code) => {
    expect(firebaseSignInMessage({ code })).toBe('Wrong email or password.');
  });
  it.each(['auth/internal-error', 'auth/operation-not-allowed', 'auth/web-storage-unsupported', ''])('%s is NOT a wrong password', (code) => {
    const m = firebaseSignInMessage(code === '' ? new Error('x is not a function') : { code });
    expect(m).not.toMatch(/wrong email or password/i);
    expect(m).toMatch(/Couldn't sign in right now/);
    if (code !== '') expect(m).toContain(`(${code})`);
  });
  it('the email form says the same: three codes are "wrong", the rest are not; the log carries the code only, never the error (customData has the email)', async () => {
    const { firebaseSignInMessage: emailMessage } = await import('@/app/sign-in/EmailSignInForm');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const code of ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found']) expect(emailMessage({ code })).toBe('Wrong email or password.');
    expect(emailMessage({ code: 'auth/internal-error', customData: { email: 'a@b.c' } })).toBe("Couldn't sign in right now (auth/internal-error).");
    firebaseSignInMessage({ code: 'auth/internal-error', customData: { email: 'a@b.c' } });
    for (const call of log.mock.calls) expect(JSON.stringify(call)).not.toContain('a@b.c');
    log.mockRestore();
  });
  it('a disabled account has its own sentence', () => {
    expect(firebaseSignInMessage({ code: 'auth/user-disabled' })).toMatch(/disabled/i);
  });
});
