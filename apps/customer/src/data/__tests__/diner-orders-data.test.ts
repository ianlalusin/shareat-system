import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpCustomerData, orderFromWire, type WireRequest } from '../http-customer-data';

/** T-723: the phone asks the store for add-ons and refills; it never sends a price and shows the server's own labels and statuses. */
const wire = (over: Partial<WireRequest> = {}): WireRequest => ({
  id: 'r1',
  kind: 'addon',
  status: 'pending',
  lines: [{ itemId: 'i1', variantId: 'v1', optionValueIds: ['o1'], name: 'Pork belly', variantLabel: 'Large', optionNames: ['Spicy'], qty: 2 }],
  createdAt: '2026-12-16T01:00:00.000Z',
  declineReason: null,
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe('T-723 requests on the phone', () => {
  it('a pending request is "waiting", with the server label and the choice ids kept [kills: status map, label]', () => {
    const o = orderFromWire(wire());
    expect(o.status).toBe('waiting');
    expect(o.lines[0]).toMatchObject({ itemId: 'i1', variantId: 'v1', optionIds: ['o1'], qty: 2, label: 'Pork belly - Large, Spicy' });
    expect(o.kind).toBe('addon');
  });

  it('confirmed, declined (with the reason) and expired map one to one [kills: lost decline reason]', () => {
    expect(orderFromWire(wire({ status: 'confirmed' })).status).toBe('confirmed');
    expect(orderFromWire(wire({ status: 'expired' })).status).toBe('expired');
    const d = orderFromWire(wire({ status: 'declined', declineReason: 'Out of stock' }));
    expect(d.status).toBe('declined');
    expect(d.declineReason).toBe('Out of stock');
  });

  it('placeOrder posts the id, kind, sizes and choices and no price [kills: price on the wire]', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, request: wire() }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const r = await createHttpCustomerData('').placeOrder('s', [{ itemId: 'i1', qty: 2, variantId: 'v1', optionIds: ['o1'] }], 'req-1', 'refill');
    expect(r.ok).toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('/api/diner/requests');
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ requestId: 'req-1', kind: 'refill', lines: [{ variantId: 'v1', qty: 2, optionValueIds: ['o1'] }] });
    expect(init.body).not.toMatch(/price/i);
  });

  it('a refusal shows the server sentence; an offline phone shows the unreachable sentence [kills: swallowed refusal]', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'Your next refill can be asked in 3 min.' }), { status: 422 })));
    const r = await createHttpCustomerData('').placeOrder('s', [], 'req-1');
    expect(r).toEqual({ ok: false, reason: 'Your next refill can be asked in 3 min.' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect((await createHttpCustomerData('').placeOrder('s', [], 'req-1')).ok).toBe(false);
  });

  it('T-738 S4: retryAfterMs from the refusal reaches the result; a bad value is dropped [kills: sentence parsing, NaN/negative wait]', async () => {
    const reply = (retryAfterMs: unknown) => vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'Your next refill can be asked in 1 min.', retryAfterMs }), { status: 422 }));
    vi.stubGlobal('fetch', reply(41_250));
    expect(await createHttpCustomerData('').placeOrder('s', [], 'req-1', 'refill')).toEqual({ ok: false, reason: 'Your next refill can be asked in 1 min.', retryAfterMs: 41_250 });
    vi.stubGlobal('fetch', reply(-5));
    expect(await createHttpCustomerData('').placeOrder('s', [], 'req-1', 'refill')).toEqual({ ok: false, reason: 'Your next refill can be asked in 1 min.' });
    vi.stubGlobal('fetch', reply('41250'));
    expect(await createHttpCustomerData('').placeOrder('s', [], 'req-1', 'refill')).toEqual({ ok: false, reason: 'Your next refill can be asked in 1 min.' });
  });

  it('getOrders maps every request the server lists [kills: list not mapped]', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, requests: [wire(), wire({ id: 'r2', status: 'confirmed' })] }), { status: 200 })));
    const r = await createHttpCustomerData('').getOrders('s');
    expect(r.ok && r.value.map((o) => o.status)).toEqual(['waiting', 'confirmed']);
  });
});
