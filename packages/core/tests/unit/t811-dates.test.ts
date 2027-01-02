import { describe, expect, it } from 'vitest';
import { parseTypedDate, showDate } from '@shareat/core/datetime';

describe('T-811 S1 - parseTypedDate', () => {
  it('accepts slash, dash, dot, 2-digit year, 8-digit MMDDYYYY, and pasted ISO (month first)', () => {
    expect(parseTypedDate('1/2/2027')).toBe('2027-01-02');
    expect(parseTypedDate('01/02/2027')).toBe('2027-01-02');
    expect(parseTypedDate(' 1/2/2027 ')).toBe('2027-01-02');
    expect(parseTypedDate('1-2-2027')).toBe('2027-01-02');
    expect(parseTypedDate('1.2.2027')).toBe('2027-01-02');
    expect(parseTypedDate('1/2/27')).toBe('2027-01-02');
    expect(parseTypedDate('01-02-27')).toBe('2027-01-02');
    expect(parseTypedDate('01.02.27')).toBe('2027-01-02');
    expect(parseTypedDate('01022027')).toBe('2027-01-02');
    expect(parseTypedDate('12312026')).toBe('2026-12-31');
    expect(parseTypedDate('2027-01-02')).toBe('2027-01-02');
    expect(parseTypedDate('2027-1-2')).toBe('2027-01-02');
  });

  it('handles Feb 29 in and out of leap years', () => {
    expect(parseTypedDate('2/29/2024')).toBe('2024-02-29');
    expect(parseTypedDate('02/29/2000')).toBe('2000-02-29');
    expect(parseTypedDate('2/29/2027')).toBeNull();
    expect(parseTypedDate('2/29/1900')).toBeNull();
    expect(parseTypedDate('2/29/2100')).toBeNull();
  });

  it('never swaps month and day, never guesses the year, and refuses invalid text', () => {
    expect(parseTypedDate('13/1/2027')).toBeNull();
    expect(parseTypedDate('2/30/2027')).toBeNull();
    expect(parseTypedDate('0/10/2027')).toBeNull();
    expect(parseTypedDate('1/0/2027')).toBeNull();
    expect(parseTypedDate('1/2')).toBeNull();
    expect(parseTypedDate('010227')).toBeNull();
    expect(parseTypedDate('words')).toBeNull();
    expect(parseTypedDate('')).toBeNull();
    expect(parseTypedDate('   ')).toBeNull();
    expect(parseTypedDate('1/2/1899')).toBeNull();
    expect(parseTypedDate('1/2/3000')).toBeNull();
  });
});

describe('T-811 S1 - showDate', () => {
  it('formats YYYY-MM-DD as mm/dd/yyyy', () => {
    expect(showDate('2027-01-02')).toBe('01/02/2027');
    expect(showDate('2026-12-31')).toBe('12/31/2026');
  });

  it('leaves empty or non-ISO strings alone', () => {
    expect(showDate('')).toBe('');
    expect(showDate('not-a-date')).toBe('not-a-date');
    expect(showDate('2027-02-30')).toBe('2027-02-30');
  });
});
