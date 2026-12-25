import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { config, proxy } from '../src/proxy';
import { KIOSK_HEADER } from '../src/components/shell/kiosk';
import { stockroomCookieName } from '../src/lib/session';

/** T-785 S3: a browser holding a stockroom sign-in is sent back to /stockroom from everywhere else. */
const call = (path: string, o: { cookie?: string; method?: string } = {}) =>
  proxy(new NextRequest(`https://erp.example${path}`, { method: o.method ?? 'GET', headers: o.cookie ? { cookie: `${o.cookie}=abc` } : {} }));

describe('proxy.ts on a stockroom phone', () => {
  for (const cookie of [stockroomCookieName(true), stockroomCookieName(false)]) {
    it(`${cookie}: every other page goes back to /stockroom`, () => {
      for (const path of ['/', '/dashboard', '/sign-in', '/pos', '/clock', '/inventory/deliveries?tab=waiting', '/settings/tablets', '/stockroom-other']) {
        const res = call(path, { cookie });
        expect(res.status, path).toBe(307);
        expect(res.headers.get('location'), path).toBe('https://erp.example/stockroom');
      }
    });

    it(`${cookie}: a server action or any write to another address is refused`, () => {
      expect(call('/dashboard', { cookie, method: 'POST' }).status).toBe(403);
      expect(call('/sign-in', { cookie, method: 'POST' }).status).toBe(403);
    });

    it(`${cookie}: /stockroom itself passes, with no ERP chrome`, () => {
      for (const method of ['GET', 'POST']) {
        const res = call('/stockroom', { cookie, method });
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
        expect(res.headers.get(`x-middleware-request-${KIOSK_HEADER}`)).toBe('1');
      }
    });
  }

  it('without that cookie nothing changes: /pos and /clock are tagged, nothing is redirected', () => {
    for (const path of ['/pos', '/clock/x', '/stockroom']) expect(call(path).headers.get(`x-middleware-request-${KIOSK_HEADER}`)).toBe('1');
    expect(call('/dashboard').status).toBe(200);
    expect(call('/dashboard').headers.get(`x-middleware-request-${KIOSK_HEADER}`)).toBeNull();
  });

  it('runs on other addresses only when that cookie is present, so no other request passes through it', () => {
    const wide = config.matcher.filter((m) => typeof m !== 'string');
    expect(wide.map((m) => (m as { has: { type: string; key: string }[] }).has)).toEqual([
      [{ type: 'cookie', key: stockroomCookieName(true) }],
      [{ type: 'cookie', key: stockroomCookieName(false) }],
    ]);
  });
});
