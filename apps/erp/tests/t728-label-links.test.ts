import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ITEM_KINDS } from '@shareat/db/schema';
import { LABELS_PER_LINK, labelLinks } from '../src/app/items/label-links';
import { MAX_LABELS } from '../src/app/items/lib';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

describe('T-728 label links', () => {
  it('200 ids never make an address longer than 2.5 KB [kills: one 7.4 KB link]', () => {
    const links = labelLinks(ids(MAX_LABELS));
    expect(links).toHaveLength(MAX_LABELS / LABELS_PER_LINK);
    for (const l of links) expect(l.href.length).toBeLessThan(2500);
    expect(links.flatMap((l) => l.href.split('=')[1]!.split(','))).toEqual(ids(MAX_LABELS));
  });
  it('a short list stays one link and ranges are 1-based', () => {
    expect(labelLinks(ids(3))).toEqual([{ href: `/items/labels?ids=${ids(3).join(',')}`, from: 1, to: 3 }]);
    expect(labelLinks(ids(51)).map((l) => [l.from, l.to])).toEqual([[1, 50], [51, 51]]);
    expect(labelLinks([])).toEqual([]);
  });
  it('the flash `kind` key is derived from ITEM_KINDS, not a second list [kills: a new item kind refused on the redirect]', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'flash.ts'), 'utf8');
    expect(src).toContain('ITEM_KINDS.join');
    expect(src).not.toMatch(/raw_material\|supply/);
    expect(ITEM_KINDS.length).toBeGreaterThan(0);
  });
});
