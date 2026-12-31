/**
 * T-797 - a price can be set while an item is not on sale, and the first price fills the other one. docs/tasks/797-price-fill.md. Real PostgreSQL.
 */
import { afterAll, describe, expect, it } from 'vitest';

import {
  applyFlaggedCostPrice,
  copySettingsToStore,
  createDaypart,
  keepMenuPrice,
  loadOffPrices,
  loadStoreMenu,
  loadStoreSells,
  saveVariantCostPricing,
  setMenuOffer,
  switchVariantOff,
  switchVariantOn,
  withdrawMenuOffer,
  type SaveVariantCostPricingInput,
  type SetMenuOfferInput,
} from '@shareat/domain';
import { menuRepo, type Tx } from '@shareat/db';

import { asOrg, attempt, auditCount, cast, ensureRoute, expectSentence, rawItem, rawRule, sql, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

type Channel = 'store' | 'online';
interface World extends Cast {
  itemId: string;
  v: string;
}

async function world(hint: string, itemType: 'a_la_carte' | 'package' = 'a_la_carte'): Promise<World> {
  const c = await cast(`t797-${hint}`);
  const item = await rawItem(c, itemType);
  await rawRule(c, item.variantId);
  await ensureRoute(c, c.storeA, item.itemId);
  await ensureRoute(c, c.storeB, item.itemId);
  return { ...c, itemId: item.itemId, v: item.variantId };
}

async function size(w: World, label: string): Promise<string> {
  const [v] = await sql<{ id: string }[]>`
    insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by)
    values (${w.orgId}, ${w.itemId}, ${label}, false, 1, 'active', ${w.admin.personId}) returning id`;
  await rawRule(w, v!.id);
  return v!.id;
}

const set = (w: World, channel: Channel, amount: string | null, over: Partial<SetMenuOfferInput> = {}) =>
  asOrg(w.orgId, (tx) => setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: w.v, channel, amount, ...over }, tx));
const withdraw = (w: World, channel: Channel) =>
  asOrg(w.orgId, (tx) => withdrawMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: w.v, channel }, tx));
const keep = (w: World, channel: Channel, amount: string | null, who: Cast['admin'] = w.admin) =>
  asOrg(w.orgId, (tx) => keepMenuPrice(who, { storeId: w.storeA, variantId: w.v, channel, amount }, tx));
const saveMain = (w: World, manualPrice: string | null, over: Partial<SaveVariantCostPricingInput> = {}) =>
  asOrg(w.orgId, (tx) =>
    saveVariantCostPricing(w.admin, { storeId: w.storeA, variantId: w.v, manualCost: null, costRuleMode: null, costRuleValue: null, activeSource: 'manual', manualPrice, ...over }, tx),
  );

const kept = async (w: World, variantId = w.v, storeId = w.storeA) => {
  const [r] = await sql<{ s: string | null; o: string | null }[]>`
    select kept_store_price::text as s, kept_online_price::text as o from menu_variant_pricing_rules where store_id = ${storeId} and variant_id = ${variantId}`;
  return { store: r?.s ?? null, online: r?.o ?? null };
};
const offerCount = async (w: World, channel: Channel, variantId = w.v) =>
  (await sql<{ n: number }[]>`select count(*)::int as n from menu_offers where store_id = ${w.storeA} and variant_id = ${variantId} and channel = ${channel}`)[0]!.n;
const liveAmount = (w: World, channel: Channel, variantId = w.v) =>
  asOrg(w.orgId, async (tx) => {
    const rows = await menuRepo.offersInForce(tx, w.storeA, await menuRepo.dbNow(tx));
    return rows.find((r) => r.variantId === variantId && r.channel === channel && !r.withdrawn)?.amount ?? null;
  });
const sells = (w: World) => asOrg(w.orgId, async (tx) => (await loadStoreSells(tx, w.orgId, w.storeA, [])).items.find((i) => i.itemId === w.itemId)!);
const slots = async (w: World) => (await sells(w)).variants[0]!.formSlots.map((s) => [s.daypartId, s.amount]);
const hour = (w: World, name: string, start: string, end: string) =>
  asOrg(w.orgId, (tx) => createDaypart(w.superAdmin, { storeId: w.storeA, name, days: [0, 1, 2, 3, 4, 5, 6], start, end }, tx));
const switchOff = (w: World) => asOrg(w.orgId, (tx) => switchVariantOff(w.superAdmin, { storeId: w.storeA, variantId: w.v }, tx));
const tomorrow = () => new Date(Date.now() + 86_400_000);
const offPrice = async (w: World) => (await asOrg(w.orgId, (tx) => loadOffPrices(tx, w.orgId, w.storeA, [w.v]))).get(w.v)!;

describe('the first price fills the other one', () => {
  it('a first store price keeps the online price and puts nothing on sale online', async () => {
    const w = await world('store-first');
    await set(w, 'store', '100.00');
    expect(await kept(w)).toEqual({ store: null, online: '100.00' });
    expect(await offerCount(w, 'online')).toBe(0);
  });

  it('a first online price keeps the store price and puts nothing on sale at the store', async () => {
    const w = await world('online-first');
    await set(w, 'online', '130.00');
    expect(await kept(w)).toEqual({ store: '130.00', online: null });
    expect(await offerCount(w, 'store')).toBe(0);
  });

  it('a scheduled first price fills too', async () => {
    const w = await world('scheduled-source');
    await set(w, 'store', '100.00', { effectiveFrom: tomorrow() });
    expect(await kept(w)).toEqual({ store: null, online: '100.00' });
  });

  it('a channel with a kept price keeps it', async () => {
    const w = await world('has-kept');
    await keep(w, 'online', '150');
    await set(w, 'store', '100.00');
    expect((await kept(w)).online).toBe('150.00');
  });

  it('a live channel is left alone', async () => {
    const w = await world('has-live');
    await set(w, 'online', '150.00');
    await set(w, 'store', '100.00');
    expect(await kept(w)).toEqual({ store: null, online: null });
    expect(await liveAmount(w, 'online')).toBe('150.00');
  });

  it('a channel that was live at a plain amount is left alone', async () => {
    const w = await world('last-live');
    await set(w, 'online', '150.00');
    await withdraw(w, 'online');
    await set(w, 'store', '100.00');
    expect((await kept(w)).online).toBeNull();
  });

  it('a channel with a scheduled price is left alone', async () => {
    const w = await world('has-scheduled');
    await set(w, 'online', '150.00', { effectiveFrom: tomorrow() });
    await sql`update menu_variant_pricing_rules set kept_store_price = null where variant_id = ${w.v}`;
    await set(w, 'store', '100.00');
    expect((await kept(w)).online).toBeNull();
  });

  it('a second change of one price never moves the other', async () => {
    const w = await world('copy-once');
    await set(w, 'store', '100.00');
    await set(w, 'store', '120.00');
    expect((await kept(w)).online).toBe('100.00');
  });

  it('an item once online as "same as store" and switched off is filled', async () => {
    const w = await world('same-as-store');
    await set(w, 'store', '100.00');
    await set(w, 'online', null, { pricingMode: 'percent_markup', markupPercent: '0' });
    expect((await kept(w)).online).toBeNull();
    await withdraw(w, 'online');
    await set(w, 'store', '120.00');
    expect((await kept(w)).online).toBe('120.00');
  });

  it('an online rule row fills nothing', async () => {
    const w = await world('rule-row');
    await set(w, 'online', null, { pricingMode: 'fixed_markup', fixedMarkupAmount: '5' });
    expect(await kept(w)).toEqual({ store: null, online: null });
  });

  it('a channel live as a price rule is left alone', async () => {
    const w = await world('live-rule');
    await set(w, 'online', null, { pricingMode: 'fixed_markup', fixedMarkupAmount: '5' });
    await set(w, 'store', '100.00');
    expect((await kept(w)).online).toBeNull();
  });

  it('an off item that sold by hour has a price: nothing is kept and its form still asks per menu hour', async () => {
    const w = await world('off-by-hour');
    const lunch = await hour(w, 'Lunch', '10:00', '14:00');
    const dinner = await hour(w, 'Dinner', '17:00', '21:00');
    await set(w, 'store', '90.00', { daypartId: lunch.id });
    await set(w, 'store', '120.00', { daypartId: dinner.id });
    await switchOff(w);
    await set(w, 'online', '150.00');
    expect((await kept(w)).store).toBeNull();
    expect((await offPrice(w)).store).toBeNull();
    expect((await slots(w)).sort()).toEqual([[lunch.id, '90.00'], [dinner.id, '120.00']].sort());
  });

  it('an off bundle has a price: nothing is kept and its form keeps the bundle', async () => {
    const w = await world('off-bundle');
    await set(w, 'store', '900.00', { bundleHeads: 3, extraHeadAmount: '200.00' });
    await withdraw(w, 'store');
    await set(w, 'online', '150.00');
    expect((await kept(w)).store).toBeNull();
    expect((await offPrice(w)).store).toBeNull();
    expect((await sells(w)).variants[0]!.formSlots).toMatchObject([{ daypartId: null, amount: '900.00', bundleHeads: 3 }]);
  });

  it('an all-day price older than the by-hour ones is not shown', async () => {
    const w = await world('stale-all-day');
    await set(w, 'store', '100.00');
    await withdraw(w, 'store');
    const lunch = await hour(w, 'Lunch', '10:00', '14:00');
    await set(w, 'store', '90.00', { daypartId: lunch.id });
    await switchOff(w);
    expect((await offPrice(w)).store).toBeNull();
  });

  it('the other store is untouched', async () => {
    const w = await world('other-store');
    await set(w, 'store', '100.00');
    expect(await kept(w, w.v, w.storeB)).toEqual({ store: null, online: null });
  });

  it('a package, a bundle price and a by-hour price fill nothing', async () => {
    const p = await world('package', 'package');
    await set(p, 'store', '400.00');
    await set(p, 'store', '900.00', { bundleHeads: 3, extraHeadAmount: '200.00' });
    expect(await kept(p)).toEqual({ store: null, online: null });
    const h = await world('by-hour');
    const lunch = await hour(h, 'Lunch', '10:00', '14:00');
    await set(h, 'store', '90.00', { daypartId: lunch.id });
    expect(await kept(h)).toEqual({ store: null, online: null });
  });
});

describe('sizes and copies', () => {
  it('each copied size fills its own online price', async () => {
    const w = await world('copied-sizes');
    const regular = await size(w, 'Regular');
    await saveMain(w, '199');
    expect(await liveAmount(w, 'store', regular)).toBe('199.00');
    expect(await kept(w, regular)).toEqual({ store: null, online: '199.00' });
  });

  it("a size with a kept store price is left alone by the main item's save and by its apply", async () => {
    const w = await world('size-kept');
    const party = await size(w, 'Party');
    await set(w, 'online', '250.00', { variantId: party });
    expect((await kept(w, party)).store).toBe('250.00');
    expect((await saveMain(w, '199')).updatedVariationIds).toEqual([]);
    await saveMain(w, null, { manualCost: '100', costRuleMode: 'fixed_markup', costRuleValue: '99', activeSource: 'cost_rule' });
    await sql`update menu_variant_pricing_rules set manual_cost = 150 where store_id = ${w.storeA} and variant_id = ${w.v}`;
    const applied = await asOrg(w.orgId, (tx) => applyFlaggedCostPrice(w.admin, { storeId: w.storeA, variantId: w.v }, tx));
    expect(applied).toEqual({ writtenPrice: '249.00', updatedVariationIds: [] });
    expect(await offerCount(w, 'store', party)).toBe(0);
    expect((await kept(w, party)).store).toBe('250.00');
  });

  it('copy from another store fills the target store only', async () => {
    const w = await world('copy');
    await set(w, 'store', '100.00');
    const before = await kept(w);
    await asOrg(w.orgId, (tx) =>
      copySettingsToStore(w.superAdmin, { kind: 'prices', sourceStoreId: w.storeA, targetStoreId: w.storeB, replace: false, approverPersonId: w.admin.personId }, tx),
    );
    expect(await kept(w, w.v, w.storeB)).toEqual({ store: null, online: '100.00' });
    expect(await kept(w)).toEqual(before);
  });
});

describe('the store screen', () => {
  it('off then on gives the same amount, as one all-day slot at a store with menu hours, for anyone who may price', async () => {
    const w = await world('off-on');
    await set(w, 'store', '100.00');
    await hour(w, 'Lunch', '10:00', '14:00');
    await hour(w, 'Dinner', '17:00', '21:00');
    await switchOff(w);
    expect(await slots(w)).toEqual([[null, '100.00']]);
    await asOrg(w.orgId, (tx) => switchVariantOn(w.managerA, { storeId: w.storeA, variantId: w.v, prices: [{ amount: '100.00' }] }, tx));
    expect(await liveAmount(w, 'store')).toBe('100.00');
  });

  it('a kept store price is the one slot, even for an item that had prices by hour', async () => {
    const w = await world('kept-slot');
    const lunch = await hour(w, 'Lunch', '10:00', '14:00');
    await set(w, 'store', '90.00', { daypartId: lunch.id });
    await switchOff(w);
    expect(await slots(w)).toEqual([[lunch.id, '90.00']]);
    await keep(w, 'store', '110');
    expect(await slots(w)).toEqual([[null, '110.00']]);
    expect((await sells(w)).variants[0]!.prefill).toBeNull();
  });

  it('an item never priced gets one slot; a package still gets one per menu hour', async () => {
    const w = await world('never-priced');
    await hour(w, 'Lunch', '10:00', '14:00');
    await hour(w, 'Dinner', '17:00', '21:00');
    expect(await slots(w)).toEqual([[null, null]]);
    const p = await world('never-priced-pkg', 'package');
    await hour(p, 'Lunch', '10:00', '14:00');
    await hour(p, 'Dinner', '17:00', '21:00');
    expect(await slots(p)).toHaveLength(2);
  });
});

describe('keepMenuPrice', () => {
  it('sets a price on a channel not on sale, fills the other, writes no offer and audits before and after', async () => {
    const w = await world('keep');
    await keep(w, 'online', '150', w.grantedStaff);
    expect(await kept(w)).toEqual({ store: '150.00', online: '150.00' });
    expect(await offerCount(w, 'store')).toBe(0);
    expect(await offerCount(w, 'online')).toBe(0);
    const [a] = await sql<{ before: unknown; after: unknown }[]>`
      select before, after from audit_log where org_id = ${w.orgId} and action = 'menu_offer_set'`;
    expect(a!.before).toMatchObject({ keptStorePrice: null, keptOnlinePrice: null });
    expect(a!.after).toMatchObject({ keptStorePrice: '150.00', keptOnlinePrice: '150.00' });
    await keep(w, 'online', ' ');
    expect(await kept(w)).toEqual({ store: '150.00', online: null });
  });

  it('a kept price puts the item on sale nowhere', async () => {
    const w = await world('nowhere');
    await keep(w, 'store', '150');
    const inForce = await asOrg(w.orgId, async (tx) => menuRepo.offersInForce(tx, w.storeA, await menuRepo.dbNow(tx)));
    expect(inForce.filter((r) => r.variantId === w.v)).toEqual([]);
    expect((await sells(w)).on).toBe(false);
    const menu = await asOrg(w.orgId, (tx) => loadStoreMenu(tx, w.orgId, w.storeA));
    expect(JSON.stringify(menu)).not.toContain(w.v);
  });

  it('refuses in words and writes nothing: no right, a live or scheduled price, a package, an item priced by hour now or before', async () => {
    const w = await world('keep-refusals');
    const p = await world('keep-refusals-pkg', 'package');
    const h = await world('keep-refusals-hour');
    const lunch = await hour(h, 'Lunch', '10:00', '14:00');
    await set(h, 'store', '90.00', { daypartId: lunch.id });
    await set(w, 'online', '150.00');
    await sql`update menu_variant_pricing_rules set kept_store_price = null where variant_id = ${w.v}`;
    const s = await world('keep-refusals-scheduled');
    await set(s, 'store', '100.00', { effectiveFrom: tomorrow() });
    const past = await world('keep-refusals-past-hour');
    const early = await hour(past, 'Lunch', '10:00', '14:00');
    await set(past, 'store', '90.00', { daypartId: early.id });
    await switchOff(past);
    const snapshot = async (x: World) => [
      await sql`select variant_id, kept_store_price, kept_online_price from menu_variant_pricing_rules where org_id = ${x.orgId} order by variant_id`,
      await auditCount(x.orgId),
    ];
    const cases: [string, World, () => Promise<unknown>][] = [
      ['no right', w, () => keep(w, 'store', '10', w.staff)],
      ['live channel', w, () => keep(w, 'online', '10')],
      ['package', p, () => keep(p, 'store', '10')],
      ['by hour', h, () => keep(h, 'online', '10')],
      ['scheduled', s, () => keep(s, 'store', '10')],
      ['by hour before, store', past, () => keep(past, 'store', '10')],
      ['by hour before, online', past, () => keep(past, 'online', '10')],
    ];
    for (const [name, x, run] of cases) {
      const before = await snapshot(x);
      expectSentence(await attempt(run), name);
      expect(await snapshot(x), name).toEqual(before);
    }
  });

  it.each(['switch', 'keep'] as const)('two connections, "%s" first: the live price stays and no price is kept', async (first) => {
    const w = await world(`race-${first}`);
    const gate = () => {
      let open!: () => void;
      const wait = new Promise<void>((r) => (open = r));
      return { open, wait };
    };
    const secondOpen = gate();
    const firstWrote = gate();
    const release = gate();
    const switchOn = (tx: Tx) => setMenuOffer(w.superAdmin, { storeId: w.storeA, variantId: w.v, channel: 'store', amount: '100.00' }, tx);
    const keeping = (tx: Tx) => keepMenuPrice(w.admin, { storeId: w.storeA, variantId: w.v, channel: 'store', amount: '70' }, tx);
    // The second transaction begins BEFORE the first writes, so its own now() is earlier than the price it must see.
    const second = attempt(() =>
      asOrg(w.orgId, async (tx) => {
        secondOpen.open();
        await firstWrote.wait;
        return first === 'switch' ? keeping(tx) : switchOn(tx);
      }),
    );
    await secondOpen.wait;
    const one = asOrg(w.orgId, async (tx) => {
      await (first === 'switch' ? switchOn(tx) : keeping(tx));
      firstWrote.open();
      await release.wait;
    });
    await firstWrote.wait;
    await new Promise((r) => setTimeout(r, 300));
    release.open();
    await one;
    const r = await second;
    expect(r.failed, r.message).toBe(first === 'switch');
    expect(await liveAmount(w, 'store')).toBe('100.00');
    expect((await kept(w)).store).toBeNull();
  });
});
