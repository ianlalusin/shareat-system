import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findExactItem } from '../src/app/items/scan';
import { matchesQuery } from '../src/lib/search';

/**
 * T-728 S3 - scan to find. A scanner types the barcode or code and presses Enter.
 * Mutants: the match turns partial; case or spaces start to matter; two matches redirect to the first; the page stops searching the barcode.
 */
const items = [
  { id: 'a', code: 'COKE-001', barcode: '4800016644221' },
  { id: 'b', code: 'SPRI-001', barcode: 'ab-1234' },
  { id: 'c', code: 'ROYA-001', barcode: null },
];

describe('findExactItem', () => {
  it('finds by barcode and by code, ignoring case and surrounding spaces', () => {
    expect(findExactItem(items, '4800016644221')?.id).toBe('a');
    expect(findExactItem(items, '  AB-1234\n')?.id).toBe('b');
    expect(findExactItem(items, 'roya-001')?.id).toBe('c');
  });

  it('a partial value, a blank search and an unknown value find nothing', () => {
    expect(findExactItem(items, '48000')).toBeUndefined();
    expect(findExactItem(items, 'COKE')).toBeUndefined();
    expect(findExactItem(items, '   ')).toBeUndefined();
    expect(findExactItem(items, '9999999999')).toBeUndefined();
  });

  it('two matches (a barcode that equals another item code) find nothing: the list is shown instead', () => {
    const clash = [...items, { id: 'd', code: 'CLSH-001', barcode: 'COKE-001' }];
    expect(findExactItem(clash, 'coke-001')).toBeUndefined();
    expect(findExactItem(clash, 'clsh-001')?.id).toBe('d');
  });
});

describe('the items page', () => {
  const page = readFileSync('apps/erp/src/app/items/page.tsx', 'utf8');
  it('searches the barcode and opens a single exact match. Mutant: either is removed', () => {
    expect(page).toContain('matchesQuery(q, i.name, i.code, i.barcode,');
    expect(page).toContain('findExactItem(');
    expect(page).toContain('redirect(`/items/${scanned.id}`)');
  });
  it('a partial barcode matches in the list search', () => {
    expect(matchesQuery('00166', 'Coke', 'COKE-001', '4800016644221')).toBe(true);
  });
});
