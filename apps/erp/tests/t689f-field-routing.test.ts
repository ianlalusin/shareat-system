/**
 * T-689 audit fix L5 - a refusal is routed to its control by the field the RULE OWNER stamped on it, never by looking for a word in
 * the sentence ("tin" inside a store called "Martin Store" must not send the refusal to the TIN box).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { atField, fieldOfError, refuse } from '@shareat/domain';

const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

describe('L5 - field routing comes from the rule owner', () => {
  it('a refusal carries the field its owner named; a refusal with none falls back to the step that was running (a word in the sentence changes nothing)', async () => {
    expect(fieldOfError(refuse('x', 'The branch code must be digits.', 'tinBranchCode'), 'name')).toBe('tinBranchCode');
    expect(fieldOfError(refuse('x', 'Martin Store: a time zone, a branch, a category and a code are words here.'), 'name')).toBe('name');
    expect(fieldOfError(new Error('salvage value is negative'), 'name')).toBe('name');
    const stamped = await atField('code', () => {
      throw refuse('x', 'Pick another.');
    }).catch((e: unknown) => e);
    expect(fieldOfError(stamped, 'name')).toBe('code');
    const inner = await atField('name', () => atField('code', () => { throw refuse('x', 'Pick another.'); })).catch((e: unknown) => e);
    expect(fieldOfError(inner, 'x'), 'the innermost stamp wins').toBe('code');
  });

  it('the three combined saves route by the stamped field only: no keyword matching on a message. Mutant: a regex or includes() on the refusal text comes back', () => {
    for (const p of ['packages/domain/src/items/save-item.ts', 'packages/domain/src/stores/save-store.ts', 'packages/domain/src/fixed-assets/save-asset.ts']) {
      const code = read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, p).not.toMatch(/\.message\.(?:toLowerCase\(\)\.)?includes\(|\braw\.includes\(|\.test\(\s*raw\s*\)|userMessage \?\? ''/);
    }
  });
});
