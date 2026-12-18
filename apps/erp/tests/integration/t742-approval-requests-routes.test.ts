import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-742 - the remote-approval doors, called as routes would be (a real Request with real cookies), the t534 pattern.
 *   POST /api/pos/approval-requests  { kind, input }          tablet cookie AND person session (record_sale); the store is the pairing's
 *   GET  /api/pos/approval-requests?kind=&requestId=          what the till polls
 *   POST /api/pos/refunds            { ..., remote: true }    completes an approved refund (no PIN)
 *   POST /api/pos/deposits           { action: 'close', ..., remote: true }
 * 200 { ok, ... }; 409 with a refusal sentence; 401 no session / no tablet; 403 no record_sale; 415 not JSON; 400 a body that is not the shape.
 */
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
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called - the routes must return their own responses');
  },
}));

import { POS_TABLET_COOKIE } from '@shareat/auth';
import { decidePostSaleApproval } from '../../../../packages/domain/src/pos';
import { APPROVAL_NONE } from '../../../../packages/domain/src/pos/tender-correction';
import { pinSession } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { asOrg, closeAll, manila, D1, porkSale, sql, uuid, world } from '../../../../packages/domain/tests/integration/_fixtures/t531-day-close';

afterAll(closeAll);
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(() => {
  state.cookie = '';
});

const SESSION_COOKIE = 'shareat_session';

async function call(route: string, method: 'GET' | 'POST', o: { cookies?: Record<string, string | undefined>; body?: unknown; query?: string; contentType?: string | null } = {}): Promise<Response> {
  const mod = (await import(/* @vite-ignore */ `../../src/app/api/pos/${route}/route`)) as { POST: (r: Request) => Promise<Response>; GET: (r: Request) => Promise<Response> };
  const cookie = Object.entries(o.cookies ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join('; ');
  state.cookie = cookie;
  const headers: Record<string, string> = { ...(cookie ? { cookie } : {}) };
  if (method === 'POST' && o.contentType !== null) headers['content-type'] = o.contentType ?? 'application/json';
  const req = new Request(`http://localhost:9008/api/pos/${route}${o.query ?? ''}`, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
  return method === 'GET' ? mod.GET(req) : mod.POST(req);
}

async function setup() {
  const w = await world('live');
  const sale = await porkSale(w, manila(D1, '12:00')); // pork x1 = 250.00 cash
  const [pay] = await sql<{ id: string }[]>`select id from pos_sales_receipt_payments where receipt_id = ${sale.receiptId}`;
  const [line] = await sql<{ id: string }[]>`select id from pos_sales_receipt_lines where receipt_id = ${sale.receiptId}`;
  const tokens = { counter: await pinSession(w, w.counterId), kitchen: await pinSession(w, w.kitchenId), manager: await pinSession(w, w.managerId) };
  const as = (t: string) => ({ [POS_TABLET_COOKIE]: w.pairingToken, [SESSION_COOKIE]: t });
  return { w, receiptId: sale.receiptId, paymentId: pay!.id, lineId: line!.id, counter: as(tokens.counter), kitchen: as(tokens.kitchen), manager: as(tokens.manager) };
}
type S = Awaited<ReturnType<typeof setup>>;
const requestsOf = (orgId: string) => sql<{ id: string; store_id: string; status: string; kind: string }[]>`select id, store_id, status, kind from pos_approval_requests where org_id = ${orgId}`;
const refundBody = (s: S, requestId: string, over: Record<string, unknown> = {}) => ({
  requestId, receiptId: s.receiptId, lines: [{ receiptLineId: s.lineId, qty: 1 }], payments: [{ paymentId: s.paymentId, amount: '250.00' }], reason: 'Customer returned it', ...over,
});
const decide = (s: S, id: string, decision: 'approve' | 'decline') => asOrg(s.w.orgId, (tx) => decidePostSaleApproval(tx, s.w.manager, { storeId: s.w.storeId, id, decision, ...(decision === 'decline' ? { reason: 'Not today' } : {}) }));

describe('POST /api/pos/approval-requests', () => {
  it('200 for a cashier: a pending row at the PAIRING\'s store (a store in the body is ignored); the same document again is wrote:false [kills: store taken from the body; a second row]', async () => {
    const s = await setup();
    const requestId = uuid();
    const res = await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', storeId: s.w.store2Id, input: refundBody(s, requestId) } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    const j = (await res.json()) as { ok: boolean; wrote: boolean; id: string; status: string };
    expect(j).toMatchObject({ ok: true, wrote: true, status: 'pending' });
    expect(await requestsOf(s.w.orgId)).toEqual([{ id: j.id, store_id: s.w.storeId, status: 'pending', kind: 'refund' }]);
    const again = (await (await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, requestId) } })).json()) as typeof j;
    expect(again).toMatchObject({ ok: true, wrote: false, id: j.id });
    expect(await requestsOf(s.w.orgId)).toHaveLength(1);
  });

  it('401 with no session and with no tablet; 403 for a person without record_sale; nothing written [kills: pairing not required]', async () => {
    const s = await setup();
    const b = { kind: 'refund', input: refundBody(s, uuid()) };
    expect((await call('approval-requests', 'POST', { cookies: { [POS_TABLET_COOKIE]: s.w.pairingToken }, body: b })).status).toBe(401);
    expect((await call('approval-requests', 'POST', { cookies: { [SESSION_COOKIE]: s.manager[SESSION_COOKIE] }, body: b })).status).toBe(401);
    expect((await call('approval-requests', 'POST', { cookies: s.kitchen, body: b })).status).toBe(403);
    expect(await requestsOf(s.w.orgId)).toHaveLength(0);
  });

  it('415 when it is not JSON; 400 for a body of the wrong shape; 409 with a sentence for a refund that cannot be made [kills: no shape check]', async () => {
    const s = await setup();
    expect((await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, uuid()) }, contentType: 'text/plain' })).status).toBe(415);
    expect((await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'nope', input: {} } })).status).toBe(400);
    expect((await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund' } })).status).toBe(400);
    expect((await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, uuid(), { lines: 'x' }) } })).status).toBe(400);
    expect((await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'deposit_keep', input: { reservationId: uuid() } } })).status).toBe(400);
    const gone = await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, uuid(), { receiptId: uuid() }) } });
    expect(gone.status).toBe(409);
    expect(await requestsOf(s.w.orgId)).toHaveLength(0);
  });
});

describe('GET /api/pos/approval-requests and completing through the refunds door', () => {
  it('the till polls pending -> approved, completes with remote:true and no PIN (200, approved by the manager), and a second completion is the replay [kills: remote not read by the refunds route]', async () => {
    const s = await setup();
    const requestId = uuid();
    const asked = (await (await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, requestId) } })).json()) as { id: string };
    const poll = async () => (await (await call('approval-requests', 'GET', { cookies: s.counter, query: `?kind=refund&requestId=${requestId}` })).json()) as { ok: boolean; status: string; declineReason: string | null };
    expect(await poll()).toEqual({ ok: true, status: 'pending', declineReason: null });
    // not approved yet: the refund is refused in words and writes nothing
    const early = await call('refunds', 'POST', { cookies: s.counter, body: { ...refundBody(s, requestId), remote: true } });
    expect(early.status).toBe(409);
    await decide(s, asked.id, 'approve');
    expect((await poll()).status).toBe('approved');
    const done = await call('refunds', 'POST', { cookies: s.counter, body: { ...refundBody(s, requestId), remote: true } });
    expect(done.status).toBe(200);
    expect(((await done.json()) as { wrote: boolean; total: string })).toMatchObject({ wrote: true, total: '250.00' });
    const [row] = await sql<{ approved_by: string; recorded_by: string }[]>`select approved_by, recorded_by from pos_refunds where org_id = ${s.w.orgId}`;
    expect(row).toEqual({ approved_by: s.w.managerId, recorded_by: s.w.counterId });
    expect((await poll()).status).toBe('used');
    const replay = await call('refunds', 'POST', { cookies: s.counter, body: { ...refundBody(s, requestId), remote: true } });
    expect(((await replay.json()) as { wrote: boolean }).wrote).toBe(false);
  });

  it('remote:true with no request at all is 409 with the sentence; a declined request shows its reason to the poll [kills: remote as a free pass]', async () => {
    const s = await setup();
    const none = await call('refunds', 'POST', { cookies: s.counter, body: { ...refundBody(s, uuid()), remote: true } });
    expect(none.status).toBe(409);
    expect(((await none.json()) as { error: string }).error).toBe(APPROVAL_NONE);
    const requestId = uuid();
    const asked = (await (await call('approval-requests', 'POST', { cookies: s.counter, body: { kind: 'refund', input: refundBody(s, requestId) } })).json()) as { id: string };
    await decide(s, asked.id, 'decline');
    const polled = (await (await call('approval-requests', 'GET', { cookies: s.counter, query: `?kind=refund&requestId=${requestId}` })).json()) as { status: string; declineReason: string };
    expect(polled).toMatchObject({ status: 'declined', declineReason: 'Not today' });
    expect((await call('approval-requests', 'GET', { cookies: s.counter, query: '?kind=refund' })).status).toBe(400);
    expect((await call('approval-requests', 'GET', { cookies: { [POS_TABLET_COOKIE]: s.w.pairingToken }, query: `?kind=refund&requestId=${requestId}` })).status).toBe(401);
  });
});
