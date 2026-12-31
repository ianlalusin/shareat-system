/**
 * DEF-1111 - saving or applying a cost-based price must never overwrite a size that has its own price.
 * docs/tasks/menu-cost-pricing-ux.md section 5. Real PostgreSQL; the "Cost & price setup" window posts the live price back as the
 * manual price, so every "typed only a cost" case here sends the filled-in figure exactly as that window did.
 */
import { afterAll, describe, expect, it } from 'vitest';

import {
  applyFlaggedCostPrice,
  createDaypart,
  saveVariantCostPricing,
  setMenuOffer,
  withdrawMenuOffer,
  type SaveVariantCostPricingInput,
} from '@shareat/domain';

import { asOrg, attempt, auditCount, cast, expectSentence, rawItem, rawRule, sql, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

interface World extends Cast {
  itemId: string;
  main: string;
}

async function world(hint: string, mainPrice: string | null = '199.00', itemType: 'a_la_carte' | 'package' = 'a_la_carte'): Promise<World> {
  const c = await cast(`def1111-${hint}`);
  const item = await rawItem(c, itemType);
  await rawRule(c, item.variantId);
  const w = { ...c, itemId: item.itemId, main: item.variantId };
  if (mainPrice !== null) await setPrice(w, w.main, mainPrice);
  return w;
}

async function size(w: World, label: string, price: string | null): Promise<string> {
  const [v] = await sql<{ id: string }[]>`
    insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by)
    values (${w.orgId}, ${w.itemId}, ${label}, false, 1, 'active', ${w.admin.personId}) returning id`;
  await rawRule(w, v!.id);
  if (price !== null) await setPrice(w, v!.id, price);
  return v!.id;
}

const setPrice = (w: World, variantId: string, amount: string, channel: 'store' | 'online' = 'store') =>
  asOrg(w.orgId, (tx) => setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId, channel, amount }, tx));

interface StoredRule {
  inherit?: boolean;
  source?: 'manual' | 'cost_rule';
  cost?: string | null;
  markup?: string | null;
}
/** A saved setup row as migration 0371 stores it, written directly so the case does not depend on the save under test. */
const storedRule = (w: World, variantId: string, r: StoredRule) =>
  sql`insert into menu_variant_pricing_rules (org_id, store_id, variant_id, manual_cost, cost_rule_mode, cost_rule_value, active_source, inherit_main_price, updated_by)
      values (${w.orgId}, ${w.storeA}, ${variantId}, ${r.cost ?? null}, ${r.markup ? 'fixed_markup' : null}, ${r.markup ?? null}, ${r.source ?? 'manual'}, ${r.inherit ?? true}, ${w.admin.personId})
      on conflict (store_id, variant_id) do update set manual_cost = excluded.manual_cost, cost_rule_mode = excluded.cost_rule_mode, cost_rule_value = excluded.cost_rule_value,
        active_source = excluded.active_source, inherit_main_price = excluded.inherit_main_price`;

const save = (w: World, variantId: string, over: Partial<SaveVariantCostPricingInput>, who = w.admin) =>
  asOrg(w.orgId, (tx) =>
    saveVariantCostPricing(
      who,
      { storeId: w.storeA, variantId, manualCost: null, costRuleMode: null, costRuleValue: null, activeSource: 'manual', manualPrice: null, ...over },
      tx,
    ),
  );
const apply = (w: World, variantId: string, who = w.admin) =>
  asOrg(w.orgId, (tx) => applyFlaggedCostPrice(who, { storeId: w.storeA, variantId }, tx));

/** Every offer row of the item, oldest first: `amount` text, or `withdrawn`. */
const offers = async (w: World, variantId: string, channel = 'store') =>
  (
    await sql<{ amount: string | null; withdrawn: boolean }[]>`
      select amount::text, withdrawn from menu_offers where store_id = ${w.storeA} and variant_id = ${variantId} and channel = ${channel} order by effective_from, id`
  ).map((r) => (r.withdrawn ? 'withdrawn' : r.amount));
const ruleOf = async (w: World, variantId: string) =>
  (
    await sql<{ inherit: boolean; source: string; cost: string | null }[]>`
      select inherit_main_price as inherit, active_source as source, manual_cost::text as cost from menu_variant_pricing_rules where store_id = ${w.storeA} and variant_id = ${variantId}`
  )[0];

describe('DEF-1111: saving the main item', () => {
  it('typing only a cost changes no price and writes no offer, but saves the cost and the audit row', async () => {
    const w = await world('cost-only');
    const regular = await size(w, 'Regular', '199.00');
    const large = await size(w, 'Large', '299.00');
    const unpriced = await size(w, 'Party', null);
    const before = await auditCount(w.orgId);

    const r = await save(w, w.main, { manualCost: '80', manualPrice: '199.00' });

    expect(r).toEqual({ writtenPrice: null, updatedVariationIds: [] });
    expect(await offers(w, w.main)).toEqual(['199.00']);
    expect(await offers(w, regular)).toEqual(['199.00']);
    expect(await offers(w, large)).toEqual(['299.00']);
    expect(await offers(w, unpriced)).toEqual([]);
    expect((await ruleOf(w, w.main))!.cost).toBe('80.00');
    expect(await auditCount(w.orgId)).toBe(before + 1); // the setup's own row, and no offer row
  });

  it('main 199 to 219: the 199 size follows, the 299 size stays', async () => {
    const w = await world('raise');
    const regular = await size(w, 'Regular', '199.00');
    const large = await size(w, 'Large', '299.00');

    const r = await save(w, w.main, { manualPrice: '219' });

    expect(r).toEqual({ writtenPrice: '219.00', updatedVariationIds: [regular] });
    expect(await offers(w, w.main)).toEqual(['199.00', '219.00']);
    expect(await offers(w, regular)).toEqual(['199.00', '219.00']);
    expect(await offers(w, large)).toEqual(['299.00']);
  });

  it('a computed main price cascades by the same rule, and saving it again unchanged writes nothing', async () => {
    const w = await world('computed');
    const regular = await size(w, 'Regular', '199.00');
    const large = await size(w, 'Large', '299.00');
    const setup = { manualCost: '100', costRuleMode: 'fixed_markup', costRuleValue: '119', activeSource: 'cost_rule' } as const;

    expect(await save(w, w.main, setup)).toEqual({ writtenPrice: '219.00', updatedVariationIds: [regular] });
    expect(await save(w, w.main, setup)).toEqual({ writtenPrice: null, updatedVariationIds: [] });
    expect(await offers(w, w.main)).toEqual(['199.00', '219.00']);
    expect(await offers(w, large)).toEqual(['299.00']);
  });

  it('a size with no price gets the main price', async () => {
    const w = await world('unpriced');
    const party = await size(w, 'Party', null);
    const r = await save(w, w.main, { manualPrice: '219' });
    expect(r.updatedVariationIds).toEqual([party]);
    expect(await offers(w, party)).toEqual(['219.00']);
  });

  it('a main item priced for the first time fills only the sizes with no price', async () => {
    const w = await world('first-price', null);
    const large = await size(w, 'Large', '299.00');
    const party = await size(w, 'Party', null);
    expect(await save(w, w.main, { manualPrice: '199' })).toEqual({ writtenPrice: '199.00', updatedVariationIds: [party] });
    expect(await offers(w, large)).toEqual(['299.00']);
  });

  it('a saved rule with inherit on but a different live price is not overwritten', async () => {
    const w = await world('stale-rule');
    const large = await size(w, 'Large', '299.00');
    await storedRule(w, large, { inherit: true });
    const r = await save(w, w.main, { manualPrice: '219' });
    expect(r.updatedVariationIds).toEqual([]);
    expect(await offers(w, large)).toEqual(['299.00']);
  });

  it('leaves online prices, menu-hour prices and sizes taken off sale alone', async () => {
    const w = await world('other-prices');
    const regular = await size(w, 'Regular', '199.00');
    await setPrice(w, w.main, '230.00', 'online');
    await setPrice(w, regular, '230.00', 'online');
    const lunchSize = await size(w, 'Lunch', null);
    await asOrg(w.orgId, async (tx) => {
      const lunch = await createDaypart(w.admin, { storeId: w.storeA, name: 'Lunch', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '15:00' }, tx);
      await setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: lunchSize, channel: 'store', amount: '150.00', daypartId: lunch.id }, tx);
    });
    const offSale = await size(w, 'Off sale', '199.00');
    await asOrg(w.orgId, (tx) => withdrawMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: offSale, channel: 'store' }, tx));

    const r = await save(w, w.main, { manualPrice: '219' });

    expect(r.updatedVariationIds).toEqual([regular]);
    expect(await offers(w, lunchSize)).toEqual(['150.00']);
    expect(await offers(w, offSale)).toEqual(['199.00', 'withdrawn']);
    expect(await offers(w, w.main, 'online')).toEqual(['230.00']);
    expect(await offers(w, regular, 'online')).toEqual(['230.00']);
  });

  it('leaves a package bundle size alone', async () => {
    const w = await world('bundle', '499.00', 'package');
    const group = await size(w, 'Group', null);
    await asOrg(w.orgId, (tx) =>
      setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: group, channel: 'store', amount: '1800.00', bundleHeads: 4, extraHeadAmount: '450.00' }, tx),
    );
    expect((await save(w, w.main, { manualPrice: '549' })).updatedVariationIds).toEqual([]);
    expect(await offers(w, group)).toEqual(['1800.00']);
  });
});

describe('DEF-1111: applying a flagged price', () => {
  it('the main item: the 199 size and the unpriced size follow, the 299 size stays even with inherit on', async () => {
    const w = await world('apply');
    const regular = await size(w, 'Regular', '199.00');
    const large = await size(w, 'Large', '299.00');
    const party = await size(w, 'Party', null);
    await storedRule(w, large, { inherit: true });
    await storedRule(w, w.main, { source: 'cost_rule', cost: '100', markup: '119' });

    const r = await apply(w, w.main);

    expect(r.writtenPrice).toBe('219.00');
    expect([...r.updatedVariationIds].sort()).toEqual([regular, party].sort());
    expect(await offers(w, regular)).toEqual(['199.00', '219.00']);
    expect(await offers(w, large)).toEqual(['299.00']);
    expect(await offers(w, party)).toEqual(['219.00']);
  });

  it('a size: the computed price is its own, so a stored inherit goes off', async () => {
    const w = await world('apply-size');
    const large = await size(w, 'Large', '299.00');
    await storedRule(w, large, { inherit: true, source: 'cost_rule', cost: '200', markup: '119' });
    expect((await apply(w, large)).writtenPrice).toBe('319.00');
    expect(await ruleOf(w, large)).toEqual({ inherit: false, source: 'cost_rule', cost: '200.00' });
  });
});

describe('DEF-1111: saving a size', () => {
  it('its own price stores inherit off, and a later main save leaves it alone even at the same price', async () => {
    const w = await world('own');
    const large = await size(w, 'Large', '199.00');
    expect(await save(w, large, { manualPrice: '249', inheritMainPrice: true })).toEqual({ writtenPrice: '249.00', updatedVariationIds: [] });
    expect((await ruleOf(w, large))!.inherit).toBe(false);

    await save(w, w.main, { manualPrice: '249' }); // the prices now happen to match
    expect((await save(w, w.main, { manualPrice: '259' })).updatedVariationIds).toEqual([]);
    expect(await offers(w, large)).toEqual(['199.00', '249.00']);
  });

  it('a computed price is its own even when it equals the main price', async () => {
    const w = await world('own-computed');
    const large = await size(w, 'Large', '299.00');
    await save(w, large, { manualCost: '100', costRuleMode: 'fixed_markup', costRuleValue: '99', activeSource: 'cost_rule', inheritMainPrice: true });
    expect(await offers(w, large)).toEqual(['299.00', '199.00']);
    expect((await ruleOf(w, large))!.inherit).toBe(false);
  });

  it('copy on with the price left as filled in, blank, or typed as the main price: it follows the main price', async () => {
    const w = await world('copy-on');
    for (const manualPrice of ['299.00', null, '199']) {
      const s = await size(w, `Size ${manualPrice}`, '299.00');
      expect(await save(w, s, { manualPrice, inheritMainPrice: true })).toEqual({ writtenPrice: '199.00', updatedVariationIds: [] });
      expect(await offers(w, s)).toEqual(['299.00', '199.00']);
      expect((await ruleOf(w, s))!.inherit).toBe(true);
    }
  });

  it('copy on when the main item has no price: the size keeps its price and stores inherit off', async () => {
    const w = await world('copy-on-no-main', null);
    const large = await size(w, 'Large', '299.00');
    expect((await save(w, large, { manualPrice: '299.00', inheritMainPrice: true })).writtenPrice).toBeNull();
    expect((await ruleOf(w, large))!.inherit).toBe(false);
  });

  it('typing only a cost writes no offer: a following size keeps following, an own-price size is stored as its own', async () => {
    const w = await world('size-cost-only');
    const regular = await size(w, 'Regular', '199.00');
    const large = await size(w, 'Large', '299.00');
    expect((await save(w, regular, { manualCost: '80', manualPrice: '199.00' })).writtenPrice).toBeNull();
    expect((await save(w, large, { manualCost: '90', manualPrice: '299.00' })).writtenPrice).toBeNull();
    expect(await offers(w, regular)).toEqual(['199.00']);
    expect(await offers(w, large)).toEqual(['299.00']);
    expect((await ruleOf(w, regular))!.inherit).toBe(true);
    expect((await ruleOf(w, large))!.inherit).toBe(false);
  });
});

describe('DEF-1111: the set_menu_price gate', () => {
  it('a person without it is refused on both entries and nothing is written', async () => {
    const w = await world('gate');
    const regular = await size(w, 'Regular', '199.00');
    await storedRule(w, w.main, { source: 'cost_rule', cost: '100', markup: '119' });
    const audits = await auditCount(w.orgId);
    const sizeRule = await ruleOf(w, regular); // setting its price kept the online one (T-797)

    expectSentence(await attempt(() => save(w, w.main, { manualCost: '50', manualPrice: '219' }, w.staff)), 'save');
    expectSentence(await attempt(() => apply(w, w.main, w.staff)), 'apply');

    expect(await offers(w, w.main)).toEqual(['199.00']);
    expect(await offers(w, regular)).toEqual(['199.00']);
    expect(await ruleOf(w, w.main)).toEqual({ inherit: true, source: 'cost_rule', cost: '100.00' });
    expect(await ruleOf(w, regular)).toEqual(sizeRule);
    expect(await auditCount(w.orgId)).toBe(audits);
  });
});
