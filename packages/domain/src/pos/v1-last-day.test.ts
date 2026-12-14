/**
 * T-724 - a store's "Last day on v1": one pure rule for the day-feed import and the POS bridge. Null = the store is still on v1, no end.
 */
import { describe, expect, it } from 'vitest';
import { isAfterV1LastDay, v1LastDaySentence } from './v1-last-day';
import { v1BridgeDateAllowed } from './v1-bridge-payload';

describe('isAfterV1LastDay', () => {
  it('is false on the last day itself and before it, true after it', () => {
    expect(isAfterV1LastDay('2027-01-31', '2027-01-31')).toBe(false);
    expect(isAfterV1LastDay('2027-01-30', '2027-01-31')).toBe(false);
    expect(isAfterV1LastDay('2027-02-01', '2027-01-31')).toBe(true);
  });

  it('is never true when the store has no last day (kills: null read as an old date)', () => {
    expect(isAfterV1LastDay('2099-12-31', null)).toBe(false);
  });

  it('two stores with different dates answer independently for the same day', () => {
    expect(isAfterV1LastDay('2027-02-15', '2027-01-31')).toBe(true);
    expect(isAfterV1LastDay('2027-02-15', null)).toBe(false);
  });
});

describe('v1BridgeDateAllowed is the same rule, turned round', () => {
  it('matches isAfterV1LastDay for a date, the last day and no date', () => {
    for (const [day, last] of [['2027-02-01', '2027-01-31'], ['2027-01-31', '2027-01-31'], ['2030-01-01', null]] as const) {
      expect(v1BridgeDateAllowed(day, last)).toBe(!isAfterV1LastDay(day, last));
    }
  });
});

describe('v1LastDaySentence', () => {
  it('names the store\'s date and has no apostrophe (it is shown in HTML and compared as text)', () => {
    const s = v1LastDaySentence('2027-01-31');
    expect(s).toContain('2027');
    expect(s).toContain('last day on the old POS');
    expect(s).not.toContain("'");
  });

  it('falls back to the raw text for an unreadable date rather than throwing', () => {
    expect(v1LastDaySentence('not-a-date')).toContain('not-a-date');
  });
});
