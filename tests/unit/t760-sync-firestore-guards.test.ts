import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-760 S-19b / S-21a - the Firestore terminal driver, with stand-ins for the Firebase Admin SDK (the real Firebase is never called).
 * Revoking a terminal disables it AND revokes its refresh tokens; the Admin SDK is never used in production while an emulator host is set.
 */
const auth = vi.hoisted(() => ({
  updateUser: vi.fn(),
  revokeRefreshTokens: vi.fn(),
  verifyIdToken: vi.fn(),
  createCustomToken: vi.fn(),
}));
vi.mock('firebase-admin/app', () => ({ cert: (x: unknown) => x, getApps: () => [], initializeApp: () => ({ name: 'stand-in' }) }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => auth }));
vi.mock('firebase-admin/firestore', () => ({ FieldValue: {}, getFirestore: () => ({}) }));

const SA = JSON.stringify({ project_id: 'p', client_email: 'e@p.example', private_key: ['not', 'a', 'real', 'key'].join('-') });
const saved = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  for (const f of Object.values(auth)) f.mockReset();
  auth.updateUser.mockResolvedValue({});
  auth.revokeRefreshTokens.mockResolvedValue(undefined);
  delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  process.env.FIREBASE_SERVICE_ACCOUNT_KEY = SA;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY_FILE;
});
afterEach(() => {
  process.env = { ...saved };
});

const load = () => import('../../packages/sync-firestore/src/index');
const setEnv = (k: string, v: string) => ((process.env as Record<string, string>)[k] = v);

describe('T-760 S-19b revoking a terminal also revokes its refresh tokens', () => {
  it('disable() disables the user AND revokes the refresh tokens, in that order [kills: a disable that leaves refresh tokens alive]', async () => {
    const { createFirestoreTerminalDriver } = await load();
    await createFirestoreTerminalDriver().disable('uid-1');
    expect(auth.updateUser).toHaveBeenCalledWith('uid-1', { disabled: true });
    expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('uid-1');
    expect(auth.updateUser.mock.invocationCallOrder[0]!).toBeLessThan(auth.revokeRefreshTokens.mock.invocationCallOrder[0]!);
  });

  it('a terminal that never signed in (no auth user) is still a legitimate revoke [kills: a throw on user-not-found]', async () => {
    auth.updateUser.mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/user-not-found' }));
    const { createFirestoreTerminalDriver } = await load();
    await expect(createFirestoreTerminalDriver().disable('uid-2')).resolves.toBeUndefined();
  });

  it('any other failure is thrown, not swallowed', async () => {
    auth.updateUser.mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/internal-error' }));
    const { createFirestoreTerminalDriver } = await load();
    await expect(createFirestoreTerminalDriver().disable('uid-3')).rejects.toThrow();
  });
});

describe('T-760 S-21a an emulator host is refused in production', () => {
  it.each(['FIREBASE_AUTH_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST'])('production + %s: the Admin SDK is not used, and a token is not verified [kills: no guard]', async (host) => {
    setEnv('NODE_ENV', 'production');
    setEnv(host, 'localhost:9099');
    auth.verifyIdToken.mockResolvedValue({ deviceId: 'd', storeId: 's' });
    const { createFirestoreTerminalDriver, verifyTerminalIdToken } = await load();
    await expect(createFirestoreTerminalDriver().mintCustomToken({ firebaseUid: 'u', claims: {} } as never)).rejects.toThrow(/emulator/i);
    expect(await verifyTerminalIdToken('some-token')).toBeNull();
    expect(auth.verifyIdToken).not.toHaveBeenCalled();
  });

  it('production without an emulator host works as before; development with one is allowed', async () => {
    auth.verifyIdToken.mockResolvedValue({ deviceId: 'd', storeId: 's' });
    setEnv('NODE_ENV', 'production');
    expect(await (await load()).verifyTerminalIdToken('t')).toEqual({ deviceId: 'd', storeId: 's' });
    vi.resetModules();
    setEnv('NODE_ENV', 'development');
    setEnv('FIRESTORE_EMULATOR_HOST', 'localhost:8080');
    expect(await (await load()).verifyTerminalIdToken('t')).toEqual({ deviceId: 'd', storeId: 's' });
  });
});
