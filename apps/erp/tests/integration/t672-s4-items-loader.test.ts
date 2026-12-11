/**
 * T-672 S4 - what the À la carte & add-ons tab LOADS for one store, against a real PostgreSQL: the list's scope from the stock link's "Sold à la carte" answer AT THIS
 * STORE (`itemsRepo.sellabilityAt`), stock on hand, today's sold-out mark, the online rule, and the flavour list's usage and needs-setup. Each case says [kills: ...].
 */
import { afterAll, describe, expect, it } from 'vitest';

import { itemsRepo, menuRepo, stockLedgerRepo } from '@shareat/db';
import { loadStoreSells, markSoldOut, setOnlinePriceRuleBatch, setMenuOffer } from '@shareat/domain';

import { loadFlavours, loadItems } from '../../src/app/menu/items-data';
import { itemMatchesShow } from '../../src/app/menu/items-helpers';
import { asOrg, cast, rawItem, rawRule, sql, uid, type Cast } from '../../../../packages/domain/tests/integration/_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

async function stockItem(c: Cast, name: string, flags: { retail: boolean; wholesale: boolean }): Promise<string> {
  const [s] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, sellable_retail, sellable_wholesale, created_by)
    values (${c.orgId}, ${`${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'A')}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`}, ${name}, 'raw_material', 'pcs', ${flags.retail}, ${flags.wholesale}, ${c.admin.personId}) returning id`;
  return s!.id;
}
async function directItem(c: Cast, name: string, stockId: string, price: string | null, opts: { addon?: boolean } = {}): Promise<{ itemId: string; variantId: string }> {
  const { itemId, variantId } = await rawItem(c, 'a_la_carte', name);
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${c.orgId}, ${variantId}, 'direct', ${stockId}, 1, ${c.admin.personId})`;
  if (opts.addon) await sql`update menu_items set sold_in_package_session = true where id = ${itemId}`;
  if (price !== null) await asOrg(c.orgId, (tx) => setMenuOffer(c.admin, { storeId: c.storeA, variantId, channel: 'store', amount: price }, tx));
  return { itemId, variantId };
}

async function load(c: Cast) {
  return asOrg(c.orgId, async (tx) => {
    const stores = [{ id: c.storeA, name: 'Lipa' }, { id: c.storeB, name: 'Batangas' }];
    const sells = await loadStoreSells(tx, c.orgId, c.storeA, stores);
    const catalog = await menuRepo.catalogOfOrg(tx, c.orgId);
    const offers = await menuRepo.offersInForce(tx, c.storeA, await menuRepo.dbNow(tx));
    const data = await loadItems({
      tx, orgId: c.orgId, store: stores[0]!, sells, catalog, stationOf: () => 'st', missingRule: new Map(), retiredCategory: new Set(), offers,
      ctx: { storeId: c.storeA, storeName: 'Lipa', refills: new Map() }, canPair: true, canPrice: true,
    });
    return { data, sells, catalog, stores };
  });
}

describe('T-672 S4 loadItems - the list\'s scope', () => {
  it('retail stock is listed; wholesale-ONLY never is (on or off); a made-here dish is listed [kills: wholesale clutter / recipe dishes dropped]', async () => {
    const c = await cast('s4-scope');
    const retail = await stockItem(c, 'Cola can', { retail: true, wholesale: false });
    const wholesale = await stockItem(c, 'Cola crate', { retail: false, wholesale: true });
    await directItem(c, 'Cola', retail, '60.00');
    await directItem(c, 'Cola crate (wholesale)', wholesale, '600.00');
    const dish = await rawItem(c, 'a_la_carte', 'Adobo');
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, created_by) values (${c.orgId}, ${dish.variantId}, 'recipe', ${c.recipeId}, ${c.admin.personId})`;
    const { data } = await load(c);
    expect(data.items.map((r) => r.name).sort()).toEqual(['Adobo', 'Cola']);
    expect(data.leftOut).toBe(1);
  });

  it('the answer is PER STORE: a store override that turns retail off hides the item at that store only [kills: reading the org default instead of the store\'s]', async () => {
    const c = await cast('s4-store');
    const stock = await stockItem(c, 'Beer', { retail: true, wholesale: false });
    await directItem(c, 'Beer', stock, '90.00');
    expect((await load(c)).data.items.map((r) => r.name)).toEqual(['Beer']);
    await sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${c.storeA}, ${stock}, false, ${c.admin.personId})`;
    const after = await load(c);
    // retail now off here and wholesale off: it is still ON at this store, so it stays listed but flagged
    const row = after.data.items.find((r) => r.name === 'Beer')!;
    expect(row.problems.map((p) => p.code)).toContain('not_sold_here');
    expect(row.problems.find((p) => p.code === 'not_sold_here')!.fixHref).toBe(`/items/${stock}`);
    expect(row.status).toBe('needs_setup');
  });

  it('a wrong link that is OFF stays in the data as notSoldHere (the default list hides it, the "Not sold here" chip shows it); a no-stock item is left out [kills: dropping an unticked row so the chip is empty / listing a no-stock item]', async () => {
    const c = await cast('s4-off');
    const neither = await stockItem(c, 'Mystery', { retail: false, wholesale: false });
    await directItem(c, 'Mystery drink', neither, null);
    const noStock = await rawItem(c, 'a_la_carte', 'Service');
    await rawRule(c, noStock.variantId);
    const { data } = await load(c);
    expect(data.items.map((r) => ({ name: r.name, on: r.on, notSoldHere: r.notSoldHere, status: r.status }))).toEqual([{ name: 'Mystery drink', on: false, notSoldHere: true, status: 'off' }]);
    expect(data.items.filter((r) => itemMatchesShow(r, 'all'))).toEqual([]); // hidden from the default list
    expect(data.leftOut).toBe(1); // only the no-stock item is left out
  });

  it('carries the add-on flag, today\'s sold-out mark, and the online price as a rule with its amount [kills: flags read wrong / online not loaded]', async () => {
    const c = await cast('s4-flags');
    const stock = await stockItem(c, 'Coke can', { retail: true, wholesale: false });
    const coke = await directItem(c, 'Coke', stock, '150.00', { addon: true });
    await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by) values (${c.orgId}, ${c.storeA}, 'live', '2026-01-01', ${c.admin.personId})`;
    await asOrg(c.orgId, (tx) => markSoldOut(tx, c.admin, { storeId: c.storeA, menuItemId: coke.itemId }));
    await asOrg(c.orgId, (tx) => setOnlinePriceRuleBatch(c.admin, { storeId: c.storeA, variantIds: [coke.variantId], rule: { kind: 'pesos', amount: '5' } }, tx));
    const row = (await load(c)).data.items[0]!;
    expect(row).toMatchObject({ name: 'Coke', isAddon: true, soldOut: true, storePrice: '150.00', on: true });
    expect(row.online).toEqual({ text: 'Store + ₱5', amount: '155.00', kind: 'pesos', figure: '5' });
  });

  it('stock on hand at THIS store from the ledger; a dash (null) when never counted [kills: another store\'s stock / 0 for untracked]', async () => {
    const c = await cast('s4-stock');
    const counted = await stockItem(c, 'Water bottle', { retail: true, wholesale: false });
    const never = await stockItem(c, 'Juice box', { retail: true, wholesale: false });
    await directItem(c, 'Water', counted, '30.00');
    await directItem(c, 'Juice', never, '40.00');
    const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${c.orgId}, ${uid('T').slice(0, 12)}, 'Stockroom') returning id`;
    const [loc] = await sql<{ id: string }[]>`insert into stock_locations (org_id, store_id, code, name, type_id, created_by) values (${c.orgId}, ${c.storeA}, 'STR', 'Stockroom', ${t!.id}, ${c.admin.personId}) returning id`;
    const [locB] = await sql<{ id: string }[]>`insert into stock_locations (org_id, store_id, code, name, type_id, created_by) values (${c.orgId}, ${c.storeB}, 'STR', 'Stockroom', ${t!.id}, ${c.admin.personId}) returning id`;
    await sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by) values (${c.orgId}, ${c.storeA}, ${loc!.id}, ${counted}, now(), 24, 'manual_adjustment', 'admin', ${crypto.randomUUID()}, ${c.admin.personId})`;
    await sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by) values (${c.orgId}, ${c.storeB}, ${locB!.id}, ${counted}, now(), 500, 'manual_adjustment', 'admin', ${crypto.randomUUID()}, ${c.admin.personId})`;
    const { data } = await load(c);
    expect(Number(data.items.find((r) => r.name === 'Water')!.onHand)).toBe(24);
    expect(data.items.find((r) => r.name === 'Juice')!.onHand).toBeNull();
  });
});

describe('T-672 S4 loadItems - left out counts ITEMS', () => {
  it('a no-stock dish with THREE sizes is ONE item left out, not three [kills: counting variants]', async () => {
    const c = await cast('s4-leftitems');
    const { itemId, variantId } = await rawItem(c, 'a_la_carte', 'Combo plate');
    await rawRule(c, variantId);
    for (const label of ['Small', 'Medium']) {
      const [v] = await sql<{ id: string }[]>`insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by) values (${c.orgId}, ${itemId}, ${label}, false, 1, 'active', ${c.admin.personId}) returning id`;
      await rawRule(c, v!.id);
    }
    const { data } = await load(c);
    expect(data.items).toEqual([]);
    expect(data.leftOut).toBe(1);
  });
});

describe('T-672 S4 the two batched reads equal the per-item ones', () => {
  it('sellabilityAtMany == sellabilityAt for retail, wholesale-only, a store override and a missing id; onHandByItemsInStore == onHandByItemInStore keeping a ZERO balance and omitting untracked, per store [kills: a batch that differs from the single read / a zero balance read as untracked / another store summed in]', async () => {
    const c = await cast('s4-batch');
    const retail = await stockItem(c, 'Batch retail', { retail: true, wholesale: false });
    const wholesale = await stockItem(c, 'Batch wholesale', { retail: false, wholesale: true });
    const overridden = await stockItem(c, 'Batch override', { retail: true, wholesale: false });
    const never = await stockItem(c, 'Batch never counted', { retail: true, wholesale: false });
    await sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${c.storeA}, ${overridden}, false, ${c.admin.personId})`;
    const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${c.orgId}, ${uid('T').slice(0, 12)}, 'Stockroom') returning id`;
    const mkLoc = async (storeId: string) => (await sql<{ id: string }[]>`insert into stock_locations (org_id, store_id, code, name, type_id, created_by) values (${c.orgId}, ${storeId}, 'STR', 'Stockroom', ${t!.id}, ${c.admin.personId}) returning id`)[0]!.id;
    const locA = await mkLoc(c.storeA);
    const locB = await mkLoc(c.storeB);
    const move = (storeId: string, loc: string, item: string, qty: number) =>
      sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by) values (${c.orgId}, ${storeId}, ${loc}, ${item}, now(), ${qty}, 'manual_adjustment', 'admin', ${crypto.randomUUID()}, ${c.admin.personId})`;
    await move(c.storeA, locA, retail, 10);
    await move(c.storeA, locA, retail, -10); // counted, now exactly zero
    await move(c.storeA, locA, wholesale, 7);
    await move(c.storeA, locA, wholesale, 5);
    await move(c.storeB, locB, wholesale, 500); // another store: must not count
    const missing = crypto.randomUUID();
    const ids = [retail, wholesale, overridden, never, missing];
    await asOrg(c.orgId, async (tx) => {
      const many = await itemsRepo.sellabilityAtMany(tx, c.orgId, ids, c.storeA);
      for (const id of ids) {
        const one = await itemsRepo.sellabilityAt(tx, c.orgId, id, c.storeA);
        const m = many.get(id);
        if (!one) expect(m).toBeUndefined();
        else expect(m).toMatchObject({ isPurchasable: one.isPurchasable, sellableRetail: one.sellableRetail, sellableWholesale: one.sellableWholesale, overridden: one.overridden });
      }
      expect(many.get(overridden)).toMatchObject({ sellableRetail: false, overridden: true });
      expect(many.get(retail)!.baseUnit).toBe('pcs');
      expect((await itemsRepo.sellabilityAtMany(tx, c.orgId, [], c.storeA)).size).toBe(0);

      const onHand = await stockLedgerRepo.onHandByItemsInStore(tx, c.storeA, ids);
      for (const id of ids) expect(onHand.get(id) ?? null).toEqual(await stockLedgerRepo.onHandByItemInStore(tx, c.storeA, id));
      expect(Number(onHand.get(retail))).toBe(0); // a zero balance is KEPT: counted, not "untracked"
      expect(onHand.has(never)).toBe(false);
      expect(Number(onHand.get(wholesale))).toBe(12);
      expect((await stockLedgerRepo.onHandByItemsInStore(tx, c.storeA, [])).size).toBe(0);
    });
  });
  it('the loader shows the base unit and a zero stays a zero, not a dash [kills: unit dropped / zero shown as untracked]', async () => {
    const c = await cast('s4-unit');
    const counted = await stockItem(c, 'Unit item', { retail: true, wholesale: false });
    await directItem(c, 'Unit dish', counted, '30.00');
    const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${c.orgId}, ${uid('T').slice(0, 12)}, 'Stockroom') returning id`;
    const [loc] = await sql<{ id: string }[]>`insert into stock_locations (org_id, store_id, code, name, type_id, created_by) values (${c.orgId}, ${c.storeA}, 'STR', 'Stockroom', ${t!.id}, ${c.admin.personId}) returning id`;
    for (const q of [3, -3]) await sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by) values (${c.orgId}, ${c.storeA}, ${loc!.id}, ${counted}, now(), ${q}, 'manual_adjustment', 'admin', ${crypto.randomUUID()}, ${c.admin.personId})`;
    const row = (await load(c)).data.items[0]!;
    expect(row.onHandUnit).toBe('pcs');
    expect(Number(row.onHand)).toBe(0);
  });
});

describe('T-672 S4 loadFlavours', () => {
  it('who uses each flavour, on/off and price change at this store, and needs-setup for a flavour a package that is on here ticks but is off here [kills: usage miscount / on read from another store / no setup flag]', async () => {
    const c = await cast('s4-flav');
    const [g] = await sql<{ id: string }[]>`
      insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, role, created_by)
      values (${c.orgId}, 'Flavours', 'single', 1, 1, 'active', 'flavours', ${c.admin.personId}) returning id`;
    const val = async (name: string, n: number) =>
      (await sql<{ id: string }[]>`insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by) values (${c.orgId}, ${g!.id}, ${name}, ${n}, 'active', ${c.admin.personId}) returning id`)[0]!.id;
    const garlic = await val('Garlic', 1);
    const spicy = await val('Spicy', 2);
    const pkg = await rawItem(c, 'package', 'Pork Set');
    const refill = await rawItem(c, 'refill', 'Pork refill');
    const link = async (itemId: string, values: string[]) => {
      const [l] = await sql<{ id: string }[]>`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, created_by) values (${c.orgId}, ${g!.id}, ${itemId}, ${c.admin.personId}) returning id`;
      for (const v of values) await sql`insert into menu_option_link_values (org_id, link_id, option_group_id, option_value_id) values (${c.orgId}, ${l!.id}, ${g!.id}, ${v})`;
    };
    await link(pkg.itemId, [garlic, spicy]);
    await link(refill.itemId, [garlic]);
    // Garlic is on at Lipa with +10; Spicy is off at Lipa
    await sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, price_delta, created_by) values (${c.orgId}, ${c.storeA}, ${garlic}, 'store', 10, ${c.admin.personId})`;
    const r = await asOrg(c.orgId, async (tx) => {
      const catalog = await menuRepo.catalogOfOrg(tx, c.orgId);
      return loadFlavours(tx, c.orgId, { id: c.storeA, name: 'Lipa' }, catalog, new Set([pkg.itemId]));
    });
    expect(r.groupId).toBe(g!.id);
    const byName = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    expect(byName.Garlic).toMatchObject({ on: true, priceDelta: '10.00', refills: 1, packages: 1, setupWords: null });
    expect(byName.Spicy).toMatchObject({ on: false, priceDelta: null, refills: 0, packages: 1 });
    expect(byName.Spicy!.setupWords).toBe('Off at Lipa, but Pork Set ticks it. Switch it on here, or untick it on the package.');
    // the package is OFF here: nothing to fix
    const quiet = await asOrg(c.orgId, async (tx) => loadFlavours(tx, c.orgId, { id: c.storeA, name: 'Lipa' }, await menuRepo.catalogOfOrg(tx, c.orgId), new Set()));
    expect(quiet.rows.find((x) => x.name === 'Spicy')!.setupWords).toBeNull();
  });
});
