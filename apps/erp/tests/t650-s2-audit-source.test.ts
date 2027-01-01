import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * T-650 S2/S3 audit fixes that live in screens. Source-level, like the other page tests.
 * MUTANTS (each goes red): madeAt always sends storeIds (item 4); the record page note scales by the raw quantity, not the base unit (item 3);
 * a Cookbook page keeps its own h1 instead of <PageHeader> (item 5).
 */
const read = (p: string) => readFileSync(`apps/erp/src/app/${p}`, 'utf8').split('\r\n').join('\n');

describe('T-650 audit item 4 - no store ticked leaves the existing "Made at" limit alone', () => {
  const actions = read('inventory/production/recipes/actions.ts');
  it('madeAt sends storeIds only when at least one store is ticked', () => {
    expect(actions).toMatch(/\.\.\.\(storeIds\.length > 0 \? \{ storeIds \} : \{\}\)/);
    expect(actions).not.toMatch(/return \{ storeIds: fd\.getAll/);
  });
});

describe('T-650 audit item 3 - the record page note scales like the draft', () => {
  const lib = read('inventory/production/lib.ts');
  it('feeds cookLabourFor the output converted to the recipe base unit, and says it compares to the CURRENT standard', () => {
    expect(lib).toMatch(/convertUnit\(quantity\(made\.quantity\), made\.unit, itemsById\.get\(made\.itemId\)\?\.baseUnit/);
    expect(lib).toMatch(/cookLabourFor\(recipe\.standardLabourCost, recipe\.outputQuantity, madeBase\)/);
    expect(lib).toContain('CURRENT recipe standard');
    expect(lib).toContain('labour_source');
  });
});

describe('T-650 audit item 5 - the three Cookbook pages use the sticky <PageHeader>', () => {
  for (const f of ['inventory/cookbook/page.tsx', 'inventory/cookbook/new/page.tsx', 'inventory/cookbook/[id]/page.tsx']) {
    it(`${f}: title, description and top buttons live in <PageHeader title description actions>, no own h1`, () => {
      const src = read(f);
      expect(src).toMatch(/<PageHeader\s[^]*title=/);
      expect(src).toMatch(/(description|live)=/);
      expect(src).toMatch(/actions=\{/);
      expect(src).not.toContain('<h1');
      expect(src).not.toContain('PageDescription');
    });
  }
});
