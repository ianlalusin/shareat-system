/** T-778 WO-4 - the site's checkout and session tokens, and the derived public order token. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

import { orderTokenHash, orderTokenOf, provenPhoneOf, signSessionToken, verifyCheckoutToken } from '../../src/site/checkout-token';

const SECRET = 'unit-test-secret-of-thirty-two-chars!';
const NOW = Date.now();
const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const signed = (body: string, secret = SECRET) => `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
const payload = (over: Record<string, unknown> = {}) => ({ dest: '+639171234567', channel: 'sms', iat: NOW, exp: NOW + 15 * 60_000, jti: 'j-1', ...over });
const token = (over: Record<string, unknown> = {}) => signed(b64(payload(over)));

describe('verifyCheckoutToken', () => {
  it('accepts the old format and compares the signature with timingSafeEqual', () => {
    vi.mocked(timingSafeEqual).mockClear();
    expect(verifyCheckoutToken(token(), SECRET, NOW)).toMatchObject({ jti: 'j-1', dest: '+639171234567', channel: 'sms', v2: false });
    expect(timingSafeEqual).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not a string', 42],
    ['one part', b64(payload())],
    ['three parts', `${token()}.extra`],
    ['another secret', signed(b64(payload()), 'another-secret-of-thirty-two-chars!!')],
    ['a short signature', token().slice(0, -2)],
    ['a changed body', `${b64(payload({ dest: '+639998887777' }))}.${token().split('.')[1]}`],
    ['a body that is not JSON', signed(b64('nope'))],
    ['a body that is null', signed(b64('null'))],
    ['no jti', token({ jti: undefined })],
    ['a blank jti', token({ jti: '  ' })],
    ['no dest', token({ dest: undefined })],
    ['no iat', token({ iat: undefined })],
    ['no exp', token({ exp: undefined })],
    ['an exp in the past', token({ exp: NOW - 1 })],
    ['a text exp', token({ exp: String(NOW + 60_000) })],
  ])('refuses %s', (_name, value) => {
    expect(verifyCheckoutToken(value, SECRET, NOW)).toBeNull();
  });
});

describe('provenPhoneOf', () => {
  const proven = (over: Record<string, unknown>) => provenPhoneOf(verifyCheckoutToken(token(over), SECRET, NOW)!);

  it('is the phone of an sms token made to live 15 minutes at most', () => {
    expect(proven({})).toBe('+639171234567');
  });
  it('allows a second of slack, the sender reading the clock twice', () => {
    expect(proven({ exp: NOW + 15 * 60_000 + 1000 })).toBe('+639171234567');
  });
  it('is nothing for a longer-lived sms token without v2, or v2 that is not exactly true', () => {
    expect(proven({ exp: NOW + 15 * 60_000 + 1001 })).toBeNull();
    expect(proven({ exp: NOW + 30 * 86_400_000 })).toBeNull();
    expect(proven({ exp: NOW + 30 * 86_400_000, v2: 'true' })).toBeNull();
  });
  it('is the phone of a v2 session token', () => {
    expect(proven({ exp: NOW + 30 * 86_400_000, v2: true })).toBe('+639171234567');
  });
  it('is nothing for an email token, whatever else it says', () => {
    expect(proven({ channel: 'email', dest: 'a@example.com' })).toBeNull();
    expect(proven({ channel: 'email', v2: true })).toBeNull();
  });
});

describe('tokens we sign', () => {
  it('a session token is the old format with v2, 30 days, a new jti each time', () => {
    const a = verifyCheckoutToken(signSessionToken('+639171234567', SECRET, NOW), SECRET, NOW)!;
    const b = verifyCheckoutToken(signSessionToken('+639171234567', SECRET, NOW), SECRET, NOW)!;
    expect(a).toMatchObject({ dest: '+639171234567', channel: 'sms', v2: true, iat: NOW, exp: NOW + 30 * 86_400_000 });
    expect(a.jti).not.toBe(b.jti);
  });

  it('the order token is HMAC-SHA256 of order:<jti>:<phone>, and only its SHA-256 hex is kept', () => {
    const raw = orderTokenOf('j-1', '+639171234567', SECRET);
    expect(raw).toBe(createHmac('sha256', SECRET).update('order:j-1:+639171234567').digest('base64url'));
    expect(orderTokenOf('j-1', '+639998887777', SECRET)).not.toBe(raw);
    expect(orderTokenHash(raw)).toBe(createHash('sha256').update(raw).digest('hex'));
  });
});
