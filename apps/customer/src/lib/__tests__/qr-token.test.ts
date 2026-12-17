import { describe, expect, it } from 'vitest';
import { tokenFromScan } from '../qr-token';

/** T-738 rule 5: what "Scan QR" does with what the camera read. */
describe('tokenFromScan', () => {
  it('takes the t value from a table link [kills: the whole link sent as the token]', () => {
    expect(tokenFromScan('https://order.shareat.net/join?t=abc123')).toBe('abc123');
    expect(tokenFromScan('  http://localhost:9010/join?x=1&t=demo-qr-lipa-1  ')).toBe('demo-qr-lipa-1');
  });
  it('accepts a bare token', () => {
    expect(tokenFromScan('demo-qr-lipa-1')).toBe('demo-qr-lipa-1');
  });
  it('refuses a link with no token, empty text, junk and very long text [kills: joining on garbage]', () => {
    expect(tokenFromScan('https://example.com/join')).toBeNull();
    expect(tokenFromScan('https://example.com/join?t=')).toBeNull();
    expect(tokenFromScan('   ')).toBeNull();
    expect(tokenFromScan('hello world!')).toBeNull();
    expect(tokenFromScan('x'.repeat(501))).toBeNull();
    expect(tokenFromScan('https://')).toBeNull();
  });
});
