import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const jarState = vi.hoisted(() => ({
  values: new Map<string, string>(),
  setCalls: [] as { name: string; value: string; options: Record<string, unknown> }[],
  deleted: [] as string[],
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
    },
    delete: (name: string) => {
      jarState.deleted.push(name);
      jarState.values.delete(name);
    },
  }),
}));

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
} from '../src/lib/session';

describe('ERP __Host- production cookie prefix', () => {
  beforeEach(() => {
    jarState.values.clear();
    jarState.setCalls.length = 0;
    jarState.deleted.length = 0;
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
});
