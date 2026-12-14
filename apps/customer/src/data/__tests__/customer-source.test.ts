import { describe, expect, it, vi } from 'vitest';
import { chooseCustomerSource } from '../customer-source';
import { createHttpCustomerData, NOT_AVAILABLE_YET } from '../http-customer-data';

/** T-721 (DEF-1026): production never uses the fixture, and a screen with no real data says "Not available yet" instead of made-up prices. */
describe('T-721 production guard', () => {
  it('production always gets the real layer, whatever the env says [kills: fixture in production]', () => {
    expect(chooseCustomerSource({ NODE_ENV: 'production' })).toBe('http');
    expect(chooseCustomerSource({ NODE_ENV: 'production', NEXT_PUBLIC_DINER_LIVE: '0' })).toBe('http');
  });
  it('development keeps the fixture unless the live switch is on', () => {
    expect(chooseCustomerSource({ NODE_ENV: 'development' })).toBe('fixture');
    expect(chooseCustomerSource({ NODE_ENV: 'development', NEXT_PUBLIC_DINER_LIVE: '1' })).toBe('http');
  });
  it('the real layer returns no fixture data for menu, orders, bill: "Not available yet" [kills: made-up prices]', async () => {
    const d = createHttpCustomerData('');
    for (const r of [await d.getMenu('s'), await d.getOrders('s'), await d.getBill('s'), await d.placeOrder('s', [], 'r')]) expect(r).toEqual({ ok: false, reason: NOT_AVAILABLE_YET });
  });
  it('joinByPin posts the code to /api/diner/join-code and returns the server sentence on a refusal', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'This table is full. Ask your server.' }), { status: 409 }));
    vi.stubGlobal('fetch', f);
    const r = await createHttpCustomerData('').joinByPin('ABC234', 'dev');
    expect(r).toEqual({ ok: false, reason: 'This table is full. Ask your server.' });
    expect(f.mock.calls[0]![0]).toBe('/api/diner/join-code');
    vi.unstubAllGlobals();
  });
});
