import { describe, expect, it } from 'vitest';
import {
  TABLET_LINK_APPROVE_SECONDS,
  TABLET_LINK_CODE_SECONDS,
  TABLET_LINK_WRONG_CODE_LIMIT,
  deviceNoteFromUserAgent,
  newMatchCode,
  normaliseMatchCode,
  parseTabletLinkCode,
  tabletLinkQrString,
} from '../src/tablet-link';

/**
 * T-766 S1 - the pure half of linking a tablet by QR: the security constants, the SHAPE check that runs before any database read, the match code, the device note.
 * Every secret used here is generated at run time.
 */
const SECRET = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 7 + 3) % 256)).toString('base64url');
const ID = '0190f2c4-7b1e-7c3a-9d21-5a6b7c8d9e0f';

describe('the security constants', () => {
  it('are the audited numbers: a QR works 5 minutes, approval 10 minutes after the claim, 3 wrong codes', () => {
    expect(TABLET_LINK_CODE_SECONDS).toBe(300);
    expect(TABLET_LINK_APPROVE_SECONDS).toBe(600);
    expect(TABLET_LINK_WRONG_CODE_LIMIT).toBe(3);
  });
});

describe('the QR string and its shape check', () => {
  it('round-trips, and is not a URL (a phone camera opens nothing)', () => {
    const qr = tabletLinkQrString(ID, SECRET);
    expect(qr.startsWith('shareat-tablet:')).toBe(true);
    expect(qr).not.toMatch(/^[a-z]+:\/\//i);
    expect(parseTabletLinkCode(qr)).toEqual({ requestId: ID, secret: SECRET });
  });

  it('refuses anything of another shape unread: wrong prefix, not a uuid, short or long secret, bad characters, non-strings, oversize', () => {
    const bad: unknown[] = [
      `https://example.test/${ID}.${SECRET}`,
      `shareat-tablet:${ID}`,
      `shareat-tablet:not-a-uuid.${SECRET}`,
      `shareat-tablet:${ID}.${SECRET.slice(1)}`,
      `shareat-tablet:${ID}.${SECRET}A`,
      `shareat-tablet:${ID}.${SECRET.slice(0, 42)}+`,
      ` shareat-tablet:${ID}.${SECRET}`,
      `shareat-tablet:${ID}.${SECRET}\n`,
      '',
      null,
      undefined,
      42,
      { toString: () => `shareat-tablet:${ID}.${SECRET}` },
      `shareat-tablet:${ID}.${SECRET}`.padEnd(500, 'A'),
    ];
    for (const b of bad) expect(parseTabletLinkCode(b), String(b).slice(0, 40)).toBeNull();
  });
});

describe('the match code', () => {
  it('is four digits, leading zeros kept', () => {
    for (let i = 0; i < 200; i++) expect(newMatchCode()).toMatch(/^[0-9]{4}$/);
  });
  it('typed digits are normalised to exactly four digits or refused', () => {
    expect(normaliseMatchCode('0042')).toBe('0042');
    expect(normaliseMatchCode(' 00 42 ')).toBe('0042');
    for (const bad of ['', '123', '12345', '12a4', null, undefined, 1234]) expect(normaliseMatchCode(bad)).toBeNull();
  });
});

describe('the device note', () => {
  it('is a plain phrase from a fixed list, never the raw header, at most 80 characters', () => {
    expect(deviceNoteFromUserAgent('Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36')).toBe('Chrome on Android');
    expect(deviceNoteFromUserAgent('Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 Version/4.0 Chrome/120.0 Safari/537.36')).toBe('App on Android');
    expect(deviceNoteFromUserAgent(null)).toBe('Unknown device');
    const hostile = `<script>alert(1)</script> https://evil.test Chrome/1 Android ${'x'.repeat(500)}`;
    const note = deviceNoteFromUserAgent(hostile);
    expect(note).toBe('Chrome on Android');
    expect(note.length).toBeLessThanOrEqual(80);
    expect(note).not.toMatch(/[<>:/]/);
  });
});
