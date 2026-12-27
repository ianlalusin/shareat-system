/** T-778 WO-7a - the calls to the online doors: one fresh request id a tap, the server's words verbatim, one list request at a time. */
import { describe, expect, it, vi } from 'vitest';
import { createOnlinePoller, fetchOnlineList, sendOnline, ONLINE_DROPPED } from './actions';
import { ONLINE_NOT_LOADED } from './online-state';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetchOf = (f: (url: string, init?: RequestInit) => Promise<Response>) => f as unknown as typeof fetch;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('a write', () => {
  it('posts JSON to its door with a new request id each tap', async () => {
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const f = fetchOf(async (url, init) => {
      seen.push({ url, body: JSON.parse(String(init!.body)) as Record<string, unknown> });
      return reply(200, { ok: true });
    });
    await sendOnline('takeBack', { orderId: 'o1', reason: 'Wrong one' }, f);
    await sendOnline('takeBack', { orderId: 'o1', reason: 'Wrong one' }, f);
    expect(seen.map((s) => s.url)).toEqual(['/api/pos/online/unconfirm-payment', '/api/pos/online/unconfirm-payment']);
    expect(seen[0]!.body).toMatchObject({ orderId: 'o1', reason: 'Wrong one' });
    expect(seen[0]!.body.requestId).not.toBe(seen[1]!.body.requestId);
  });
  it("shows the server's refusal word for word", async () => {
    const sentence = 'Send the money back in the wallet app, take the payment back here, then cancel.';
    const r = await sendOnline('cancel', { orderId: 'o1' }, fetchOf(async () => reply(409, { ok: false, error: sentence })));
    expect(r).toEqual({ ok: false, error: sentence });
  });
  it('says the connection dropped when nothing came back', async () => {
    const r = await sendOnline('accept', { orderId: 'o1' }, fetchOf(async () => { throw new TypeError('Failed to fetch'); }));
    expect(r).toEqual({ ok: false, error: ONLINE_DROPPED });
  });
});

describe('the list poll', () => {
  it('reads the list, or says why not', async () => {
    expect(await fetchOnlineList(fetchOf(async () => reply(200, { ok: true, orders: [] })))).toEqual({ ok: true, orders: [] });
    expect(await fetchOnlineList(fetchOf(async () => reply(401, { ok: false, error: 'Sign in to see online orders.' })))).toEqual({ ok: false, error: 'Sign in to see online orders.' });
    expect(await fetchOnlineList(fetchOf(async () => new Response('<html>', { status: 502 })))).toEqual({ ok: false, error: ONLINE_NOT_LOADED });
  });
  it('asks nothing while it may not run (offline, hidden)', async () => {
    const list = vi.fn(async () => ({ ok: true as const, orders: [] }));
    let may = false;
    const poller = createOnlinePoller({ list, apply: () => undefined, canRun: () => may });
    await poller.poll();
    expect(list).not.toHaveBeenCalled();
    may = true;
    await poller.poll();
    expect(list).toHaveBeenCalledTimes(1);
  });
  it('keeps one request at a time and runs once more for a call made meanwhile', async () => {
    const release: (() => void)[] = [];
    const list = vi.fn(() => new Promise<{ ok: true; orders: [] }>((r) => release.push(() => r({ ok: true, orders: [] }))));
    const poller = createOnlinePoller({ list, apply: () => undefined, canRun: () => true });
    void poller.poll();
    void poller.poll();
    void poller.poll();
    expect(list).toHaveBeenCalledTimes(1);
    release[0]!();
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
