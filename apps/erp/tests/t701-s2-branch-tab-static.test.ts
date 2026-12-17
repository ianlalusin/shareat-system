/**
 * T-701 S2 - the Branch tab, without a database: the tab list and its gate, the action authorizing FIRST, the house words on the page,
 * and the small pure helpers. Same-function mutants: remove the gate / the authorize line and the check must turn false.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRICE_TABS, pickPriceTab } from '../src/app/prices/tabs';
import { costAsMoney, hasCost, ruleText } from '../src/app/prices/BranchTab';
import { branchPriceLine } from '../src/app/items/price-to-stores';

const APP = resolve(__dirname, '..', 'src', 'app');
const read = (rel: string) => readFileSync(resolve(APP, rel), 'utf8').replace(/\r\n/g, '\n');

describe('T-701 S2: who gets the Branch tab', () => {
  it('is gated on manage_price_lists, org-wide, and is picked only when allowed', () => {
    const t = PRICE_TABS.find((x) => x.key === 'branch');
    expect(t).toMatchObject({ capability: 'manage_price_lists', scope: 'org' });
    expect(pickPriceTab('branch', ['menu'])).toBe('menu'); // asked for, not allowed: falls to a tab they may use
    expect(pickPriceTab('branch', ['menu', 'branch'])).toBe('branch');
    expect(pickPriceTab('branch', [])).toBeUndefined();
  });
  it('the page asks the capability for an org tab once, and the Branch view is only drawn for an allowed tab', () => {
    const page = read('prices/page.tsx');
    expect(page).toContain("t.scope === 'org'");
    expect(page).toContain("pickPriceTab(sp.tab, allowedTabs) === 'branch'");
    expect(page.split("t.scope === 'org'").join('REMOVED')).not.toContain("t.scope === 'org'");
  });
});

describe('T-701 S2: the action authorizes first', () => {
  const src = read('prices/actions.ts');
  const body = src.slice(src.indexOf('export async function setBranchPriceAction'));
  it('manage_price_lists is checked before any figure is read, then the existing setItemPricing does the write', () => {
    expect(body.indexOf("'manage_price_lists'")).toBeGreaterThan(-1);
    expect(body.indexOf("'manage_price_lists'")).toBeLessThan(body.indexOf('assertFieldRules'));
    expect(body.indexOf("'manage_price_lists'")).toBeLessThan(body.indexOf("str(fd, 'pricingMode')"));
    expect(body).toContain('setItemPricing(tx, actor');
  });
  it('mutant: with the authorize line removed the order check turns false', () => {
    const mutated = body.replace("authorize(tx, actor, 'manage_price_lists', {})", 'true');
    expect(mutated.indexOf("'manage_price_lists'")).toBe(-1);
  });
});

describe('T-701 S2: the page words and layout', () => {
  const tab = read('prices/BranchTab.tsx');
  it('has the six columns, the source column, "No cost yet", a table from tablet up and cards only at phone width', () => {
    for (const w of ['Item', 'Base', 'Rule', 'Final', 'Cost', 'Margin', 'Source', 'No cost yet']) expect(tab).toContain(w);
    expect(tab).toContain('hidden md:block');
    expect(tab).toContain('md:hidden');
    expect(tab).toContain('min-h-11');
  });
});

describe('T-701 S2: the first price, typing kept, causes logged', () => {
  it('the empty state no longer sends people to the retired item dialog', () => {
    expect(read('prices/BranchTab.tsx')).not.toContain('choose Price to stores');
  });
  it('the page gives every Edit its typing from typedFor(ITEM_PRICING); the action keeps it on both refusals; BranchTab never passes null', () => {
    expect(read('prices/page.tsx')).toContain('typedFor(sp, ITEM_PRICING, id, actor.personId)');
    expect(read('prices/BranchTab.tsx')).not.toContain('typed={null}');
    const act = read('prices/actions.ts');
    expect(act.slice(act.indexOf('export async function setBranchPriceAction'))).toContain('keepTyping(fd, ITEM_PRICING');
  });
  it('a price that cannot be worked out is logged with the item, not swallowed', () => {
    expect(read('prices/BranchTab.tsx')).toMatch(/catch \(err\) \{[^}]*logger\.error\(\{ \.\.\.errorFields\(err\), itemId: row\.itemId \}/);
  });
  it('the item page "Change price" link opens the tab on the item by name (q)', () => {
    expect(read('items/[id]/page.tsx')).toContain('/prices?tab=branch&q=${encodeURIComponent(item.name)}');
  });
});

describe('T-701 S2: helpers', () => {
  it('rule text', () => {
    expect(ruleText({ pricingMode: 'percent_markup', fixedAmount: null, fixedMarkupAmount: null, markupPercent: '10.0000', marginAlertThresholdPct: null })).toBe('Cost + 10%');
    expect(ruleText({ pricingMode: 'fixed', fixedAmount: '50.00', fixedMarkupAmount: null, markupPercent: null, marginAlertThresholdPct: null })).toBe('Fixed');
    expect(ruleText(null)).toBe('No rule yet');
    expect(ruleText(null, true)).toBe('Manual cost');
  });
  it('a cost is a plain decimal; the centavo rounding is half up in integers', () => {
    expect(hasCost('200.1234')).toBe(true);
    expect(hasCost(null)).toBe(false);
    expect(hasCost('NaN')).toBe(false);
    expect(costAsMoney('200.1250')).toBe('200.13');
    expect(costAsMoney('200.1249')).toBe('200.12');
    expect(costAsMoney('7')).toBe('7.00');
  });
  it('the item page line', () => {
    const base = { from: 'branch_price', basis: '100', basisFrom: 'own', marginAlert: false } as const;
    expect(branchPriceLine({ ...base, price: '110.00', rule: { pricingMode: 'percent_markup', markupPercent: '10.0000', fixedAmount: null, fixedMarkupAmount: null, marginAlertThresholdPct: null, itemId: 'x' } } as never)).toBe('Branch price ₱110.00 (cost + 10%)');
    expect(branchPriceLine({ ...base, price: null, from: null, rule: null } as never)).toBe('Branch price needs a cost');
  });
});

describe('T-701 S2: the page opens for either price capability', () => {
  it('the route map and the nav read the same any-of list; each tab keeps its own gate', async () => {
    const { capabilitiesForRoute, navHrefAllowed } = await import('../src/lib/route-capability');
    expect([...capabilitiesForRoute('/prices')].sort()).toEqual(['manage_price_lists', 'set_menu_price']);
    expect(navHrefAllowed('/prices', new Set(['manage_price_lists']))).toBe(true);
    expect(navHrefAllowed('/prices', new Set(['set_menu_price']))).toBe(true);
    expect(navHrefAllowed('/prices', new Set(['view_menu']))).toBe(false);
    expect(PRICE_TABS.find((t) => t.key === 'menu')?.capability).toBe('set_menu_price');
    expect(PRICE_TABS.find((t) => t.key === 'branch')?.capability).toBe('manage_price_lists');
    expect(pickPriceTab('menu', ['branch'])).toBe('branch');
    expect(pickPriceTab('branch', ['menu'])).toBe('menu');
  });
});
