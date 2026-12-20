/**
 * T-759 c — the login-invite driver only works against the sign-in project named in the server settings.
 * firebase-admin is mocked: nothing here reaches Google. The app's own project id is read from the app object.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const fakeApp = { name: 'shareat-sync', options: { projectId: 'demo-a' as string | undefined } };
  const auth = {
    createUser: vi.fn(async () => ({ uid: 'u1' })),
    generatePasswordResetLink: vi.fn(async () => 'https://stand-in.invalid/x'),
    getUser: vi.fn(async () => ({ uid: 'u1', email: 'a@example.com', metadata: { lastSignInTime: null, lastRefreshTime: null } })),
    deleteUser: vi.fn(async () => undefined),
  };
  const getAuth = vi.fn(() => auth);
  return { fakeApp, auth, getAuth };
});

vi.mock('firebase-admin/app', () => ({
  cert: vi.fn(),
  initializeApp: vi.fn(() => h.fakeApp),
  getApps: vi.fn(() => [h.fakeApp]),
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: h.getAuth }));

import { createLoginInviteDriver, InviteProjectNotAllowedError } from '../../src/index';

const SETTING = 'LOGIN_INVITE_FIREBASE_PROJECT_ID';
const saved = process.env[SETTING];

function setSetting(v: string | undefined): void {
  if (v === undefined) delete process.env[SETTING];
  else process.env[SETTING] = v;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.fakeApp.options.projectId = 'demo-a';
});
afterEach(() => {
  setSetting(saved);
});

const writing = {
  createUser: (d: ReturnType<typeof createLoginInviteDriver>) => d.createUser('a@example.com'),
  passwordLink: (d: ReturnType<typeof createLoginInviteDriver>) => d.passwordLink('a@example.com'),
  deleteUser: (d: ReturnType<typeof createLoginInviteDriver>) => d.deleteUser('u1'),
};
const reading = {
  hasSignedIn: (d: ReturnType<typeof createLoginInviteDriver>) => d.hasSignedIn('u1'),
  emailOf: (d: ReturnType<typeof createLoginInviteDriver>) => d.emailOf('u1'),
};
const all = { ...writing, ...reading };

describe('T-759 c — the invite driver refuses unless the app project matches the setting', () => {
  it('setting absent: every method rejects with the typed error and the auth SDK is never called', async () => {
    setSetting(undefined);
    const d = createLoginInviteDriver();
    for (const [name, call] of Object.entries(all)) {
      await expect(call(d), name).rejects.toBeInstanceOf(InviteProjectNotAllowedError);
      await expect(call(d), name).rejects.toMatchObject({ code: 'invite/project-not-allowed' });
    }
    expect(h.getAuth).not.toHaveBeenCalled();
  });

  it('setting blank: refused the same way', async () => {
    setSetting('  ');
    const d = createLoginInviteDriver();
    for (const call of Object.values(all)) await expect(call(d)).rejects.toBeInstanceOf(InviteProjectNotAllowedError);
    expect(h.getAuth).not.toHaveBeenCalled();
  });

  it('setting differs from the app project: every method rejects and the SDK is never called', async () => {
    setSetting('demo-b');
    const d = createLoginInviteDriver();
    for (const call of Object.values(all)) await expect(call(d)).rejects.toBeInstanceOf(InviteProjectNotAllowedError);
    expect(h.getAuth).not.toHaveBeenCalled();
  });

  it('setting present but the app has no project id: every method rejects and the SDK is never called', async () => {
    setSetting('demo-a');
    h.fakeApp.options.projectId = undefined;
    const d = createLoginInviteDriver();
    for (const call of Object.values(all)) await expect(call(d)).rejects.toBeInstanceOf(InviteProjectNotAllowedError);
    expect(h.getAuth).not.toHaveBeenCalled();
  });

  it('the compare is exact: a difference in letter case is refused', async () => {
    setSetting('Demo-A');
    const d = createLoginInviteDriver();
    for (const call of Object.values(all)) await expect(call(d)).rejects.toBeInstanceOf(InviteProjectNotAllowedError);
    expect(h.getAuth).not.toHaveBeenCalled();
  });

  it('setting equals the app project: each method reaches the SDK once', async () => {
    setSetting('demo-a');
    const d = createLoginInviteDriver();
    for (const [name, call] of Object.entries(all)) {
      h.getAuth.mockClear();
      await call(d);
      expect(h.getAuth, name).toHaveBeenCalledTimes(1);
    }
    expect(h.auth.createUser).toHaveBeenCalledTimes(1);
    expect(h.auth.generatePasswordResetLink).toHaveBeenCalledTimes(1);
    expect(h.auth.deleteUser).toHaveBeenCalledTimes(1);
    expect(h.auth.getUser).toHaveBeenCalledTimes(2);
  });

  it('no getAuth( in createLoginInviteDriver runs before the check: every one sits after an inviteApp() call in its own method', () => {
    const src = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8');
    const start = src.indexOf('export function createLoginInviteDriver()');
    const end = src.indexOf('// ----', start);
    const body = src.slice(start, end);
    const methods = body.split(/\n    async (?=\w+\()/).slice(1);
    expect(methods.map((m) => m.slice(0, m.indexOf('(')))).toEqual(['createUser', 'passwordLink', 'hasSignedIn', 'emailOf', 'deleteUser']);
    for (const m of methods) {
      const gate = m.indexOf('inviteApp()');
      const sdk = m.indexOf('getAuth(');
      expect(gate, m.slice(0, 30)).toBeGreaterThan(-1);
      expect(sdk, m.slice(0, 30)).toBeGreaterThan(gate);
    }
    expect(body.match(/getAuth\(/g)?.length).toBe(methods.length);
  });
});
