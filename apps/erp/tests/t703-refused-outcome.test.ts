import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRedirect, resetJar } from './helpers/flash-jar';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';

/** T-703 R2/R6 - an action that answers with an error banner is logged `refused`; one that answers ok stays `ok`. Harness as t384-flash-anchor. */
vi.mock('next/headers', async () => (await import('./helpers/flash-jar-core')).nextHeadersMock());
vi.mock('next/navigation', async () => (await import('./helpers/flash-jar-core')).nextNavigationMock());

type FlashMod = typeof import('../src/lib/flash');
let flash: FlashMod;

beforeAll(async () => {
  process.env = {
    ...process.env,
    DATABASE_URL: 'postgresql://postgres:pw@localhost:5435/shareat_dev',
    SESSION_SECRET: 'x'.repeat(48),
    APP_TIMEZONE: 'Asia/Manila',
  } as unknown as NodeJS.ProcessEnv;
  const specifier = '@/lib/flash';
  flash = (await import(/* @vite-ignore */ specifier)) as FlashMod;
}, 60_000);

beforeEach(() => resetJar());

describe('T-703 refused outcome', () => {
  it('an error banner marks the request refused', async () => {
    const p = newProbe('action', '/x', null, null);
    setSpeedResolver(() => p);
    await captureRedirect(() => flash.redirectWithFlash('/x', {}, { error: 'Not allowed.' }));
    expect(p.outcome).toBe('refused');
    setSpeedResolver(undefined);
  });

  it('an ok banner leaves it ok', async () => {
    const p = newProbe('action', '/x', null, null);
    setSpeedResolver(() => p);
    await captureRedirect(() => flash.redirectWithFlash('/x', {}, { ok: 'Saved.' }));
    expect(p.outcome).toBe('ok');
    setSpeedResolver(undefined);
  });
});
