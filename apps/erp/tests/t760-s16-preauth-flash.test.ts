import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRedirect, resetJar } from './helpers/flash-jar';

/**
 * T-760 S-16 - sign-in and set-up no longer show text taken from the address bar. A crafted `?error=` shows nothing; a real refusal travels in the signed flash cookie and still shows; the
 * sign-in `next` path survives the round trip (and a bad one is dropped). Each case names the mutant it kills.
 */
vi.mock('next/headers', async () => (await import('./helpers/flash-jar-core')).nextHeadersMock());
vi.mock('next/navigation', async () => (await import('./helpers/flash-jar-core')).nextNavigationMock());
vi.mock('@shareat/core/logger', () => {
  const l = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: undefined as unknown };
  l.child = () => l;
  return { logger: l, childLogger: () => l };
});

type Flash = typeof import('../src/lib/flash');
let flash: Flash;
beforeAll(async () => {
  process.env = { ...process.env, DATABASE_URL: 'postgresql://postgres:pw@localhost:5435/shareat_dev', SESSION_SECRET: 'x'.repeat(48), APP_TIMEZONE: 'Asia/Manila' } as unknown as NodeJS.ProcessEnv;
  flash = await import('@/lib/flash');
}, 60_000);
beforeEach(() => resetJar());

describe('T-760 S-16 the address cannot paint a banner', () => {
  it('a crafted ?error= (and ?ok=, ?warning=) is dropped by withFlash [kills: raw searchParams passed to the banner]', async () => {
    const sp = await flash.withFlash(Promise.resolve({ error: 'Call 555-0100 now', ok: 'x', warning: 'y', next: '/pos' }));
    expect(sp.error).toBeUndefined();
    expect(sp.ok).toBeUndefined();
    expect(sp.warning).toBeUndefined();
    expect(sp.next).toBe('/pos');
  });

  it('a real refusal written by the action shows on the page, and the next path survives [kills: a refusal that vanishes, a lost next]', async () => {
    const signal = await captureRedirect(() => flash.redirectWithFlash('/sign-in', { next: '/pos?table=4' } as never, { error: 'That PIN is not right.' }));
    const u = new URL(signal.url, 'http://x.test');
    expect(u.pathname).toBe('/sign-in');
    expect(u.search).not.toContain('PIN'); // no sentence in the address
    expect(u.searchParams.get('next')).toBe('/pos?table=4');
    const sp = await flash.withFlash(Promise.resolve(Object.fromEntries(u.searchParams)));
    expect(sp.error).toBe('That PIN is not right.');
    expect(sp.next).toBe('/pos?table=4');
  });

  it('a next that is not a same-app path is dropped, never carried [kills: an open redirect through the nav key]', async () => {
    for (const bad of ['//evil.example', `/${String.fromCharCode(92)}evil.example`,'https://evil.example', '/ok\r\n/x', '']) {
      resetJar();
      const signal = await captureRedirect(() => flash.redirectWithFlash('/sign-in', { next: bad } as never, { error: 'No.' }));
      expect(new URL(signal.url, 'http://x.test').searchParams.get('next')).toBeNull();
    }
  });

  it('the ?why= word is a closed set [kills: free text in the why key]', async () => {
    const good = await captureRedirect(() => flash.redirectWithFlash('/sign-in', { why: 'setup-closed' } as never));
    expect(new URL(good.url, 'http://x.test').searchParams.get('why')).toBe('setup-closed');
    const bad = await captureRedirect(() => flash.redirectWithFlash('/sign-in', { why: 'Call 555-0100' } as never));
    expect(new URL(bad.url, 'http://x.test').searchParams.get('why')).toBeNull();
  });
});

describe('T-760 S-16 the pages and writers are wired to the flash', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '..', 'src', p), 'utf8');
  it('both pages read their params through withFlash and never hand raw params to the banner [kills: a revert to raw searchParams]', () => {
    const signIn = src('app/sign-in/page.tsx');
    const setup = src('app/setup/page.tsx');
    for (const page of [signIn, setup]) {
      expect(page).toMatch(/await withFlash\(searchParams\)/);
      expect(page).not.toMatch(/=\s*await searchParams;/);
    }
    expect(signIn).toMatch(/FlashBanner (full )?flash=\{banner\}/);
  });
  it('no writer puts an error sentence in the address [kills: ?error= written again]', () => {
    for (const f of ['app/sign-in/actions.ts', 'app/sign-in/page.tsx', 'app/setup/actions.ts', 'app/setup/lib.ts', 'app/setup/page.tsx']) {
      expect(src(f).replace(/^\s*(\*|\/\/).*$/gm, '')).not.toMatch(/\?error=/);
    }
  });
});
