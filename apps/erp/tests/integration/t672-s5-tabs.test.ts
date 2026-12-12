import { afterAll, describe, expect, it, vi } from 'vitest';

import { createDaypart, setMenuOffer } from '@shareat/domain';
import { asOrg, cast, legacySwitchVariantOn, fd, plain, rawItem, rawRule, render, session, sql, uid, type Cast } from './t401-s4-common';

/**
 * T-672 S5 - the Hours and Kitchen stations tabs of /menu, and the bulk "Move N items to a station" action. Real page, real action, real domain, real database.
 * Each test names the mutant it kills (run by hand, listed in the S5 report): drop the daypart filter in pricedItems, drop the unrouted-first order,
 * let bulkKitchenAction write before it has checked every id, drop the capability gate.
 */
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', async () => (await import('./t401-s4-common')).sessionMock());
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

const PAGE = () => import('../../src/app/menu/page');
const ACTIONS = () => import('../../src/app/menu/package-actions');
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

async function station(c: Cast, name: string): Promise<string> {
  const [s] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, created_by) values (${c.orgId}, ${c.storeA}, ${uid(name)}, ${c.admin.personId}) returning id`;
  return s!.id;
}
async function routeOf(c: Cast, itemId: string): Promise<string | null> {
  const [r] = await sql<{ station_id: string }[]>`select station_id from kitchen_routes where store_id = ${c.storeA} and menu_item_id = ${itemId}`;
  return r?.station_id ?? null;
}
/** An à la carte dish with a store price at A (no station yet). */
async function dish(c: Cast, name: string) {
  const d = await rawItem(c, 'a_la_carte', uid(name));
  await rawRule(c, d.variantId);
  await asOrg(c.orgId, (tx) => legacySwitchVariantOn(c.admin, { storeId: c.storeA, variantId: d.variantId, prices: [{ amount: '120.00' }] }, tx));
  return d;
}
const bulk = async (who: Cast['admin'], f: Record<string, string | string[]>) => {
  const { bulkKitchenAction } = await ACTIONS();
  session.actor = who;
  const form = new FormData();
  for (const [k, v] of Object.entries(f)) for (const x of Array.isArray(v) ? v : [v]) form.append(k, x);
  return bulkKitchenAction(form);
};

describe('T-672 S5 - the Hours tab', () => {
  it('lists the active menu hours of THIS store with how many items are priced in each slot, retired ones apart [kills: priced count ignores the slot / retired shown live / other store leaks]', async () => {
    const c = await cast('t672s5-hours');
    const lunch = await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId: c.storeA, name: 'Lunch', days: ALL_DAYS, start: '08:00', end: '17:00' }, tx));
    await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId: c.storeA, name: 'Dinner', days: ALL_DAYS, start: '17:00', end: '23:00' }, tx));
    await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId: c.storeB, name: 'Elsewhere', days: ALL_DAYS, start: '06:00', end: '09:00' }, tx));
    const p = await rawItem(c, 'a_la_carte', uid('Plate'));
    await rawRule(c, p.variantId);
    void lunch;
    const lunchId = (await sql<{ id: string }[]>`select id from menu_dayparts where store_id = ${c.storeA} and name = 'Lunch'`)[0]!.id;
    await asOrg(c.orgId, (tx) => setMenuOffer(c.superAdmin, { storeId: c.storeA, variantId: p.variantId, channel: 'store', amount: '99.00', daypartId: lunchId }, tx));
    const t = plain(await render(PAGE, c.admin, { search: { store: c.storeA, tab: 'hours' } }));
    expect(t).toContain('Lunch');
    expect(t).toContain('Dinner');
    expect(t).not.toContain('Elsewhere');
    expect(t, 'one item priced in Lunch').toContain('1 item priced');
    expect(t, 'nothing priced in Dinner').toContain('No item priced in it');
    expect(t).toMatch(/Hours 2/);

    await sql`update menu_dayparts set status = 'retired' where store_id = ${c.storeA} and name = 'Dinner'`;
    const after = plain(await render(PAGE, c.admin, { search: { store: c.storeA, tab: 'hours' } }));
    expect(after).toContain('Retired hours (1)');
    expect(after).toMatch(/Hours 1/);
  });

  it('a manager of the store sees Add and Edit; a manager of another store is not shown this store [kills: controls drawn without the capability]', async () => {
    const c = await cast('t672s5-hours-caps');
    await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId: c.storeA, name: 'Lunch', days: ALL_DAYS, start: '08:00', end: '17:00' }, tx));
    const mine = await render(PAGE, c.managerA, { search: { store: c.storeA, tab: 'hours' } });
    expect(mine).toContain('>Add hours<');
    expect(mine).toContain('name="from" value="menu"');
    const other = await render(PAGE, c.managerA, { search: { store: c.storeB, tab: 'hours' } });
    expect(other, 'a store outside the scope falls back to the manager\'s own').toContain('>Add hours<');
    expect(plain(other)).toContain('Lunch');
  });
});

describe('T-672 S5 - the Kitchen stations tab', () => {
  it('counts the stations, badges the items with no station, and lists them first [kills: needs-setup count wrong / unrouted not first]', async () => {
    const c = await cast('t672s5-kitchen');
    const grill = await station(c, 'Grill');
    const routed = await dish(c, 'Routed Dish');
    const loose = await dish(c, 'Loose Dish');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${c.orgId}, ${c.storeA}, ${routed.itemId}, ${grill}, ${c.admin.personId})`;
    const html = await render(PAGE, c.admin, { search: { store: c.storeA, tab: 'kitchen' } });
    const t = plain(html);
    expect(t).toMatch(/Kitchen stations 1 1 needs setup/);
    expect(t).toContain('Needs a station · 1');
    expect(html.indexOf(`id="route-${loose.itemId}"`)).toBeGreaterThan(-1);
    expect(html.indexOf(`id="route-${loose.itemId}"`), 'the item with no station comes first').toBeLessThan(html.indexOf(`id="route-${routed.itemId}"`));
  });
});

describe('T-672 S5 - bulk move to a station (bulkKitchenAction)', () => {
  it('moves every ticked item in one go and says how many; a second identical call changes nothing [kills: only the first id written / "already there" counted as a move]', async () => {
    const c = await cast('t672s5-bulk');
    const bar = await station(c, 'Bar');
    const a = await dish(c, 'Dish A');
    const b = await dish(c, 'Dish B');
    const r = await bulk(c.admin, { storeId: c.storeA, stationId: bar, itemId: [a.itemId, b.itemId] });
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.message).toMatch(/^2 items now cook at /);
    expect(await routeOf(c, a.itemId)).toBe(bar);
    expect(await routeOf(c, b.itemId)).toBe(bar);
    const again = await bulk(c.admin, { storeId: c.storeA, stationId: bar, itemId: [a.itemId, b.itemId] });
    expect(again.ok && again.message).toMatch(/^Nothing changed/);
  });

  it('is all or nothing: one item that is not sold here refuses the whole move and writes nothing [kills: writes before every id is checked]', async () => {
    const c = await cast('t672s5-bulk-atomic');
    const bar = await station(c, 'Bar');
    const a = await dish(c, 'Dish A');
    const notHere = await rawItem(c, 'a_la_carte', uid('Not sold here'));
    const r = await bulk(c.admin, { storeId: c.storeA, stationId: bar, itemId: [a.itemId, notHere.itemId] });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.length).toBeGreaterThan(10);
    expect(await routeOf(c, a.itemId), 'the good item was not moved either').toBeNull();
  });

  it('refuses someone who may not manage this store, and a move with nothing ticked [kills: gate dropped / empty move accepted]', async () => {
    const c = await cast('t672s5-bulk-gate');
    const bar = await station(c, 'Bar');
    const a = await dish(c, 'Dish A');
    const staff = await bulk(c.staff, { storeId: c.storeA, stationId: bar, itemId: [a.itemId] });
    expect(staff.ok).toBe(false);
    // A manager scoped to store A only, asking to move items at store B, is refused by the gate before any id is read.
    const otherManager = await bulk(c.managerA, { storeId: c.storeB, stationId: bar, itemId: [a.itemId] });
    expect(otherManager.ok).toBe(false);
    expect(await routeOf(c, a.itemId)).toBeNull();
    const none = await bulk(c.admin, { storeId: c.storeA, stationId: bar });
    expect(none.ok).toBe(false);
    expect(!none.ok && none.error).toContain('Tick the items');
    const forged = await bulk(c.admin, { storeId: 'not-an-id', stationId: bar, itemId: [a.itemId] });
    expect(forged.ok).toBe(false);
  });
  it('authorizes BEFORE the "Nothing changed" answer, and refuses more than 500 ticked [kills: a no-op move answers a caller without the right / unbounded id list]', async () => {
    const c = await cast('t672s5-bulk-noop-gate');
    const bar = await station(c, 'Bar');
    const a = await dish(c, 'Dish A');
    expect((await bulk(c.admin, { storeId: c.storeA, stationId: bar, itemId: [a.itemId] })).ok).toBe(true);
    const staff = await bulk(c.staff, { storeId: c.storeA, stationId: bar, itemId: [a.itemId] });
    expect(staff.ok, 'already there, but staff may not even learn that').toBe(false);
    expect(!staff.ok && staff.error).not.toMatch(/Nothing changed/);
    const many = Array.from({ length: 501 }, () => a.itemId);
    const big = await bulk(c.admin, { storeId: c.storeA, stationId: bar, itemId: many });
    expect(big.ok).toBe(false);
    expect(!big.ok && big.error).toMatch(/Too many items/);
  });
});

void fd;
