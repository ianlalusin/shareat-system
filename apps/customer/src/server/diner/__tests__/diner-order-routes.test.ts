import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-723 - the diner order-request routes (handlers called with a Request; the domain and the transaction are stubbed: the rules are tested on PostgreSQL in
 * packages/domain/tests/integration/t723-diner-orders.test.ts). Pinned here: the session cookie is required, the body is read capped, the request id and lines reach the domain
 * untouched (no price is read from the phone), a refusal is one plain sentence with the right status, and nothing is cached.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const submit = vi.fn();
const list = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return { ...real, submitDinerRequest: (...a: unknown[]) => submit(...a), listDinerRequests: (...a: unknown[]) => list(...a) };
});

import { dinerOrderRefusal } from '@shareat/domain';
import { sessionSetCookie } from '@/server/diner/cookies';
import { handleRequestList, handleRequestSend } from '@/server/diner/order-handlers';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';
const REQ = '55555555-5555-4555-8555-555555555555';

const cookie = (): string => sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET, Math.floor(Date.now() / 1000)).split(';')[0]!;
const post = (body: unknown, o: { cookie?: string | null; raw?: string } = {}): Request =>
  new Request('http://x.test/api/diner/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7', ...(o.cookie === null ? {} : { cookie: o.cookie ?? cookie() }) },
    body: o.raw ?? JSON.stringify(body),
  });
const get = (): Request => new Request('http://x.test/api/diner/requests', { method: 'GET', headers: { 'x-real-ip': '203.0.113.7', cookie: cookie() } });

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  submit.mockReset();
  list.mockReset();
});

describe('T-723 request routes', () => {
  it('sending without the session cookie is the "code has ended" sentence and asks nothing [kills: cookie not required]', async () => {
    const res = await handleRequestSend(post({ requestId: REQ, kind: 'addon', lines: [] }, { cookie: null }));
    expect(res.status).toBe(410);
    expect(submit).not.toHaveBeenCalled();
  });

  it('passes the id, kind and lines to the domain as sent, and answers the stored request, uncached [kills: dropped idempotency key, cache]', async () => {
    submit.mockResolvedValue({ request: { id: REQ, status: 'pending' }, replay: false });
    const lines = [{ variantId: 'v1', qty: 2, optionValueIds: ['o1'] }];
    const res = await handleRequestSend(post({ requestId: REQ, kind: 'addon', lines }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, request: { id: REQ, status: 'pending' }, replay: false });
    expect(submit.mock.calls[0]![2]).toEqual({ requestId: REQ, kind: 'addon', lines });
    expect(submit.mock.calls[0]![1]).toEqual({ orgId: ORG, sessionId: SESSION, participantId: 'p1', version: 1 });
  });

  it('a body that is not an object is one plain sentence (422) and the domain is not called [kills: unparsed body reaching the domain]', async () => {
    const res = await handleRequestSend(post(null, { raw: '[1,2]' }));
    expect(res.status).toBe(422);
    expect(submit).not.toHaveBeenCalled();
  });

  it('T-738 S4: a refill cooldown refusal also carries the exact retryAfterMs; other refusals do not [kills: dropped field, field on every refusal]', async () => {
    submit.mockRejectedValueOnce(dinerOrderRefusal('Your next refill can be asked in 1 min.', 'cooldown', 41_250));
    const res = await handleRequestSend(post({ requestId: REQ, kind: 'refill', lines: [] }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: 'Your next refill can be asked in 1 min.', retryAfterMs: 41_250 });
    submit.mockRejectedValueOnce(dinerOrderRefusal('Rice is sold out.', 'sold out'));
    expect(await (await handleRequestSend(post({ requestId: REQ, kind: 'refill', lines: [] }))).json()).toEqual({ ok: false, error: 'Rice is sold out.' });
  });

  it('a refusal (for example a refill too soon) is its one sentence with status 422, no code [kills: leaking a machine code]', async () => {
    submit.mockRejectedValue(dinerOrderRefusal('Your next refill can be asked in 3 min.', 'cooldown'));
    const res = await handleRequestSend(post({ requestId: REQ, kind: 'refill', lines: [] }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: 'Your next refill can be asked in 3 min.' });
  });

  it('an unexpected fault is a 500 with the counter sentence and no detail [kills: error text to the diner]', async () => {
    submit.mockRejectedValue(new Error('relation "secret_table" does not exist'));
    const res = await handleRequestSend(post({ requestId: REQ, kind: 'addon', lines: [] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret_table/);
  });

  it('listing needs the cookie, answers only what the domain returned, uncached [kills: list without session]', async () => {
    list.mockResolvedValue([{ id: REQ, status: 'confirmed' }]);
    const res = await handleRequestList(get());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, requests: [{ id: REQ, status: 'confirmed' }] });
    const bare = new Request('http://x.test/api/diner/requests', { headers: { 'x-real-ip': '203.0.113.7' } });
    expect((await handleRequestList(bare)).status).toBe(410);
  });
});
