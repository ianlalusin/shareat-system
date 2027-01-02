import qrcode from 'qrcode-generator';
import { describe, expect, it } from 'vitest';
import { joinUrlFor, signJoinToken, verifyJoinToken } from '../src/diner/qr';
import { DINER_CODE_ALPHABET } from '../src/diner/constants';

/** T-805 slice 5 - the short join link: the table's code and 8 characters of signature, 14 characters in all, so the QR is small and reads fast. */
const SECRET = 'a-secret-that-is-at-least-thirty-two-characters-long';
const CODE = 'QX7M2K';
const ALPHA = new Set(DINER_CODE_ALPHABET);
const modulesOf = (text: string): number => {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.getModuleCount();
};

describe('the join token', () => {
  const token = signJoinToken(CODE, SECRET);

  it('is the code and 8 more characters of the code alphabet, and verifies back to the code', () => {
    expect(token).toHaveLength(14);
    expect(token.startsWith(CODE)).toBe(true);
    expect([...token].every((c) => ALPHA.has(c))).toBe(true);
    expect(verifyJoinToken(token, SECRET)).toBe(CODE);
  });

  it('every one-character change is refused [kills: a signature not checked in full, or a code not signed]', () => {
    for (let i = 0; i < token.length; i++) {
      for (const c of DINER_CODE_ALPHABET) {
        if (c === token[i]) continue;
        expect(verifyJoinToken(token.slice(0, i) + c + token.slice(i + 1), SECRET), `${i} ${c}`).toBeNull();
      }
    }
  });

  it('a wrong length, lower case, the old long format, another secret, a short secret and a non-string are refused, never thrown', () => {
    const old = `${Buffer.from(JSON.stringify({ s: 'x', i: 'y', v: 1, e: 1 })).toString('base64url')}.AAAAAAAAAAAAAAAAAAAAAA`;
    for (const bad of [token.slice(0, 13), `${token}A`, '', token.toLowerCase(), old, ` ${token.slice(1)}`, 'é'.repeat(14), null, undefined, 14, {}]) expect(verifyJoinToken(bad, SECRET)).toBeNull();
    expect(verifyJoinToken(token, 'another-secret-another-secret-another-secret')).toBeNull();
    expect(verifyJoinToken(signJoinToken(CODE, 'short'), 'short')).toBeNull();
  });

  it('a real-length link is 50 characters and a 33 x 33 QR (the old one was 57 x 57)', () => {
    const url = joinUrlFor({ code: CODE }, { secret: SECRET, baseUrl: 'https://customer.shareat.net' })!;
    expect(url).toBe(`https://customer.shareat.net/join?t=${token}`);
    expect(url).toHaveLength(50);
    expect(modulesOf(url)).toBe(33);
  });
});
