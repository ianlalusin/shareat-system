/**
 * T-782: a tablet row is its three switches, each in its own column, and one More button holding Edit and Remove (Remove last). Read from the source,
 * the same style as t767-row-actions-cap, which now allows no row over 3 controls anywhere.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app'), 'settings/tablets/StoreCard.tsx'), 'utf8');
const table = src.slice(src.indexOf('function TabletsTable'), src.indexOf('function PaperFields'));

describe('the tablet row', () => {
  it('keeps the POS, Clock and Stockroom switches, one cell each, outside the More button', () => {
    const cells = [...table.matchAll(/<Td[^>]*>([\s\S]*?)<\/Td>/g)].map((m) => m[1]!);
    const switches = cells.filter((c) => c.includes('<Switch '));
    expect(switches.map((c) => /label=\{`(\w+) on /.exec(c)?.[1])).toEqual(['POS', 'Clock', 'Stockroom']);
    expect(switches.every((c) => !c.includes('<RowActions'))).toBe(true);
  });

  it('puts Edit then Remove behind More, and no button of either in the row itself', () => {
    expect([...table.matchAll(/<RowActions\b/g)]).toHaveLength(1);
    const actions = table.slice(table.indexOf('<RowActions'), table.indexOf('</Td>', table.indexOf('<RowActions')));
    expect(actions).not.toContain('controls=');
    expect(actions.indexOf("key: 'edit'")).toBeGreaterThan(0);
    expect(actions.indexOf("key: 'remove'")).toBeGreaterThan(actions.indexOf("key: 'edit'"));
    const outside = table.replace(actions, '');
    expect(outside).not.toContain('<FormModal');
    expect(outside).not.toContain('<ConfirmDestructive');
  });
});
