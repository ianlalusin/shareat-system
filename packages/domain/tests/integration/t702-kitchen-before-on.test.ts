/**
 * T-702 - an item cannot be switched ON without a kitchen (Ian, 12 Dec 2026). Spec: C:/shareat/702-spec.md R1-R4.
 * Against real PostgreSQL. Mutants run by hand (listed in the hand-back): check removed, inactive station counted, route not written on add.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { addStockItemToMenu, assertVariantHasKitchenToSwitchOn, switchVariantOff, switchVariantOn } from '@shareat/domain';

import { asOrg, attempt, cast, ensureRoute, ensureStation, expectSentence, rawItem, rawRule, sql, uid, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const said = (r: { message: string; error?: unknown }) => String((r.error as { userMessage?: unknown } | undefined)?.userMessage ?? r.message);
const NO_KITCHEN = /Pick a kitchen for .+ at .+ first, so its orders reach the kitchen screen\./;
const offers = async (storeId: string, variantId: string) => (await sql<{ id: string }[]>`select id from menu_offers where store_id = ${storeId} and variant_id = ${variantId}`).length;
const bare = async (c: Cast, type: 'a_la_carte' | 'package' | 'refill' = 'a_la_carte', addOn = false) => {
  const v = await rawItem(c, type);
  await rawRule(c, v.variantId);
  if (addOn) await sql`update menu_items set sold_in_package_session = true where id = ${v.itemId}`;
  return v;
};
const turnOn = (c: Cast, storeId: string, variantId: string) =>
  asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId, variantId, prices: [{ amount: '100.00' }] }, tx));
const noRoute = (storeId: string, itemId: string) => sql`delete from kitchen_routes where store_id = ${storeId} and menu_item_id = ${itemId}`;

describe('T-702 R1: the domain refuses ON without a kitchen', () => {
  it('1: an a la carte item, an add-on and a package with no route at the store are refused, and nothing is written', async () => {
    const c = await cast('t702-1');
    for (const [type, addOn] of [['a_la_carte', false], ['a_la_carte', true], ['package', false]] as const) {
      const v = await bare(c, type, addOn);
      const r = await attempt(() => turnOn(c, c.storeA, v.variantId));
      expect(r.failed).toBe(true);
      expect(said(r)).toMatch(NO_KITCHEN);
      expect(await offers(c.storeA, v.variantId)).toBe(0); // kills: the check removed / run after the write
    }
  });

  it('1b: a refill (free) with no route is refused too', async () => {
    const c = await cast('t702-1b');
    const v = await bare(c, 'refill');
    const r = await attempt(() => asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId: c.storeA, variantId: v.variantId, prices: [{}] }, tx)));
    expect(said(r)).toMatch(NO_KITCHEN);
    expect(await offers(c.storeA, v.variantId)).toBe(0);
  });

  it('1c: a route at ANOTHER store does not count', async () => {
    const c = await cast('t702-1c');
    const v = await bare(c);
    await ensureRoute(c, c.storeB, v.itemId);
    expect(said(await attempt(() => turnOn(c, c.storeA, v.variantId)))).toMatch(NO_KITCHEN);
  });

  it('2: a route to an INACTIVE station counts as none', async () => {
    const c = await cast('t702-2');
    const v = await bare(c);
    await ensureRoute(c, c.storeA, v.itemId);
    // The database normally refuses to retire a station that still has routes (same-store active FK); bypass it for this one statement to build the state the rule must survive.
    await sql.begin(async (t) => {
      await t`set local session_replication_role = replica`;
      await t`update kitchen_stations set status = 'retired' where store_id = ${c.storeA}`; // kills: an inactive station counted
    });
    const r = await attempt(() => turnOn(c, c.storeA, v.variantId));
    expect(r.failed).toBe(true);
    expect(said(r)).toMatch(NO_KITCHEN);
    expect(await offers(c.storeA, v.variantId)).toBe(0);
  });

  it('3: with a route to an active station it switches on as before', async () => {
    const c = await cast('t702-3');
    const v = await bare(c);
    await ensureRoute(c, c.storeA, v.itemId);
    expect((await turnOn(c, c.storeA, v.variantId)).written).toBe(1);
    expect(await offers(c.storeA, v.variantId)).toBe(1);
  });

  it('3b: the older Set-a-price path: a FIRST store price needs a kitchen, a re-price of an item already on does not (R4)', async () => {
    const c = await cast('t702-3b');
    const v = await bare(c);
    const check = () => attempt(() => asOrg(c.orgId, (tx) => assertVariantHasKitchenToSwitchOn(tx, c.orgId, { storeId: c.storeA, variantId: v.variantId })));
    expect(said(await check())).toMatch(NO_KITCHEN);
    await ensureRoute(c, c.storeA, v.itemId);
    await turnOn(c, c.storeA, v.variantId);
    await noRoute(c.storeA, v.itemId); // on, then no kitchen: an existing row
    expect((await check()).failed).toBe(false);
  });
});

describe('T-702 R4: existing rows are not touched', () => {
  it('4: an item already ON without a kitchen stays on, switches OFF fine, and needs a kitchen to switch ON again', async () => {
    const c = await cast('t702-4');
    const v = await bare(c);
    await ensureRoute(c, c.storeA, v.itemId);
    await turnOn(c, c.storeA, v.variantId);
    await noRoute(c.storeA, v.itemId);
    // re-pricing a row that is already live here is not a switch-on: it needs no kitchen
    expect((await asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId: c.storeA, variantId: v.variantId, prices: [{ amount: '120.00' }] }, tx))).written).toBe(1);
    expect((await asOrg(c.orgId, (tx) => switchVariantOff(c.superAdmin, { storeId: c.storeA, variantId: v.variantId }, tx))).withdrawn).toBe(1);
    expect(said(await attempt(() => turnOn(c, c.storeA, v.variantId)))).toMatch(NO_KITCHEN);
    await ensureRoute(c, c.storeA, v.itemId);
    expect((await turnOn(c, c.storeA, v.variantId)).written).toBe(1);
  });
});

describe('T-702 R3: "Add to the menu" asks the kitchen', () => {
  const stock = async (c: Cast) => {
    const code = `T${Math.random().toString(36).slice(2, 5).toUpperCase()}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`;
    const [r] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail, is_purchasable, status)
      values (${c.orgId}, ${code}, ${uid('Stock')}, 'raw_material', 'kg', ${c.admin.personId}, true, true, 'active') returning id`;
    return r!.id;
  };
  const menuCount = async (c: Cast) => (await sql<{ n: number }[]>`select count(*)::int as n from menu_items where org_id = ${c.orgId}`)[0]!.n;
  const routeCount = async (c: Cast) => (await sql<{ n: number }[]>`select count(*)::int as n from kitchen_routes where org_id = ${c.orgId}`)[0]!.n;

  it('5a: with a station it writes the item and its route together; the variant stays off with no price', async () => {
    const c = await cast('t702-5a');
    const itemId = await stock(c);
    const stationId = await ensureStation(c, c.storeA);
    const r = await asOrg(c.orgId, (tx) => addStockItemToMenu(tx, c.manager, { storeId: c.storeA, itemId, stationId }));
    const routes = await sql<{ station_id: string; store_id: string }[]>`select station_id, store_id from kitchen_routes where menu_item_id = ${r.menuItemId}`;
    expect(routes).toEqual([{ station_id: stationId, store_id: c.storeA }]); // kills: route not written on add
    expect(await offers(c.storeA, r.variantId)).toBe(0);
  });

  it('5b: without a station it is refused and leaves nothing', async () => {
    const c = await cast('t702-5b');
    const itemId = await stock(c);
    const r = await attempt(() => asOrg(c.orgId, (tx) => addStockItemToMenu(tx, c.manager, { storeId: c.storeA, itemId, stationId: '' })));
    expectSentence(r, 'no station');
    expect(said(r)).toMatch(/Pick a kitchen/);
    expect(await menuCount(c)).toBe(0);
    expect(await routeCount(c)).toBe(0);
  });

  it('5c: a retired station, or one of another store, is refused and leaves neither the item nor a route', async () => {
    const c = await cast('t702-5c');
    const itemId = await stock(c);
    const retired = await ensureStation(c, c.storeA);
    await sql`update kitchen_stations set status = 'retired' where id = ${retired}`;
    const other = await ensureStation(c, c.storeB);
    for (const stationId of [retired, other]) {
      expect((await attempt(() => asOrg(c.orgId, (tx) => addStockItemToMenu(tx, c.manager, { storeId: c.storeA, itemId, stationId })))).failed).toBe(true);
    }
    expect(await menuCount(c)).toBe(0);
    expect(await routeCount(c)).toBe(0);
  });

  it('5d: someone who may add (set_menu_price by grant) but may not write a route is refused by the kitchen gate, and nothing is left', async () => {
    const c = await cast('t702-5d');
    const itemId = await stock(c);
    const stationId = await ensureStation(c, c.storeA);
    const r = await attempt(() => asOrg(c.orgId, (tx) => addStockItemToMenu(tx, c.grantedStaff, { storeId: c.storeA, itemId, stationId })));
    expect(r.failed).toBe(true);
    expect(await menuCount(c)).toBe(0);
    expect(await routeCount(c)).toBe(0);
  });
});
