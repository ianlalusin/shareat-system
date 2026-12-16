import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { clampPage, containsPattern, escapeLike, prefixCondition, searchWords } from '../../src/repo/list-search';

/** T-737: the pure parts of a server-paged list. The SQL they feed is proved against real Postgres in integration/t737-s1-list-search.test.ts. */
describe('clampPage', () => {
  it('keeps the page inside 1..pages; junk is page 1', () => {
    expect(clampPage(1, 0, 50)).toBe(1);
    expect(clampPage(3, 120, 50)).toBe(3);
    expect(clampPage(4, 120, 50)).toBe(3);
    expect(clampPage(0, 120, 50)).toBe(1);
    expect(clampPage(-2, 120, 50)).toBe(1);
    expect(clampPage(Number.NaN, 120, 50)).toBe(1);
    expect(clampPage(2.9, 120, 50)).toBe(2);
  });
});

describe('searchWords / containsPattern', () => {
  it('splits on any whitespace and drops blanks', () => {
    expect(searchWords('  pork   belly\t')).toEqual(['pork', 'belly']);
    expect(searchWords('   ')).toEqual([]);
  });
  it('makes LIKE wildcards and the escape character literal', () => {
    const bs = String.fromCharCode(92);
    expect(containsPattern('pork')).toBe('%pork%');
    expect(containsPattern('50%')).toBe('%50' + bs + '%%');
    expect(containsPattern('a_b')).toBe('%a' + bs + '_b%');
    expect(containsPattern('a' + bs + 'b')).toBe('%a' + bs + bs + 'b%');
  });
});

describe('T-737 S2: escapeLike / prefixCondition', () => {
  it('escapeLike makes %, _ and the backslash literal', () => {
    const bs = String.fromCharCode(92);
    expect(escapeLike('AB%C_D')).toBe('AB' + bs + '%C' + bs + '_D');
    expect(escapeLike('a' + bs + 'b')).toBe('a' + bs + bs + 'b');
    expect(escapeLike('plain')).toBe('plain');
  });
  it('prefixCondition is undefined for a blank box and a condition otherwise', () => {
    expect(prefixCondition('   ', sql`x`)).toBeUndefined();
    expect(prefixCondition('INV-1', sql`x`)).toBeDefined();
  });
});
