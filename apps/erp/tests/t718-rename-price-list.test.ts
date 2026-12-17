/**
 * T-718 (Ian, 13 Dec 2026: "i want to rename a pricelist"). The price list's own page has ONE Edit on its header, gated on the same capability the
 * domain function checks, saving through `renamePriceListAction`, which keeps the typing on a refusal (T-389). Source scan, the pattern the t713 guards use.
 * MUTANTS: Edit shown without the gate -> 1b; action drops keepTyping -> 2b; page loses `typed=` -> 1c.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', 'src', 'app');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

// T-701 S3: the setup's header Edit moved from /customers/price-lists/[id] to the Price setups tab; it now holds the name AND the rule (one Edit per record)
// and saves through updatePriceSetupAction (which renames through renamePriceList, still the domain's name rule).
describe('T-718 (moved by T-701 S3) the setup has one Edit for its name and rule', () => {
  const tab = read('prices/SetupsTab.tsx');
  const page = read('prices/page.tsx');

  it('1a. the header holds an EditableRecord saving through updatePriceSetupAction, with the name field', () => {
    expect(tab).toMatch(/<EditableRecord[\s\S]*action=\{updatePriceSetupAction\}[\s\S]*hidden=\{\{ priceListId: list\.id \}\}/);
    expect(tab).toContain('defaultValue={list.name}');
  });

  it('1b. the Edit sits behind manage_price_lists', () => {
    expect(tab).toContain("can(tx, actor, 'manage_price_lists', {})");
    const gate = tab.indexOf('{data.mayRule && (');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(tab.indexOf('<EditableRecord'));
  });

  it('1c. a refused save reopens the Edit holding what was typed', () => {
    expect(tab).toContain('typed={typed}');
    expect(page).toContain('typedFor(sp, PRICE_SETUP_EDIT, sp.setup, actor.personId)');
  });
});

describe('T-718 the action', () => {
  const actions = read('customers/actions.ts');
  const body = actions.slice(actions.indexOf('export async function updatePriceSetupAction'), actions.indexOf('export async function setPriceAction'));

  it('2a. renames through the domain function and sets the rule through the domain function', () => {
    expect(body).toContain('renamePriceList(tx, actor, { priceListId, name })');
    expect(body).toContain('setPriceListDefaultRule(tx, actor,');
  });

  it('2b. a refusal keeps the typing', () => {
    expect(body).toContain('keepTyping(formData, PRICE_SETUP_EDIT, priceListId');
  });
});
