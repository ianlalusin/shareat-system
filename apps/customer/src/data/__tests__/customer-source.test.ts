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

describe('T-731 feedback over the real layer', () => {
  it('posts the stars, note and name to /api/diner/feedback and returns the outcome; the ids are never sent [kills: ids in the body]', async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, outcome: { managerAlerted: false, googleReviewUrl: 'https://g.page/r/x' } }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const r = await createHttpCustomerData('').submitFeedback('sess', 'part', 5, 'Great', 'Ana');
    expect(r).toEqual({ ok: true, value: { managerAlerted: false, googleReviewUrl: 'https://g.page/r/x' } });
    expect(f.mock.calls[0]![0]).toBe('/api/diner/feedback');
    const body = JSON.parse((f.mock.calls[0]![1] as { body: string }).body) as Record<string, unknown>;
    expect(body).toEqual({ rating: 5, suggestion: 'Great', name: 'Ana' });
    vi.unstubAllGlobals();
  });

  it('a refusal comes back as the server sentence; the state reads the same route [kills: swallowed refusal]', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'You already sent feedback for this visit. Thank you!' }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, state: { sent: true, rating: 2, outcome: { managerAlerted: true, googleReviewUrl: null } } }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const d = createHttpCustomerData('');
    expect(await d.submitFeedback('s', 'p', 1, '')).toEqual({ ok: false, reason: 'You already sent feedback for this visit. Thank you!' });
    expect(await d.getFeedbackState('s', 'p')).toEqual({ ok: true, value: { sent: true, rating: 2, outcome: { managerAlerted: true, googleReviewUrl: null } } });
    expect(f.mock.calls[1]![0]).toBe('/api/diner/feedback');
    vi.unstubAllGlobals();
  });
});
