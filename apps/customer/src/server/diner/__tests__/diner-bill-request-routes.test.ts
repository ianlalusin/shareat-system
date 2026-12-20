import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-738 S3 - the diner's bill-request route (handler called with a Request; the domain and the transaction are stubbed: the rules are tested on PostgreSQL in
 * packages/domain/tests/integration/t738-s3-bill-request.test.ts). Pinned here: the session cookie is required, the action picks the domain call, the id reaches it untouched
 * (no table, no price from the phone), a refusal is its one plain sentence, an unknown action asks nothing.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const ask = vi.fn();
const cancel = vi.fn();
const loadBill = vi.fn();
const listService = vi.fn();
const callStaff = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return { ...real, submitDinerBillRequest: (...a: unknown[]) => ask(...a), cancelDinerBillRequest: (...a: unknown[]) => cancel(...a), loadDinerBill: (...a: unknown[]) => loadBill(...a), listDinerService: (...a: unknown[]) => listService(...a), submitDinerCall: (...a: unknown[]) => callStaff(...a) };
});

import { dinerOrderRefusal } from '@shareat/domain';
import { sessionSetCookie } from '@/server/diner/cookies';
import { BILL_READ_LIMIT, BILL_REQUEST_LIMIT, SERVICE_LIST_LIMIT, SERVICE_SEND_LIMIT, handleBill, handleBillRequest, handleServiceList, handleServiceSend } from '@/server/diner/service-handlers';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';
const REQ = '55555555-5555-4555-8555-555555555555';

const cookie = (): string => sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET, Math.floor(Date.now() / 1000)).split(';')[0]!;
const post = (body: unknown, o: { cookie?: string | null } = {}): Request =>
  new Request('http://x.test/api/diner/bill-request', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7', ...(o.cookie === null ? {} : { cookie: o.cookie ?? cookie() }) },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  ask.mockReset();
  cancel.mockReset();
});

describe('T-738 S3 bill-request route', () => {
  it('without the session cookie it is the "code has ended" sentence and asks nothing [kills: cookie not required]', async () => {
    const res = await handleBillRequest(post({ action: 'request', requestId: REQ }, { cookie: null }));
    expect(res.status).toBe(410);
    expect(ask).not.toHaveBeenCalled();
  });

  it('"request" passes only the id to the domain, with the table and phone from the cookie, and answers the stored request [kills: a table or price read from the phone]', async () => {
    ask.mockResolvedValue({ request: { id: REQ, kind: 'bill_request', status: 'open' }, replay: false, alreadyRequested: false });
    const res = await handleBillRequest(post({ action: 'request', requestId: REQ, sessionId: 'other-table', amount: '1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, request: { id: REQ, kind: 'bill_request', status: 'open' }, replay: false, alreadyRequested: false });
    expect(ask.mock.calls[0]![2]).toEqual({ requestId: REQ });
    expect(ask.mock.calls[0]![1]).toEqual({ orgId: ORG, sessionId: SESSION, participantId: 'p1', version: 1 });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('"cancel" calls the cancel, not the request [kills: the action ignored]', async () => {
    cancel.mockResolvedValue({ request: { id: REQ, status: 'cancelled' }, wrote: true });
    const res = await handleBillRequest(post({ action: 'cancel', requestId: REQ }));
    expect(await res.json()).toEqual({ ok: true, request: { id: REQ, status: 'cancelled' }, wrote: true });
    expect(cancel.mock.calls[0]![2]).toEqual({ requestId: REQ });
    expect(ask).not.toHaveBeenCalled();
  });

  it('an unknown action is a plain 422 and asks nothing; a refusal is its one sentence [kills: a catch-all action, leaked code]', async () => {
    expect((await handleBillRequest(post({ action: 'pay', requestId: REQ }))).status).toBe(422);
    expect(ask).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    cancel.mockRejectedValue(dinerOrderRefusal('This bill is already paid.', 'paid'));
    const res = await handleBillRequest(post({ action: 'cancel', requestId: REQ }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, error: 'This bill is already paid.' });
  });
});

describe('T-757 (S-13) per-phone limits on the table routes', () => {
  const as = (participantId: string): string => sessionSetCookie({ sessionId: SESSION, participantId, version: 1, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET, Math.floor(Date.now() / 1000)).split(';')[0]!;
  const get = (path: string, who: string): Request => new Request(`http://x.test/api/diner/${path}`, { method: 'GET', headers: { 'x-real-ip': '203.0.113.7', cookie: as(who) } });
  const sendPost = (who: string, body: unknown): Request => post(body, { cookie: as(who) });

  it('the 7th bill request or cancel in a minute from one phone is 429 and writes nothing; a tablemate is not refused [kills: no bill-request limit]', async () => {
    ask.mockResolvedValue({ request: { id: REQ }, replay: false, alreadyRequested: false });
    cancel.mockResolvedValue({ request: { id: REQ }, wrote: true });
    for (let i = 0; i < BILL_REQUEST_LIMIT; i++) expect((await handleBillRequest(sendPost('phone-a', { action: i % 2 === 0 ? 'request' : 'cancel', requestId: REQ }))).status).toBe(200);
    ask.mockClear();
    cancel.mockClear();
    const over = await handleBillRequest(sendPost('phone-a', { action: 'request', requestId: REQ }));
    expect(over.status).toBe(429);
    expect((await over.json()).error).toBe('Too many tries. Wait a few minutes, then try again.');
    expect((await handleBillRequest(sendPost('phone-a', { action: 'cancel', requestId: REQ }))).status).toBe(429);
    expect(ask).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect((await handleBillRequest(sendPost('phone-b', { action: 'request', requestId: REQ }))).status).toBe(200);
  });

  it('the bill read (30), the service send (10) and the service list (30) each stop one phone at its limit and not its tablemate [kills: any of the three limits]', async () => {
    loadBill.mockResolvedValue({});
    listService.mockResolvedValue({});
    callStaff.mockResolvedValue({ request: { id: REQ }, replay: false, alreadyCalled: false });
    const cases: Array<[string, number, (who: string) => Promise<Response>, () => void]> = [
      ['bill', BILL_READ_LIMIT, (who) => handleBill(get('bill', who)), () => loadBill.mockClear()],
      ['service-list', SERVICE_LIST_LIMIT, (who) => handleServiceList(get('service', who)), () => listService.mockClear()],
      ['service-send', SERVICE_SEND_LIMIT, (who) => handleServiceSend(sendPost(who, { kind: 'call_staff', requestId: REQ })), () => callStaff.mockClear()],
    ];
    for (const [name, limit, run, clear] of cases) {
      const who = `phone-${name}`;
      for (let i = 0; i < limit; i++) expect((await run(who)).status, `${name} #${i + 1}`).toBe(200);
      clear();
      for (const m of [loadBill, listService, callStaff]) m.mockClear();
      expect((await run(who)).status, `${name} over`).toBe(429);
      expect(loadBill).not.toHaveBeenCalled();
      expect(listService).not.toHaveBeenCalled();
      expect(callStaff).not.toHaveBeenCalled();
      expect((await run(`${who}-mate`)).status, `${name} tablemate`).toBe(200);
    }
  });
});
