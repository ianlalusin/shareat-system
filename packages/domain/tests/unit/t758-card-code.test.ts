import { describe, expect, it } from 'vitest';
import { cardCodeMatches, deriveCardCode, LOYALTY_CODE_ALPHABET } from '../../src/loyalty/codes';

/**
 * T-758 (audit S-09) - the card code is derived, never stored: HMAC of (org, phone, minutes, window) onto the loyalty alphabet. Pure. Each case names the mutant it kills.
 */
const SECRET = 'unit-card-code-secret-0123456789abcdef';
const ORG = '11111111-1111-4111-8111-111111111111';
const PHONE = '+639171234567';
const MIN = 15;
const NOW = Date.UTC(2026, 11, 20, 3, 7, 0);
const MS = MIN * 60_000;

describe('T-758 card code derivation', () => {
  it('the same phone, organisation and window give the same code, in the alphabet, at the length asked [kills: a random or unstable code]', () => {
    const a = deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW);
    expect(deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW + 1000)).toBe(a);
    expect(a).toHaveLength(8);
    for (const ch of a) expect(LOYALTY_CODE_ALPHABET).toContain(ch);
    expect(deriveCardCode(SECRET, ORG, PHONE, MIN, 6, NOW)).toHaveLength(6);
    expect(deriveCardCode(SECRET, ORG, PHONE, MIN, 10, NOW)).toHaveLength(10);
  });

  it('another phone, another organisation, another secret or another lifetime gives another code [kills: a phone, org or secret left out of the HMAC]', () => {
    const a = deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW);
    expect(deriveCardCode(SECRET, ORG, '+639171234568', MIN, 8, NOW)).not.toBe(a);
    expect(deriveCardCode(SECRET, '22222222-2222-4222-8222-222222222222', PHONE, MIN, 8, NOW)).not.toBe(a);
    expect(deriveCardCode(`${SECRET}x`, ORG, PHONE, MIN, 8, NOW)).not.toBe(a);
    expect(deriveCardCode(SECRET, ORG, PHONE, 30, 8, NOW)).not.toBe(a);
  });

  it('a code for one number is refused for another [kills: the phone taken out of the HMAC]', () => {
    const a = deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, a)).toBe(true);
    expect(cardCodeMatches(SECRET, ORG, '+639171234568', MIN, 8, NOW, a)).toBe(false);
    expect(cardCodeMatches(SECRET, '22222222-2222-4222-8222-222222222222', PHONE, MIN, 8, NOW, a)).toBe(false);
  });

  it('this window and the one before are accepted; two windows back and a future window are not [kills: any window accepted; no previous window]', () => {
    const w = Math.floor(NOW / MS);
    const inWindow = (k: number) => deriveCardCode(SECRET, ORG, PHONE, MIN, 8, (w + k) * MS + 1);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, inWindow(0))).toBe(true);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, inWindow(-1))).toBe(true);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, inWindow(-2))).toBe(false);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, inWindow(-5))).toBe(false);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, inWindow(1))).toBe(false);
  });

  it('the length follows the rule: a code of another length never matches [kills: a prefix match; a length literal]', () => {
    const eight = deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 6, NOW, eight)).toBe(false);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 6, NOW, eight.slice(0, 6))).toBe(deriveCardCode(SECRET, ORG, PHONE, MIN, 6, NOW) === eight.slice(0, 6));
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 10, NOW, deriveCardCode(SECRET, ORG, PHONE, MIN, 10, NOW))).toBe(true);
  });

  it('lower case, spaces and dashes are cleaned; nothing, a number or an object never matches [kills: a case-sensitive check; a throw on odd input]', () => {
    const a = deriveCardCode(SECRET, ORG, PHONE, MIN, 8, NOW);
    expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, ` ${a.slice(0, 4).toLowerCase()}-${a.slice(4).toLowerCase()} `)).toBe(true);
    for (const bad of ['', '   ', null, undefined, 12345678, {}, 'AAAAAAAA']) expect(cardCodeMatches(SECRET, ORG, PHONE, MIN, 8, NOW, bad)).toBe(false);
  });
});
