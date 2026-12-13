/**
 * T-718 (Ian, 13 Dec 2026: "i want to rename a pricelist"). The price list's own page has ONE Edit on its header, gated on the same capability the
 * domain function checks, saving through `renamePriceListAction`, which keeps the typing on a refusal (T-389). Source scan, the pattern the t713 guards use.
 * MUTANTS: Edit shown without the gate -> 1b; action drops keepTyping -> 2b; page loses `typed=` -> 1c.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', 'src', 'app', 'customers');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

describe('T-718 the price list page has an Edit for the name', () => {
  const page = read('price-lists/[id]/page.tsx');

  it('1a. the header holds an EditableRecord saving through renamePriceListAction, with the name field', () => {
    expect(page).toMatch(/<EditableRecord[\s\S]*action=\{renamePriceListAction\}[\s\S]*hidden=\{\{ priceListId: list\.id \}\}/);
    expect(page).toContain('defaultValue={list.name}');
  });

  it('1b. the Edit sits behind manage_chart_of_accounts', () => {
    expect(page).toContain("can(tx, actor, 'manage_chart_of_accounts', {})");
    const gate = page.indexOf('{canEdit && (');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(page.indexOf('<EditableRecord'));
  });

  it('1c. a refused save reopens the Edit holding what was typed', () => {
    expect(page).toContain('typed={typedFor(sp, PRICE_LIST_RENAME, list.id, actor.personId)}');
  });
});

describe('T-718 the action', () => {
  const actions = read('actions.ts');
  const body = actions.slice(actions.indexOf('export async function renamePriceListAction'), actions.indexOf('export async function setPriceAction'));

  it('2a. calls the domain function and nothing else writes', () => {
    expect(body).toContain('renamePriceList(tx, actor, { priceListId, name: str(formData, \'name\') })');
  });

  it('2b. a refusal keeps the typing', () => {
    expect(body).toContain('keepTyping(formData, PRICE_LIST_RENAME, priceListId');
  });
});
