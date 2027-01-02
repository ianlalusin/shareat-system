import { afterEach, describe, expect, it } from 'vitest';
import { joinUrlFor } from '../src/diner/qr';

const SECRET = 'a'.repeat(40);
const PAYLOAD = { code: 'QX7M2K' };

describe('joinUrlFor scheme guard', () => {
  const saved = process.env.NODE_ENV;
  afterEach(() => {
    if (saved === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string | undefined>).NODE_ENV = saved;
  });

  it('allows http:// and https:// outside production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'test';
    expect(joinUrlFor(PAYLOAD, { secret: SECRET, baseUrl: 'http://localhost:3001' })).toMatch(/^http:\/\/localhost:3001\/join\?t=/);
    expect(joinUrlFor(PAYLOAD, { secret: SECRET, baseUrl: 'https://diner.shareat.net' })).toMatch(/^https:\/\/diner\.shareat\.net\/join\?t=/);
  });

  it('rejects http:// and allows https:// in production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(joinUrlFor(PAYLOAD, { secret: SECRET, baseUrl: 'http://diner.shareat.net' })).toBeNull();
    expect(joinUrlFor(PAYLOAD, { secret: SECRET, baseUrl: 'https://diner.shareat.net/' })).toMatch(/^https:\/\/diner\.shareat\.net\/join\?t=/);
  });
});
