import { describe, expect, it } from 'vitest';
import { billAskedBanner, billAskedClock, CHECK_TABLE_LABEL, SETTLING_TAG } from './bill-asked';

describe('T-738 S3 the POS words for a table that asked for the bill', () => {
  it('the labels are the ones Ian named: Settling, Bill requested HH:MM, Check table [kills: renamed labels]', () => {
    expect(SETTLING_TAG).toBe('Settling');
    expect(CHECK_TABLE_LABEL).toBe('Check table');
    expect(billAskedBanner('2026-12-17T06:05:00.000Z')).toBe('Bill requested 14:05');
  });

  it('the time is store time (Manila), 24-hour, and midnight reads 00:00 not 24:00 [kills: device-zone time, 24:00]', () => {
    expect(billAskedClock('2026-12-17T16:00:00.000Z')).toBe('00:00');
    expect(billAskedClock('2026-12-17T15:59:00.000Z')).toBe('23:59');
  });

  it('no request means no banner; an unreadable time still says the bill was requested [kills: a banner on every table]', () => {
    expect(billAskedBanner(null)).toBeNull();
    expect(billAskedBanner(undefined)).toBeNull();
    expect(billAskedBanner('not a time')).toBe('Bill requested');
    expect(billAskedClock(null)).toBe('');
  });

  it('no label carries an arrow character [kills: arrows on tags]', () => {
    for (const w of [SETTLING_TAG, CHECK_TABLE_LABEL, billAskedBanner('2026-12-17T06:05:00.000Z')!]) expect(w).not.toMatch(/[→←›»↑↓]/);
  });
});
