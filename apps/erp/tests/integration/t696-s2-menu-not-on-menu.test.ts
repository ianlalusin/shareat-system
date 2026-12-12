import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * T-696 S2 - the Menu a la carte tab and "Add to the menu", against real PostgreSQL (docs/tasks/696-item-tick-screen.md R4, R4b, R5).
 *  - the LOADER: a stock item ticked "Sold a la carte" at ONE store that no variant depletes is a virtual `no_menu_row` Needs-setup row there and nowhere else;
 *    never for a service; gone once a direct variant exists; "Add" only for whoever holds set_menu_price at the store; unticked rows are hidden by default and shown under 'notsold'.
 *  - the ACTION: `addToMenuAction` called as the app calls it (session mocked to a real actor): the gate is the domain's.
 * Every test names the mutant it kills (C:/shareat/t696-mut2.mjs).
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));

import { can, type Actor } from '@shareat/auth';
import { closeDb, menuRepo } from '@shareat/db';
import { loadStoreSells, setItemTickAtStore, switchVariantOn } from '@shareat/domain';

import { itemMatchesShow } from '../../src/app/menu/items-helpers';
import { loadItems, type ItemRow } from '../../src/app/menu/items-data';
import { needsSetupCount } from '../../src/app/menu/setup-helpers';
import { asOrg, cast, ensureRoute, ensureStation, rawItem, sql, uid, type Cast } from '../../../../packages/domain/tests/integration/_fixtures/t401-s2-menu';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const code = () => `${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'A')}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`;
async function stockItem(c: Cast, o: { retail?: boolean; status?: string; name?: string } = {}): Promise<{ id: string; name: string }> {
  const [r] = await sql<{ id: string; name: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail, status)
    values (${c.orgId}, ${code()}, ${o.name ?? uid('Stock')}, 'raw_material', 'kg', ${c.admin.personId}, ${o.retail ?? false}, ${o.status ?? 'active'}) returning id, name`;
  return { id: r!.id, name: r!.name };
}
/** A store override of the a la carte flag (true = ticked here although the company default says otherwise). */
const override = (c: Cast, storeId: string, itemId: string, retail: boolean) =>
  sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${storeId}, ${itemId}, ${retail}, ${c.admin.personId})`;
async function directVariant(c: Cast, itemId: string, name: string) {
  const v = await rawItem(c, 'a_la_carte', name);
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${c.orgId}, ${v.variantId}, 'direct', ${itemId}, 1, ${c.admin.personId})`;
  return v;
}

/** The loader at ONE store, with `canPrice` answered by the real capability for `who` (as one-page-data does). */
async function load(c: Cast, storeId: string, who: Actor = c.superAdmin) {
  return asOrg(c.orgId, async (tx) => {
    const stores = [{ id: c.storeA, name: 'Lipa' }, { id: c.storeB, name: 'Batangas' }];
    const store = stores.find((s) => s.id === storeId)!;
    const sells = await loadStoreSells(tx, c.orgId, store.id, stores);
    const catalog = await menuRepo.catalogOfOrg(tx, c.orgId);
    const offers = await menuRepo.offersInForce(tx, store.id, await menuRepo.dbNow(tx));
    const canPrice = await can(tx, who, 'set_menu_price', { storeId: store.id });
    return loadItems({
      tx, orgId: c.orgId, store, sells, catalog, stationOf: () => 'st', missingRule: new Map(), retiredCategory: new Set(), offers,
      ctx: { storeId: store.id, storeName: store.name, refills: new Map() }, canPair: true, canPrice,
    });
  });
}
const virtualOf = (rows: ItemRow[]) => rows.filter((r) => r.virtual !== null);

describe('T-696 S2 loader - "Not on the menu yet" rows', () => {
  it('a ticked stock item with no variant is a no_menu_row Needs-setup row at THAT store only [kills: virtual row at the wrong store / the store override ignored]', async () => {
    const c = await cast('s2-store');
    const s = await stockItem(c, { retail: false });
    await override(c, c.storeA, s.id, true); // ticked at Lipa only; the company default is off
    const a = await load(c, c.storeA);
    const row = virtualOf(a.items).find((r) => r.itemId === s.id)!;
    expect(row).toBeDefined();
    expect(row).toMatchObject({ name: s.name, on: false, status: 'needs_setup', variantId: '', notSoldHere: false });
    expect(row.problems.map((p) => p.code)).toEqual(['no_menu_row']);
    expect(row.virtual).toMatchObject({ stockItemId: s.id, canAdd: true });
    expect(virtualOf((await load(c, c.storeB)).items).some((r) => r.itemId === s.id)).toBe(false);
    // an item ticked at the company level shows at every store
    const org = await stockItem(c, { retail: true });
    for (const st of [c.storeA, c.storeB]) expect(virtualOf((await load(c, st)).items).some((r) => r.itemId === org.id)).toBe(true);
  });

  it('not for an inactive item, nor one this store has unticked [kills: an untick or an inactive item still shown as "not on the menu yet"]', async () => {
    const c = await cast('s2-never');
    const inactive = await stockItem(c, { retail: true, status: 'inactive' });
    const off = await stockItem(c, { retail: true });
    await override(c, c.storeA, off.id, false);
    const ids = new Set(virtualOf((await load(c, c.storeA)).items).map((r) => r.itemId));
    expect(ids.has(inactive.id)).toBe(false);
    expect(ids.has(off.id)).toBe(false);
  });

  it('never for a service item, even if one were somehow sellable [kills: virtual row shown for a service item]', async () => {
    // The database refuses a sellable service (items_service_never_sold_check), so the check is lifted for a moment, the service item is made, and the check is put back.
    const c = await cast('s2-service');
    const name = uid('Rent');
    let sawService = false;
    let sawStock = false;
    const [stk] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail) values (${c.orgId}, ${code()}, ${uid('Pork')}, 'raw_material', 'kg', ${c.admin.personId}, true) returning id`;
    await sql`alter table items drop constraint items_service_never_sold_check`;
    try {
      const [svc] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail) values (${c.orgId}, ${code()}, ${name}, 'service', 'pcs', ${c.admin.personId}, true) returning id`;
      const rows = await asOrg(c.orgId, (tx) => menuRepo.retailItemsWithoutDirectVariant(tx, c.orgId, c.storeA));
      sawService = rows.some((r) => r.id === svc!.id);
      sawStock = rows.some((r) => r.id === stk!.id);
      await sql`delete from items where id = ${svc!.id}`;
    } finally {
      await sql`alter table items add constraint items_service_never_sold_check check (kind <> 'service' or (not sellable_retail and not sellable_wholesale))`;
    }
    expect(sawStock).toBe(true); // the read itself works in this setup
    expect(sawService).toBe(false);
  });

  it('gone once a direct variant exists (even a switched-off one); a RECIPE variant does not count as being on the menu [kills: virtual row stays after a direct variant exists / a recipe dish hiding the row]', async () => {
    const c = await cast('s2-gone');
    const s = await stockItem(c, { retail: true });
    expect(virtualOf((await load(c, c.storeA)).items).some((r) => r.itemId === s.id)).toBe(true);
    const dish = await rawItem(c, 'a_la_carte', uid('Dish'));
    const [rec] = await sql<{ id: string }[]>`insert into production_recipes (org_id, name, output_item_id, output_quantity, created_by) values (${c.orgId}, ${uid('Rec')}, ${s.id}, 1, ${c.admin.personId}) returning id`;
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${rec!.id}, ${s.id}, 1, 'kg')`;
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, quantity_per_sale, created_by) values (${c.orgId}, ${dish.variantId}, 'recipe', ${rec!.id}, 1, ${c.admin.personId})`;
    expect(virtualOf((await load(c, c.storeA)).items).some((r) => r.itemId === s.id)).toBe(true);
    await directVariant(c, s.id, s.name);
    const after = await load(c, c.storeA);
    expect(virtualOf(after.items).some((r) => r.itemId === s.id)).toBe(false);
    expect(after.items.some((r) => r.name === s.name && r.virtual === null)).toBe(true); // it is now an ordinary (Off) row
  });

  it('"Add" is offered to super admin, admin and manager (set_menu_price at the store) and NOT to staff [kills: Add shown to staff / canAdd ignored]', async () => {
    const c = await cast('s2-canadd');
    const s = await stockItem(c, { retail: true });
    const canAdd = async (who: Actor) => virtualOf((await load(c, c.storeA, who)).items).find((r) => r.itemId === s.id)!.virtual!.canAdd;
    expect(await canAdd(c.superAdmin)).toBe(true);
    expect(await canAdd(c.admin)).toBe(true);
    expect(await canAdd(c.manager)).toBe(true);
    expect(await canAdd(c.staff)).toBe(false);
  });

  it('the virtual rows come first, by name, and the tab badge counts them [kills: needsSetupCount ignoring virtual rows]', async () => {
    const c = await cast('s2-count');
    await stockItem(c, { retail: true, name: 'Bangus' });
    await stockItem(c, { retail: true, name: 'Atis' });
    const { items } = await load(c, c.storeA);
    expect(virtualOf(items).map((r) => r.name).filter((n) => n === 'Atis' || n === 'Bangus')).toEqual(['Atis', 'Bangus']);
    expect(needsSetupCount(items)).toBe(virtualOf(items).length);
    expect(items.slice(0, virtualOf(items).length).every((r) => r.virtual !== null)).toBe(true);
  });
});

describe('T-696 S2 loader - unticked rows are hidden, and reachable under "Not sold here"', () => {
  it('untick switches the row off; the default list hides it, the "notsold" chip shows it, "off" shows it [kills: default list shows notSoldHere rows / the chip empty]', async () => {
    const c = await cast('s2-untick');
    const s = await stockItem(c, { retail: true });
    const v = await directVariant(c, s.id, s.name);
    const [dp] = await sql<{ id: string }[]>`
      insert into menu_dayparts (org_id, store_id, name, days, start_time, end_time, created_by) values (${c.orgId}, ${c.storeA}, 'All day', '{0,1,2,3,4,5,6}', '00:00', '23:59', ${c.admin.personId}) returning id`;
    await ensureRoute(c, c.storeA, v.itemId); // T-702: no switch-on without a kitchen
    await asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId: c.storeA, variantId: v.variantId, prices: [{ daypartId: dp!.id, amount: '50.00' }] }, tx));
    const before = await load(c, c.storeA);
    expect(before.items.find((r) => r.variantId === v.variantId)).toMatchObject({ on: true, notSoldHere: false });
    await asOrg(c.orgId, (tx) => setItemTickAtStore(tx, c.superAdmin, { storeId: c.storeA, itemId: s.id, flag: 'retail', on: false }));
    const after = await load(c, c.storeA);
    const row = after.items.find((r) => r.variantId === v.variantId)!;
    expect(row).toMatchObject({ on: false, notSoldHere: true, status: 'off' });
    const pick = (show: Parameters<typeof itemMatchesShow>[1]) => after.items.filter((r) => itemMatchesShow(r, show)).map((r) => r.variantId);
    expect(pick('all')).not.toContain(v.variantId);
    expect(pick('notsold')).toEqual([v.variantId]);
    expect(pick('off')).toContain(v.variantId);
    expect(after.leftOut).toBe(0);
    // the other store is untouched: there the item is still ticked, so the row is an ordinary one
    expect((await load(c, c.storeB)).items.find((r) => r.variantId === v.variantId)?.notSoldHere).toBe(false);
  });
});

describe('T-696 S2 action - addToMenuAction', () => {
  const ACTION = () => import('../../src/app/menu/item-actions');
  async function add(c: Cast, who: Actor, storeId: string, itemId: string, stationId?: string) {
    const station = stationId ?? (await ensureStation(c, storeId)); // T-702: "Add to the menu" asks the kitchen
    h.actor = who;
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('itemId', itemId);
    fd.set('stationId', station);
    return (await ACTION()).addToMenuAction(fd);
  }
  const n = async (q: Promise<{ n: number }[]>): Promise<number> => Number((await q)[0]!.n);
  const counts = async (c: Cast, itemId: string) => ({
    items: await n(sql`select count(*)::int as n from menu_items where org_id = ${c.orgId}`),
    variants: await n(sql`select count(*)::int as n from menu_item_variants where org_id = ${c.orgId}`),
    direct: await n(sql`select count(*)::int as n from menu_depletion_rules where org_id = ${c.orgId} and mode = 'direct' and item_id = ${itemId}`),
    offers: await n(sql`select count(*)::int as n from menu_offers where org_id = ${c.orgId}`),
  });

  it('a manager at the store adds it: exactly one item, one variant, one direct rule, NO offer; the virtual row is then gone and the item is an Off row [kills: the action not calling the domain / an offer created / two items]', async () => {
    const c = await cast('s2-add');
    const s = await stockItem(c, { retail: true });
    const r = await add(c, c.manager, c.storeA, s.id);
    expect(r.ok).toBe(true);
    expect(await counts(c, s.id)).toEqual({ items: 1, variants: 1, direct: 1, offers: 0 });
    const after = await load(c, c.storeA);
    expect(virtualOf(after.items)).toEqual([]);
    expect(after.items.find((x) => x.name === s.name)).toMatchObject({ on: false, status: 'off', virtual: null });
  });

  it('a second press is refused in words and creates nothing more [kills: duplicate allowed]', async () => {
    const c = await cast('s2-twice');
    const s = await stockItem(c, { retail: true });
    expect((await add(c, c.manager, c.storeA, s.id)).ok).toBe(true);
    const again = await add(c, c.manager, c.storeA, s.id);
    expect(again.ok).toBe(false);
    expect((again as { error: string }).error).toContain('already on the menu');
    expect((await counts(c, s.id)).items).toBe(1);
  });

  it('staff is refused by a direct call, and a manager who does not hold the store is refused: nothing is written [kills: set_menu_price check skipped / held-store skipped]', async () => {
    const c = await cast('s2-refused');
    const s = await stockItem(c, { retail: true });
    expect((await add(c, c.staff, c.storeA, s.id)).ok).toBe(false);
    expect((await add(c, c.managerA, c.storeB, s.id)).ok).toBe(false); // managerA works at Lipa only
    expect(await counts(c, s.id)).toEqual({ items: 0, variants: 0, direct: 0, offers: 0 });
    expect((await add(c, c.managerA, c.storeA, s.id)).ok).toBe(true);
  });

  it('an item that is not ticked at the store is refused and nothing is written [kills: the not-ticked check removed]', async () => {
    const c = await cast('s2-notticked');
    const s = await stockItem(c, { retail: false });
    expect((await add(c, c.manager, c.storeA, s.id)).ok).toBe(false);
    expect(await counts(c, s.id)).toEqual({ items: 0, variants: 0, direct: 0, offers: 0 });
  });
});
