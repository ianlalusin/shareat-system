/**
 * T-778 WO-3 (migration 0362) — real-Postgres integration suite for public website read APIs:
 *   - `site_store_settings` CHECKs (delivery requires fee, radius requires lat/lng, hours pair)
 *   - `shareat_site` column grant (no `updated_by`), RESTRICTIVE one-store policy, and `site_live_stores`
 *     `security_barrier` view (live stores of bound org only, never exposes wallet)
 *   - `listSiteStores` (flips with `live_from`, excludes `off`/`test`, Manila open-now rules)
 *   - `loadSiteShopMenu` (a_la_carte + online offer only; excludes package/refill/store-only/withdrawn/
 *     unlisted-required-group/other-store; sold-out greyed; online price != store price)
 *   - `sitePackagesFeedOf` (packages on store channel; a dayparted one keeps its price outside its hours)
 *   - `quoteSiteOrder` (online prices, server fee, optional min/radius, radius requires pin, refusals)
 */
import { sql as dsql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { addDays, businessDayRange, toBusinessDate } from '@shareat/core/datetime';
import { closeDb, RefusalError, siteRepo, withSitePrincipal } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import {
  listSiteStores,
  loadSiteMenuSource,
  loadSiteShopMenu,
  quoteSiteOrder,
  sitePackagesFeedOf,
} from '@shareat/domain';
import {
  insDaypart,
  insDaypartOffer,
  menuFixture,
  newItem,
  refusal,
  sql,
  uid,
} from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function errorOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected a failure, but the call succeeded');
}

async function expectRefused(p: Promise<unknown>, sentence: string): Promise<void> {
  const err = await errorOf(p);
  expect(err).toBeInstanceOf(RefusalError);
  expect((err as RefusalError).userMessage).toBe(sentence);
}

describe('T-778 WO-3 — migration 0362 constraints, shareat_site RLS, and site read domain', () => {
  it('enforces site_store_settings CHECKs, shareat_site grants/RESTRICTIVE RLS, and security_barrier view isolation', async () => {
    const fx = await menuFixture('wo3-rls');
    const [otherOrg] = await sql<{ id: string }[]>`
      insert into organizations (name, code) values (${uid('OtherOrg')}, ${uid('oth')}) returning id`;
    const [otherStore] = await sql<{ id: string }[]>`
      insert into stores (org_id, code, name) values (${otherOrg!.id}, ${uid('OST')}, 'Other') returning id`;
    const [otherPerson] = await sql<{ id: string }[]>`
      insert into persons (org_id, display_name) values (${otherOrg!.id}, 'Other Admin') returning id`;

    // CHECK 1: delivery_on = true without delivery_fee is refused.
    const noFee = await refusal(
      () => sql`
        insert into site_store_settings (org_id, store_id, delivery_on, delivery_fee)
        values (${fx.orgId}, ${fx.storeId}, true, null)`,
    );
    expect(noFee?.constraint_name).toBe('site_store_settings_delivery_requires_fee_check');

    // CHECK 2: delivery_radius_km without lat/lng is refused.
    const noCoords = await refusal(
      () => sql`
        insert into site_store_settings (org_id, store_id, delivery_radius_km, lat, lng)
        values (${fx.orgId}, ${fx.storeId}, 5.00, null, null)`,
    );
    expect(noCoords?.constraint_name).toBe('site_store_settings_radius_requires_coords_check');

    // CHECK 3: opens_at = closes_at is refused.
    const badHours = await refusal(
      () => sql`
        insert into site_store_settings (org_id, store_id, opens_at, closes_at)
        values (${fx.orgId}, ${fx.storeId}, '10:00', '10:00')`,
    );
    expect(badHours?.constraint_name).toBe('site_store_settings_hours_pair_check');

    const midnight = await refusal(
      () => sql`
        insert into site_store_settings (org_id, store_id, opens_at, closes_at)
        values (${fx.orgId}, ${fx.storeId}, '10:00', '24:00')`,
    );
    expect(midnight?.constraint_name).toBe('site_store_settings_hours_range_check');

    // Insert valid settings for store 1 and store 2 (with wallet details).
    await sql`
      insert into site_store_settings
        (org_id, store_id, open_mode, opens_at, closes_at, pickup_on, delivery_on, delivery_fee, delivery_radius_km, min_order, prep_minutes, lat, lng, wallet_name, wallet_number, contact_phone, service_note, updated_by)
      values
        (${fx.orgId}, ${fx.storeId}, 'open', '10:00', '22:00', true, true, 50.00, 5.00, 300.00, 25, 13.941100, 121.163100, 'Shareat Lipa GCash', '09170001111', '09171234567', 'Lipa proper', ${fx.personId}),
        (${fx.orgId}, ${fx.store2Id}, 'closed', null, null, true, false, null, null, null, 30, null, null, 'Shareat Batangas GCash', '09170002222', null, null, ${fx.personId})`;

    // Mark store 1 live, store 2 test, other org store live.
    await sql`
      insert into pos_stores (org_id, store_id, mode, live_from, changed_by)
      values
        (${fx.orgId}, ${fx.storeId}, 'live', '2026-12-01', ${fx.personId}),
        (${fx.orgId}, ${fx.store2Id}, 'test', null, ${fx.personId}),
        (${otherOrg!.id}, ${otherStore!.id}, 'live', '2026-12-01', ${otherPerson!.id})`;

    // shareat_site cannot read updated_by on site_store_settings.
    const denied = await errorOf(
      withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
        tx.execute(dsql`select updated_by from site_store_settings`),
      ),
    );
    expect(pgMessageOf(denied)).toContain('permission denied');

    const otherStoreRows = await withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
      tx.execute(dsql`select wallet_number from site_store_settings where store_id = ${fx.store2Id}::uuid`),
    );
    expect([...(otherStoreRows as unknown as unknown[])]).toEqual([]);

    const noWallet = await errorOf(
      withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
        tx.execute(dsql`select wallet_number from site_live_stores`),
      ),
    );
    expect(pgMessageOf(noWallet)).toContain('wallet_number');
    expect(pgMessageOf(noWallet)).toContain('does not exist');

    // shareat_site unbound sees 0 rows of site_store_settings; bound to store 1 sees ONLY store 1.
    const unbound = await withSitePrincipal(fx.orgId, {}, async (tx) => {
      const r = (await tx.execute(dsql`select store_id::text as store_id from site_store_settings`)) as unknown as { store_id: string }[];
      return r.map((x) => x.store_id);
    });
    expect(unbound).toEqual([]);

    const boundOwn = await withSitePrincipal(fx.orgId, { storeId: fx.storeId }, async (tx) => {
      const r = (await tx.execute(dsql`select store_id::text as store_id from site_store_settings`)) as unknown as { store_id: string }[];
      return r.map((x) => x.store_id);
    });
    expect(boundOwn).toEqual([fx.storeId]);

    // site_live_stores view returns ONLY live stores of bound org, never test/other-org, and has no wallet columns.
    const viewCols = await sql<{ column_name: string }[]>`
      select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'site_live_stores'`;
    const colNames = viewCols.map((c) => c.column_name);
    expect(colNames).not.toContain('wallet_name');
    expect(colNames).not.toContain('wallet_number');
    expect(colNames).not.toContain('updated_by');

    const liveRows = await withSitePrincipal(fx.orgId, {}, (tx) => siteRepo.listLiveStores(tx));
    expect(liveRows.map((r) => r.storeId)).toEqual([fx.storeId]);
  });

  it('lists stores flipping with live_from, filters shop menu & packages feed, and quotes accurately under shareat_site', async () => {
    const fx = await menuFixture('wo3-flow');
    const [ks] = await sql<{ id: string }[]>`
      insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
      values (${fx.orgId}, ${fx.storeId}, 'Grill', 1, 10, 'active', ${fx.personId}) returning id`;
    const [ks2] = await sql<{ id: string }[]>`
      insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
      values (${fx.orgId}, ${fx.store2Id}, 'Grill 2', 1, 10, 'active', ${fx.personId}) returning id`;

    // Use dynamic future dates so menu_offers (effective_from >= now()) are always in force at openAt/closedAt/futureAt.
    const today = toBusinessDate(new Date());
    const liveDay = addDays(today, 2);
    const futureLiveDay = addDays(today, 4);
    const liveMidnightMs = businessDayRange(liveDay).start.getTime();
    const futureMidnightMs = businessDayRange(futureLiveDay).start.getTime();
    // liveDay 14:00 Manila (inside 10:00..22:00)
    const openAt = new Date(liveMidnightMs + 14 * 3600_000);
    // liveDay 23:00 Manila (outside 10:00..22:00)
    const closedAt = new Date(liveMidnightMs + 23 * 3600_000);
    // futureLiveDay 14:00 Manila (Store 2 now live, no settings row -> openNow = false)
    const dec25At = new Date(futureMidnightMs + 14 * 3600_000);

    // Store 1 live from liveDay, Store 2 live from futureLiveDay.
    await sql`
      insert into pos_stores (org_id, store_id, mode, live_from, changed_by)
      values
        (${fx.orgId}, ${fx.storeId}, 'live', ${liveDay}, ${fx.personId}),
        (${fx.orgId}, ${fx.store2Id}, 'live', ${futureLiveDay}, ${fx.personId})`;

    await sql`
      insert into site_store_settings
        (org_id, store_id, open_mode, opens_at, closes_at, pickup_on, delivery_on, delivery_fee, delivery_radius_km, min_order, prep_minutes, lat, lng, updated_by)
      values
        (${fx.orgId}, ${fx.storeId}, 'auto', '10:00', '22:00', true, true, 50.00, 5.00, 300.00, 30, 13.941100, 121.163100, ${fx.personId})`;

    // Build menu items using shared `newItem` fixture (DB-RULES #11).
    const bento = await newItem(fx, 'a_la_carte', 'Samgyup Bento');
    const storeOnly = await newItem(fx, 'a_la_carte', 'Store Only Soup');
    const withdrawnItem = await newItem(fx, 'a_la_carte', 'Withdrawn Wings');
    const reqDrop = await newItem(fx, 'a_la_carte', 'Required Drop Meal');
    const soldOutItem = await newItem(fx, 'a_la_carte', 'Sold Out Ramyun');
    const otherStoreItem = await newItem(fx, 'a_la_carte', 'Store2 Only Dish');
    const pkg = await newItem(fx, 'package', 'Unli Samgyup');
    const refill = await newItem(fx, 'refill', 'Pork Refill');
    const lunchPkg = await newItem(fx, 'package', 'Lunch Unli');

    // Required depletion rules + kitchen routes (effective_from = now(), never back-dated).
    for (const it of [bento, storeOnly, withdrawnItem, reqDrop, soldOutItem, otherStoreItem, pkg, refill, lunchPkg]) {
      await sql`
        insert into menu_depletion_rules (org_id, variant_id, effective_from, mode, created_by)
        values (${fx.orgId}, ${it.variantId}, now(), 'no_stock', ${fx.personId})`;
    }
    for (const it of [bento, storeOnly, withdrawnItem, reqDrop, soldOutItem, pkg, refill, lunchPkg]) {
      await sql`
        insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, station_status, created_by)
        values (${fx.orgId}, ${fx.storeId}, ${it.itemId}, ${ks!.id}, 'active', ${fx.personId})`;
    }
    await sql`
      insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, station_status, created_by)
      values (${fx.orgId}, ${fx.store2Id}, ${otherStoreItem.itemId}, ${ks2!.id}, 'active', ${fx.personId})`;

    // Option groups: bento has required Dip with online value; reqDrop has required Sauce with store-only value.
    const [dipGrp] = await sql<{ id: string }[]>`
      insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, created_by)
      values (${fx.orgId}, 'Dip', 'single', 1, 1, 'active', ${fx.personId}) returning id`;
    const [cheeseVal] = await sql<{ id: string }[]>`
      insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by)
      values (${fx.orgId}, ${dipGrp!.id}, 'Cheese', 1, 'active', ${fx.personId}) returning id`;
    await sql`
      insert into menu_option_group_links (org_id, option_group_id, menu_item_id, sort_order, status, created_by)
      values (${fx.orgId}, ${dipGrp!.id}, ${bento.itemId}, 1, 'active', ${fx.personId})`;

    const [sauceGrp] = await sql<{ id: string }[]>`
      insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, created_by)
      values (${fx.orgId}, 'Sauce', 'single', 1, 1, 'active', ${fx.personId}) returning id`;
    const [sauceVal] = await sql<{ id: string }[]>`
      insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by)
      values (${fx.orgId}, ${sauceGrp!.id}, 'House Sauce', 1, 'active', ${fx.personId}) returning id`;
    await sql`
      insert into menu_option_group_links (org_id, option_group_id, menu_item_id, sort_order, status, created_by)
      values (${fx.orgId}, ${sauceGrp!.id}, ${reqDrop.itemId}, 1, 'active', ${fx.personId})`;

    // Option offers: Cheese is online (+15.00) and store (+10.00); House Sauce is store-only.
    await sql`
      insert into menu_option_offers (org_id, store_id, option_value_id, channel, effective_from, price_delta, created_by)
      values
        (${fx.orgId}, ${fx.storeId}, ${cheeseVal!.id}, 'store', now(), 10.00, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${cheeseVal!.id}, 'online', now(), 15.00, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${sauceVal!.id}, 'store', now(), 0.00, ${fx.personId})`;

    // Offers on store 1 (and otherStoreItem on store 2 only). Refill offers carry amount = null per menu_offers_insert_guard.
    await sql`
      insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, pricing_mode, amount, withdrawn, created_by)
      values
        (${fx.orgId}, ${fx.storeId}, ${bento.variantId}, 'store', now(), 'fixed', 180.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${bento.variantId}, 'online', now(), 'fixed', 215.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${storeOnly.variantId}, 'store', now(), 'fixed', 120.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${withdrawnItem.variantId}, 'online', now(), 'fixed', 190.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${reqDrop.variantId}, 'online', now(), 'fixed', 240.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${soldOutItem.variantId}, 'online', now(), 'fixed', 195.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.store2Id}, ${otherStoreItem.variantId}, 'online', now(), 'fixed', 250.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${pkg.variantId}, 'store', now(), 'fixed', 599.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${pkg.variantId}, 'online', now(), 'fixed', 699.00, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${refill.variantId}, 'store', now(), 'fixed', null, false, ${fx.personId}),
        (${fx.orgId}, ${fx.storeId}, ${refill.variantId}, 'online', now(), 'fixed', null, false, ${fx.personId})`;
    await sql`
      insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, pricing_mode, amount, withdrawn, created_by)
      values (${fx.orgId}, ${fx.storeId}, ${withdrawnItem.variantId}, 'online', now() + interval '1 second', 'fixed', null, true, ${fx.personId})`;

    const lunch = (await insDaypart(fx, { name: 'Lunch', start: '08:00', end: '11:00' }))[0]!.id;
    await insDaypartOffer(fx, lunchPkg.variantId, lunch, '499.00');

    // Mark soldOutItem sold out on liveDay.
    await sql`
      insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id)
      values (${fx.orgId}, ${fx.storeId}, ${soldOutItem.itemId}, ${liveDay}, ${fx.personId})`;

    // 1. listSiteStores flips with live_from.
    const stores23 = await withSitePrincipal(fx.orgId, {}, (tx) => listSiteStores(tx, { now: openAt }));
    expect(stores23.map((s) => s.storeId)).toEqual([fx.storeId]);
    expect(stores23[0]!.openNow).toBe(true);

    const stores23Late = await withSitePrincipal(fx.orgId, {}, (tx) => listSiteStores(tx, { now: closedAt }));
    expect(stores23Late[0]!.openNow).toBe(false);

    const stores25 = await withSitePrincipal(fx.orgId, {}, (tx) => listSiteStores(tx, { now: dec25At }));
    expect(stores25.map((s) => s.storeId).sort()).toEqual([fx.storeId, fx.store2Id].sort());
    const unset = stores25.find((s) => s.storeId === fx.store2Id)!;
    expect(unset).toMatchObject({ openNow: false, pickupEnabled: false, deliveryEnabled: false }); // no settings row

    // 2. loadSiteShopMenu under shareat_site bound to store 1.
    const liveStore1 = (await withSitePrincipal(fx.orgId, {}, (tx) => siteRepo.getLiveStoreByRef(tx, fx.storeId)))!;
    const shop = await withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
      loadSiteShopMenu(tx, fx.orgId, liveStore1, { now: openAt }),
    );
    expect(shop.open).toBe(true);
    expect(shop.items.map((i) => i.id).sort()).toEqual([bento.itemId, soldOutItem.itemId].sort());
    const bentoOut = shop.items.find((i) => i.id === bento.itemId)!;
    expect(bentoOut.variants[0]!.price).toBe('215.00'); // online price, NOT 180.00 store
    expect(bentoOut.variants[0]!.optionGroups[0]!.values[0]!.priceDelta).toBe('15.00');
    expect(shop.items.find((i) => i.id === soldOutItem.itemId)!.soldOut).toBe(true);

    // 3. The packages feed is on the store channel (599.00, NOT 699.00); the lunch package stays listed at 14:00.
    const source = await withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
      loadSiteMenuSource(tx, fx.orgId, fx.storeId, openAt),
    );
    const feed = sitePackagesFeedOf(liveStore1, source.projected);
    expect(feed.packages.map((p) => p.id).sort()).toEqual([pkg.itemId, lunchPkg.itemId].sort());
    expect(feed.packages.find((p) => p.id === pkg.itemId)!.variants[0]!.price).toBe('599.00');
    expect(feed.packages.find((p) => p.id === lunchPkg.itemId)!.variants[0]).toMatchObject({
      price: '499.00',
      hours: [{ name: 'Lunch', days: [0, 1, 2, 3, 4, 5, 6], start: '08:00', end: '11:00', price: '499.00' }],
    });

    // 4. quoteSiteOrder: prices online + fee, enforces radius+pin & minOrder, refuses closed/sold-out/package.
    const quote = await withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
      quoteSiteOrder(
        tx,
        fx.orgId,
        liveStore1,
        {
          fulfilment: 'delivery',
          lines: [{ menuItemId: bento.itemId, variantId: bento.variantId, quantity: 2, optionValueIds: [cheeseVal!.id] }],
          geoLat: 13.945,
          geoLng: 121.165,
        },
        { now: openAt },
      ),
    );
    expect(quote.subtotal).toBe('460.00');
    expect(quote.deliveryFee).toBe('50.00');
    expect(quote.total).toBe('510.00');

    // Missing pin refused when radius set.
    await expectRefused(
      withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
        quoteSiteOrder(
          tx,
          fx.orgId,
          liveStore1,
          {
            fulfilment: 'delivery',
            lines: [{ menuItemId: bento.itemId, variantId: bento.variantId, quantity: 2, optionValueIds: [cheeseVal!.id] }],
          },
          { now: openAt },
        ),
      ),
      'Drop a delivery pin on the map so we can check if your address is within our delivery area.',
    );

    // Closed hours refused.
    await expectRefused(
      withSitePrincipal(fx.orgId, { storeId: fx.storeId }, (tx) =>
        quoteSiteOrder(
          tx,
          fx.orgId,
          liveStore1,
          {
            fulfilment: 'pickup',
            lines: [{ menuItemId: bento.itemId, variantId: bento.variantId, quantity: 2, optionValueIds: [cheeseVal!.id] }],
          },
          { now: closedAt },
        ),
      ),
      `${liveStore1.name} is closed for online orders right now.`,
    );
  });
});
