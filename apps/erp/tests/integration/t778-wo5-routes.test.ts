/**
 * T-778 WO-5 - the `/api/pos/online/*` doors called with real cookies: a signed-in person on a paired tablet. Only `next/headers` is mocked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ cookie: '' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      for (const part of state.cookie.split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return { name, value: part.slice(i + 1).trim() };
      }
      return undefined;
    },
    set: () => undefined,
    delete: () => undefined,
  }),
}));

import { POS_TABLET_COOKIE } from '@shareat/auth';
import { closeAll, pinSession } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { order, orderRow, pay, shop, type Shop } from '../../../../packages/domain/tests/integration/_fixtures/site-staff';
import { POST as accept } from '../../src/app/api/pos/online/accept/route';
import { POST as confirmPayment } from '../../src/app/api/pos/online/confirm-payment/route';
import { POST as handed } from '../../src/app/api/pos/online/handed/route';
import { GET as list } from '../../src/app/api/pos/online/list/route';
import { POST as out } from '../../src/app/api/pos/online/out-for-delivery/route';
import { POST as ready } from '../../src/app/api/pos/online/ready/route';
import { POST as reject } from '../../src/app/api/pos/online/reject/route';
import { POST as unconfirmPayment } from '../../src/app/api/pos/online/unconfirm-payment/route';

const SESSION_COOKIE = 'shareat_session';
let s: Shop;
let signedInCookie: string;
let kitchenCookie: string;
beforeAll(async () => {
  s = await shop();
  signedInCookie = `${SESSION_COOKIE}=${await pinSession(s.f, s.f.counterId)}; ${POS_TABLET_COOKIE}=${s.f.pairingToken}`;
  kitchenCookie = `${SESSION_COOKIE}=${await pinSession(s.f, s.f.kitchenId)}; ${POS_TABLET_COOKIE}=${s.f.pairingToken}`;
});
afterAll(closeAll);
beforeEach(() => {
  state.cookie = signedInCookie;
});

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://pos.test/api/pos/online', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });

describe('the online order doors', () => {
  it('confirm, take back, confirm, accept, ready, out, hand over and reject go through to the domain', async () => {
    const orderId = await order(s, { payMethod: 'wallet', delivery: true });
    const confirmBody = { orderId, reference: 'REF-9', tenderId: s.f.gcash, checkedApp: true };
    expect((await confirmPayment(request({ ...confirmBody, reference: 7 }))).status).toBe(409);
    expect(await answer(await confirmPayment(request(confirmBody)))).toEqual({ status: 200, body: { ok: true, wrote: true } });
    expect((await answer(await unconfirmPayment(request({ orderId, reason: 'Wrong one' })))).status).toBe(200);
    expect((await answer(await accept(request({ orderId })))).body).toMatchObject({ ok: false, error: 'Confirm the wallet payment first.' });
    await confirmPayment(request(confirmBody));
    expect(await answer(await accept(request({ orderId })))).toEqual({ status: 200, body: { ok: true, wrote: true, sessionId: orderId } });
    expect((await answer(await ready(request({ orderId })))).status).toBe(200);
    expect((await answer(await out(request({ orderId })))).status).toBe(200);
    expect(await answer(await handed(request({ orderId })))).toEqual({ status: 409, body: { ok: false, error: 'Ring the sale on the Pay screen first.' } });
    await pay(s, orderId);
    expect((await answer(await handed(request({ orderId })))).status).toBe(200);
    expect((await orderRow(orderId)).status).toBe('completed');

    const second = await order(s);
    expect((await answer(await reject(request({ orderId: second, reason: 'Out of rice' })))).status).toBe(200);
    expect((await orderRow(second)).status).toBe('rejected');
  });

  it('lists the open orders of the tablet\'s store', async () => {
    const orderId = await order(s);
    const res = await answer(await list());
    expect(res.status).toBe(200);
    expect((res.body.orders as { orderId: string }[]).map((o) => o.orderId)).toContain(orderId);
  });

  it('refuses no session, no tablet, no record_sale, another site, a wrong content type and a bad body', async () => {
    const orderId = await order(s);
    const body = { orderId };
    expect((await answer(await accept(request(body, { 'sec-fetch-site': 'cross-site' })))).status).toBe(403);
    expect((await answer(await accept(request(body, { 'content-type': 'text/plain' })))).status).toBe(415);
    expect((await answer(await accept(request('{')))).status).toBe(400);
    expect((await answer(await accept(request('null')))).status).toBe(400);
    expect((await answer(await accept(request({ orderId: 7 })))).status).toBe(400);
    expect((await answer(await accept(request({ orderId, pad: 'x'.repeat(5000) })))).status).toBe(413);
    state.cookie = `${POS_TABLET_COOKIE}=${s.f.pairingToken}`;
    expect((await answer(await accept(request(body)))).status).toBe(401);
    expect((await answer(await list())).status).toBe(401);
    state.cookie = `${SESSION_COOKIE}=${await pinSession(s.f, s.f.counterId)}`;
    expect((await answer(await accept(request(body)))).status).toBe(401);
    state.cookie = kitchenCookie;
    expect((await answer(await accept(request(body)))).status).toBe(403);
    expect((await answer(await list())).status).toBe(403);
    expect((await orderRow(orderId)).status).toBe('placed');
  });
});
