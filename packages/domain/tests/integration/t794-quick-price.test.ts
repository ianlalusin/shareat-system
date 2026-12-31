/**
 * T-794 - the menu list's two price boxes: `saveQuickStorePrice` (the counter price, keeping the saved cost rule) and the `own` online rule.
 * docs/tasks/794-menu-one-list.md. Real PostgreSQL.
 */
import { afterAll, describe, expect, it } from 'vitest';

import {
  createDaypart,
  keepMenuPrice,
  saveQuickStorePrice,
  saveVariantCostPricing,
  setMenuOffer,
  setOnlinePriceRuleBatch,
  switchVariantOff,
  type OnlineRule,
  type SaveVariantCostPricingInput,
} from '@shareat/domain';
import { menuRepo } from '@shareat/db';

import { asOrg, attempt, auditCount, cast, ensureRoute, expectSentence, rawItem, rawRule, sql, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

interface World extends Cast {
  itemId: string;
  v: string;
}

async function world(hint: string, itemType: 'a_la_carte' | 'package' = 'a_la_carte', name = 'Coke'): Promise<World> {
  const c = await cast(`t794-${hint}`);
  const item = await rawItem(c, itemType, name);
  await rawRule(c, item.variantId);
  await ensureRoute(c, c.storeA, item.itemId);
  return { ...c, itemId: item.itemId, v: item.variantId };
}
async function size(w: World, label: string): Promise<string> {
  const [v] = await sql<{ id: string }[]>`
    insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by)
    values (${w.orgId}, ${w.itemId}, ${label}, false, 1, 'active', ${w.admin.personId}) returning id`;
  await rawRule(w, v!.id);
  return v!.id;
}

const offer = (w: World, amount: string, over: { variantId?: string; channel?: 'store' | 'online'; daypartId?: string; bundleHeads?: number; extraHeadAmount?: string } = {}) =>
  asOrg(w.orgId, (tx) => setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: w.v, channel: 'store', amount, ...over }, tx));
const rulePrice = (w: World, over: Partial<SaveVariantCostPricingInput>) =>
  asOrg(w.orgId, (tx) =>
    saveVariantCostPricing(w.admin, { storeId: w.storeA, variantId: w.v, manualCost: null, costRuleMode: null, costRuleValue: null, activeSource: 'manual', manualPrice: null, ...over }, tx),
  );
const quick = (w: World, amount: string, variantId = w.v, who: Cast['admin'] = w.admin) =>
  asOrg(w.orgId, (tx) => saveQuickStorePrice(who, { storeId: w.storeA, variantId, amount }, tx));
const batch = (w: World, variantIds: string[], rule: OnlineRule, who: Cast['admin'] = w.admin, onlyIfOnline = false) =>
  asOrg(w.orgId, (tx) => setOnlinePriceRuleBatch(who, { storeId: w.storeA, variantIds, rule, onlyIfOnline }, tx));
const keep = (w: World, channel: 'store' | 'online', amount: string) =>
  asOrg(w.orgId, (tx) => keepMenuPrice(w.admin, { storeId: w.storeA, variantId: w.v, channel, amount }, tx));
const kept = async (w: World) =>
  (await sql<{ store: string | null; online: string | null }[]>`
    select kept_store_price::text as store, kept_online_price::text as online from menu_variant_pricing_rules where store_id = ${w.storeA} and variant_id = ${w.v}`)[0];

const live = (w: World, channel: 'store' | 'online', variantId = w.v, storeId = w.storeA) =>
  asOrg(w.orgId, async (tx) => {
    const rows = await menuRepo.offersInForce(tx, storeId, new Date(Date.now() + 5000));
    return rows.find((r) => r.variantId === variantId && r.channel === channel && !r.withdrawn) ?? null;
  });
const rule = async (w: World, variantId = w.v) => {
  const [r] = await sql<{ cost: string | null; mode: string | null; value: string | null; source: string; inherit: boolean }[]>`
    select manual_cost::text as cost, cost_rule_mode as mode, cost_rule_value::text as value, active_source as source, inherit_main_price as inherit
      from menu_variant_pricing_rules where store_id = ${w.storeA} and variant_id = ${variantId}`;
  return r ?? null;
};
const written = async (w: World) => {
  const [n] = await sql<{ offers: number; rules: number }[]>`
    select (select count(*)::int from menu_offers where org_id = ${w.orgId}) as offers,
           (select coalesce(max(extract(epoch from updated_at)), 0)::float from menu_variant_pricing_rules where org_id = ${w.orgId}) as rules`;
  return { ...n!, audit: await auditCount(w.orgId) };
};
const refused = async (w: World, run: () => Promise<unknown>, words: string) => {
  const before = await written(w);
  const r = await attempt(run);
  expectSentence(r, words);
  expect((r.error as { userMessage: string }).userMessage).toContain(words);
  expect(await written(w)).toEqual(before);
};

describe('saveQuickStorePrice', () => {
  it('saves the typed price and keeps the manual cost and markup of the rule [kills: the rule overwritten with blanks]', async () => {
    const w = await world('keep-rule');
    await offer(w, '100.00');
    await rulePrice(w, { manualCost: '40.00', costRuleMode: 'fixed_markup', costRuleValue: '25.00' });
    await quick(w, '120');
    expect((await live(w, 'store'))!.amount).toBe('120.00');
    expect(await rule(w)).toMatchObject({ cost: '40.00', mode: 'fixed_markup', value: '25.0000', source: 'manual' });
  });

  it('a percent markup with decimals survives [kills: the value rounded or refused]', async () => {
    const w = await world('keep-percent');
    await offer(w, '100.00');
    await rulePrice(w, { manualCost: '40.00', costRuleMode: 'percent_markup', costRuleValue: '37.5' });
    await quick(w, '120');
    expect(await rule(w)).toMatchObject({ mode: 'percent_markup', value: '37.5000' });
  });

  it('sizes that copy the main price move; one with its own price does not [kills: write around the cascade]', async () => {
    const w = await world('sizes');
    const copy = await size(w, 'Large');
    const own = await size(w, 'Jumbo');
    await offer(w, '100.00');
    await offer(w, '100.00', { variantId: copy });
    await offer(w, '180.00', { variantId: own });
    const r = await quick(w, '110');
    expect(r.updatedVariationIds).toEqual([copy]);
    expect((await live(w, 'store', copy))!.amount).toBe('110.00');
    expect((await live(w, 'store', own))!.amount).toBe('180.00');
  });

  it('a size given a different price stops copying [kills: inherit left on]', async () => {
    const w = await world('stops');
    const large = await size(w, 'Large');
    await offer(w, '100.00');
    await offer(w, '100.00', { variantId: large });
    await quick(w, '130', large);
    expect((await rule(w, large))!.inherit).toBe(false);
    await quick(w, '110');
    expect((await live(w, 'store', large))!.amount).toBe('130.00');
  });

  it('an unchanged price writes nothing [kills: a row and an audit on every blur]', async () => {
    const w = await world('same');
    await offer(w, '100.00');
    const before = await written(w);
    await quick(w, '100');
    expect(await written(w)).toEqual(before);
  });

  it('centavos and blank are refused in words [kills: the /prices rule skipped]', async () => {
    const w = await world('centavos');
    await offer(w, '100.00');
    await refused(w, () => quick(w, '100.50'), 'whole peso');
    await refused(w, () => quick(w, ''), 'price');
  });

  // An OFF item: the inner save is never reached, so only this function's own authorize() can give the permission refusal.
  it('refused without set_menu_price before it says anything about the item [kills: the outer gate dropped]', async () => {
    const w = await world('auth');
    const before = await written(w);
    const r = await attempt(() => quick(w, '120', w.v, w.staff));
    expect((r.error as Error).constructor.name).toBe('AuthorizationError');
    expect(await written(w)).toEqual(before);
  });

  it('refused for an item that is off [kills: switching an item on by typing]', async () => {
    const w = await world('off');
    await refused(w, () => quick(w, '120'), 'This item is off. Switch it on first.');
    await offer(w, '100.00');
    await asOrg(w.orgId, (tx) => switchVariantOff(w.superAdmin, { storeId: w.storeA, variantId: w.v }, tx));
    await refused(w, () => quick(w, '120'), 'This item is off. Switch it on first.');
  });

  it('refused for an item priced from cost [kills: the cost rule silently replaced]', async () => {
    const w = await world('cost');
    await rulePrice(w, { manualCost: '40.00', costRuleMode: 'fixed_markup', costRuleValue: '25.00', activeSource: 'cost_rule' });
    await refused(w, () => quick(w, '120'), 'cost');
  });

  it('refused for a price by menu hour [kills: one price written over the hours]', async () => {
    const w = await world('hour');
    const dp = await asOrg(w.orgId, (tx) => createDaypart(w.superAdmin, { storeId: w.storeA, name: 'Lunch', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '14:00' }, tx));
    await offer(w, '100.00', { daypartId: dp.id });
    await refused(w, () => quick(w, '120', w.v, w.superAdmin), 'menu hour');
  });

  it('refused for a bundle price [kills: a bundle flattened]', async () => {
    const w = await world('bundle', 'package', 'Feast');
    await offer(w, '900.00', { bundleHeads: 3, extraHeadAmount: '200.00' });
    await refused(w, () => quick(w, '120'), 'bundle');
  });
});

describe('the own online rule', () => {
  it('writes one fixed online row at that store only; the store price then changes and it stays [kills: own stored as a rule / both stores]', async () => {
    const w = await world('own');
    await offer(w, '100.00');
    await asOrg(w.orgId, (tx) => setMenuOffer(w.superAdmin, { storeId: w.storeB, variantId: w.v, channel: 'store', amount: '100.00' }, tx));
    const rows = async () => (await sql<{ s: string; m: string; a: string }[]>`select store_id as s, pricing_mode as m, amount::text as a from menu_offers where org_id = ${w.orgId} and channel = 'online'`);
    expect(await batch(w, [w.v], { kind: 'own', amount: '160' })).toEqual({ changed: 1, unchanged: 0 });
    expect(await rows()).toEqual([{ s: w.storeA, m: 'fixed', a: '160.00' }]);
    await quick(w, '200');
    expect((await live(w, 'online'))!.amount).toBe('160.00');
  });

  it('a rule row follows the new store price where an own price would not [kills: every row turned into an own price]', async () => {
    const w = await world('follow');
    await offer(w, '100.00');
    await batch(w, [w.v], { kind: 'pesos', amount: '5' });
    await quick(w, '200');
    expect((await live(w, 'online'))!.pricingMode).toBe('fixed_markup');
  });

  it('the same amount again writes nothing [kills: a row and audit per save]', async () => {
    const w = await world('own-again');
    await offer(w, '100.00');
    await batch(w, [w.v], { kind: 'own', amount: '160' });
    const before = await written(w);
    expect(await batch(w, [w.v], { kind: 'own', amount: '160.00' })).toEqual({ changed: 0, unchanged: 1 });
    expect(await written(w)).toEqual(before);
  });

  it('an amount equal to the store price stays an own price [kills: turned into Same as store]', async () => {
    const w = await world('own-equal');
    await offer(w, '100.00');
    await batch(w, [w.v], { kind: 'own', amount: '100' });
    expect((await live(w, 'online'))!.pricingMode).toBe('fixed');
  });

  it('refused without set_menu_price, at a bad amount and blank [kills: gate dropped / blank stored as 0]', async () => {
    const w = await world('own-bad');
    await offer(w, '100.00');
    const before = await written(w);
    expect((await attempt(() => batch(w, [w.v], { kind: 'own', amount: '160' }, w.staff))).failed).toBe(true);
    expect(await written(w)).toEqual(before);
    for (const amount of ['-1', 'abc', '', '  ']) {
      const r = await attempt(() => batch(w, [w.v], { kind: 'own', amount }));
      expectSentence(r, `amount ${JSON.stringify(amount)}`);
      expect(await written(w)).toEqual(before);
    }
  });

  it('refused on a package [kills: item type not checked]', async () => {
    const w = await world('own-pkg', 'package', 'Feast');
    await offer(w, '900.00');
    await refused(w, () => batch(w, [w.v], { kind: 'own', amount: '160' }), 'Only a la carte');
  });

  it('refused on an item priced by menu hour; one bad item in a batch writes nothing [kills: one amount written to every hour / per-item commit]', async () => {
    const w = await world('own-hour');
    const dp = await asOrg(w.orgId, (tx) => createDaypart(w.superAdmin, { storeId: w.storeA, name: 'Lunch', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '14:00' }, tx));
    await offer(w, '100.00', { daypartId: dp.id });
    const plain = await rawItem(w, 'a_la_carte', 'Water');
    await rawRule(w, plain.variantId);
    await ensureRoute(w, w.storeA, plain.itemId);
    await offer(w, '40.00', { variantId: plain.variantId });
    await refused(w, () => batch(w, [plain.variantId, w.v], { kind: 'own', amount: '160' }, w.superAdmin), 'menu hour');
  });
});

describe('the live online box on a page gone stale', () => {
  const words = 'This item is not online now. Reload the page.';
  it('refused when the item is offline, for own and for same, writing nothing [kills: the item put back online]', async () => {
    const w = await world('stale');
    await offer(w, '100.00');
    await refused(w, () => batch(w, [w.v], { kind: 'own', amount: '160' }, w.admin, true), words);
    await refused(w, () => batch(w, [w.v], { kind: 'same' }, w.admin, true), words);
  });
  it('switching off is not held back [kills: not_online refused]', async () => {
    const w = await world('stale-off');
    await offer(w, '100.00');
    expect(await batch(w, [w.v], { kind: 'not_online' }, w.admin, true)).toEqual({ changed: 0, unchanged: 1 });
  });
  it('allowed when the item is online [kills: every live edit refused]', async () => {
    const w = await world('stale-on');
    await offer(w, '100.00');
    await batch(w, [w.v], { kind: 'same' });
    expect(await batch(w, [w.v], { kind: 'own', amount: '160' }, w.admin, true)).toEqual({ changed: 1, unchanged: 0 });
    expect(await batch(w, [w.v], { kind: 'same' }, w.admin, true)).toEqual({ changed: 1, unchanged: 0 });
  });
});

describe('no price of zero', () => {
  const zero = 'The price must be greater than ₱0.';
  it('a kept price of zero is refused on both channels; a store price with centavos too [kills: an off item sold at 0 or with centavos]', async () => {
    const w = await world('kept-zero');
    await refused(w, () => keep(w, 'store', '0'), zero);
    await refused(w, () => keep(w, 'online', '0.00'), zero);
    await refused(w, () => keep(w, 'store', '99.50'), 'The price must be a whole peso amount (no centavos).');
  });
  it('online keeps centavos, the store price it filled may be saved again, blank clears [kills: old figures locked]', async () => {
    const w = await world('kept-centavos');
    await keep(w, 'online', '99.50');
    expect(await kept(w)).toEqual({ store: '99.50', online: '99.50' });
    await keep(w, 'store', '99.50');
    await keep(w, 'store', '');
    expect((await kept(w))!.store).toBeNull();
  });
  it('an own online price of zero is refused [kills: given away online]', async () => {
    const w = await world('own-zero');
    await offer(w, '100.00');
    await refused(w, () => batch(w, [w.v], { kind: 'own', amount: '0' }), zero);
  });
});
