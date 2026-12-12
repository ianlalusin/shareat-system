import { describe, expect, it, vi } from 'vitest';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';

/** T-703 audit 7 - the sign-in redirect in requireSession marks the request `refused`. */
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => ({ get: () => null }) }));
vi.mock('next/server', () => ({ after: () => undefined }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));

describe('T-703 sign-in redirect', () => {
  it('no session: redirects to sign-in and the probe says refused', async () => {
    process.env = { ...process.env, DATABASE_URL: 'postgresql://postgres:pw@localhost:5435/shareat_dev', SESSION_SECRET: 'x'.repeat(48), APP_TIMEZONE: 'Asia/Manila' } as unknown as NodeJS.ProcessEnv;
    const p = newProbe('page', '/x', null, null);
    const { requireSession } = await import('../src/lib/session');
    setSpeedResolver(() => p); // after the import: lib/speed registers its own resolver at load
    await expect(requireSession('/x')).rejects.toThrow('REDIRECT /sign-in?next=%2Fx');
    expect(p.outcome).toBe('refused');
    setSpeedResolver(undefined);
  });
});
