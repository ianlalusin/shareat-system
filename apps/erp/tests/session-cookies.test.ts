import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The real Next cookie serializer, so the test sees the exact Set-Cookie header a browser would get.
import { ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies';

const jarState = vi.hoisted(() => ({
  values: new Map<string, string>(),
  setCalls: [] as { name: string; value: string; options: Record<string, unknown> }[],
  deleted: [] as string[],
  headers: new Headers(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = jarState.values.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options: Record<string, unknown>) => {
      jarState.setCalls.push({ name, value, options });
      jarState.values.set(name, value);
      new ResponseCookies(jarState.headers).set(name, value, options);
    },
    delete: (arg: string | { name: string }) => {
      const name = typeof arg === 'string' ? arg : arg.name;
      jarState.deleted.push(name);
      jarState.values.delete(name);
      new ResponseCookies(jarState.headers).delete(arg as never);
    },
  }),
}));

// Production env validation would demand Firebase keys; the signature is not what this file tests.
vi.mock('@shareat/auth', async (orig) => ({ ...(await orig<typeof import('@shareat/auth')>()), signSetupIdentity: () => 'sig' }));

vi.mock('@/lib/flash', () => ({
  flashCookieName: () => 'shareat_flash',
}));

vi.mock('@/app/pos/_shell/constants', () => ({
  POS_PROMOTE_COOKIE: 'shareat_pos_promote',
}));

import {
  clearSessionCookie,
  readSessionToken,
  sessionCookieName,
  sessionCookieOptions,
  setSessionCookie,
  setupCookieName,
  setSetupIdentityCookie,
  clearSetupIdentityCookie,
} from '../src/lib/session';

describe('ERP __Host- production cookie prefix', () => {
  beforeEach(() => {
    jarState.values.clear();
    jarState.setCalls.length = 0;
    jarState.deleted.length = 0;
    jarState.headers = new Headers();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses __Host- prefix in production and unprefixed names in dev/test', () => {
    expect(sessionCookieName(true)).toBe('__Host-shareat_session');
    expect(sessionCookieName(false)).toBe('shareat_session');
    expect(setupCookieName(true)).toBe('__Host-shareat_setup');
    expect(setupCookieName(false)).toBe('shareat_setup');
  });

  it('satisfies RFC 6265bis __Host- cookie invariants in production', () => {
    const exp = new Date('2026-12-31T00:00:00Z');
    const opts = sessionCookieOptions(exp, true);
    expect(opts).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      path: '/',
      expires: exp,
    });
    expect('domain' in opts).toBe(false);
  });

  it('sets, reads without legacy fallback, and clears both names in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const exp = new Date('2026-12-31T00:00:00Z');

    // Legacy cookie alone must be ignored in production (no subdomain-injection fallback)
    jarState.values.set('shareat_session', 'legacy-tok');
    expect(await readSessionToken()).toBeNull();

    await setSessionCookie('prod-tok', exp);
    expect(jarState.setCalls).toEqual([
      {
        name: '__Host-shareat_session',
        value: 'prod-tok',
        options: {
          httpOnly: true,
          sameSite: 'lax',
          secure: true,
          path: '/',
          expires: exp,
        },
      },
    ]);
    expect(await readSessionToken()).toBe('prod-tok');

    await clearSessionCookie();
    expect(jarState.deleted).toEqual(['__Host-shareat_session', 'shareat_session', 'shareat_flash']);
  });

  // Browsers drop any Set-Cookie for a `__Host-` name without Secure + Path=/ (and with a Domain), so a plain delete never signs anyone out.
  const hostOnly = (line: string) => {
    expect(line).toMatch(/; Secure/);
    expect(line).toMatch(/; Path=\//);
    expect(line).not.toMatch(/Domain=/i);
  };
  const cookieLine = (name: string) => jarState.headers.getSetCookie().filter((l) => l.startsWith(`${name}=`));

  it('sign-in sets the production session and setup cookies as Secure; Path=/; no Domain', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await setSessionCookie('prod-tok', new Date('2026-12-31T00:00:00Z'));
    await setSetupIdentityCookie({ uid: 'u1', email: null, displayName: null });
    for (const name of ['__Host-shareat_session', '__Host-shareat_setup']) {
      const lines = cookieLine(name);
      expect(lines).toHaveLength(1);
      hostOnly(lines[0]!);
      expect(lines[0]).toMatch(/HttpOnly/);
    }
  });

  it('sign-out deletes the production session cookie with Secure; Path=/; epoch expiry', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await clearSessionCookie();
    const lines = cookieLine('__Host-shareat_session');
    expect(lines).toHaveLength(1);
    hostOnly(lines[0]!);
    expect(lines[0]).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  });

  it('clearing the setup identity deletes the production setup cookie with Secure; Path=/; epoch expiry', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await clearSetupIdentityCookie();
    const lines = cookieLine('__Host-shareat_setup');
    expect(lines).toHaveLength(1);
    hostOnly(lines[0]!);
    expect(lines[0]).toMatch(/Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
  });
});
