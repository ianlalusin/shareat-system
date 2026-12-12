import { afterAll, describe, expect, it, vi } from 'vitest';

import { addFlavour, setAllowedFlavours, setPackageRefills, startFlavourList } from '@shareat/domain';
import { packageAllows } from '../../../../packages/domain/src/pos/refill-flavours';
import { asOrg, cast, ensureRoute, legacySwitchVariantOn, fd, plain, rawItem, rawRule, render, session, sql, uid, type Cast } from './t401-s4-common';

/**
 * T-672 audit fixes (3 Dec 2026): flavour wording, a link with no value rows, gate before field check, retired refills, "Customers will see" = what the tablet shows,
 * copy price to another store, move up/down. Each test names the mutant it kills.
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

async function station(c: Cast, name: string): Promise<string> {
  const [s] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, created_by) values (${c.orgId}, ${c.storeA}, ${uid(name)}, ${c.admin.personId}) returning id`;
  return s!.id;
}
async function route(c: Cast, itemId: string, stationId: string) {
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${c.orgId}, ${c.storeA}, ${itemId}, ${stationId}, ${c.admin.personId})`;
}
async function offer(c: Cast, variantId: string, amount?: string) {
  await asOrg(c.orgId, (tx) => legacySwitchVariantOn(c.admin, { storeId: c.storeA, variantId, prices: [amount === undefined ? {} : { amount }] }, tx));
}
async function refill(c: Cast, name: string, sortOrder: number, side: boolean) {
  const r = await rawItem(c, 'refill', name);
  await sql`update menu_items set sort_order = ${sortOrder}, refill_is_side = ${side} where id = ${r.itemId}`;
  return r;
}
async function livePrice(variantId: string, storeId: string): Promise<string | null> {
  const [r] = await sql<{ amount: string | null; withdrawn: boolean }[]>`select amount, withdrawn from menu_offers where variant_id = ${variantId} and store_id = ${storeId} and channel = 'store' order by effective_from desc, created_at desc limit 1`;
  return r && !r.withdrawn ? String(r.amount) : null;
}
async function refillIds(variantId: string): Promise<string[]> {
  return (await sql<{ refill_item_id: string }[]>`select refill_item_id from menu_package_refills where package_variant_id = ${variantId}`).map((r) => r.refill_item_id).sort();
}

async function world(hint: string) {
  const c = await cast(hint);
  const grill = await station(c, 'Meat');
  const pork = await refill(c, 'Pork', 20, false);
  const chicken = await refill(c, 'Chicken', 10, false);
  const rice = await refill(c, 'Rice', 30, true);
  for (const r of [pork, chicken, rice]) {
    await rawRule(c, r.variantId);
    await route(c, r.itemId, grill);
    await offer(c, r.variantId);
  }
  const ready = await rawItem(c, 'package', uid('Ready Feast'));
  const bare = await rawItem(c, 'package', uid('Bare Feast'));
  for (const p of [ready, bare]) await rawRule(c, p.variantId);
  await route(c, ready.itemId, grill);
  await route(c, bare.itemId, grill);
  await offer(c, ready.variantId, '349.00');
  await offer(c, bare.variantId, '299.00');
  await asOrg(c.orgId, (tx) => setPackageRefills(c.admin, { packageVariantId: ready.variantId, refillItemIds: [pork.itemId, chicken.itemId] }, tx));
  const [store] = await sql<{ name: string }[]>`select name from stores where id = ${c.storeA}`;
  return { c, grill, pork, chicken, rice, ready, bare, storeName: store!.name };
}
async function retire(w: Awaited<ReturnType<typeof world>>) {
  const { switchVariantOff } = await import('@shareat/domain');
  await asOrg(w.c.orgId, (tx) => switchVariantOff(w.c.admin, { storeId: w.c.storeA, variantId: w.chicken.variantId }, tx));
  await sql`update menu_items set status = 'retired' where id = ${w.chicken.itemId}`;
}
const windowOf = async (w: Awaited<ReturnType<typeof world>>, itemId: string) => plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'packages', edit: itemId } }));

describe('T-672 audit fix 1 - what "no flavours ticked" really does', () => {
  it('the window and the info line say: no flavour at the package start, refills keep each meat\'s own [kills: the old "guests are not asked" wording]', async () => {
    const w = await world('t672f-words');
    const t = await windowOf(w, w.ready.itemId);
    expect(t).toContain("None ticked: the package asks for no flavour, and refills offer each meat's own flavours. Ticked flavours also limit what refills offer.");
    expect(t).not.toContain('guests are not asked to pick');
  });
  it('the domain really does that: a package with no flavour links puts no limit on a refill\'s flavours [kills: the wording drifting from refill-flavours]', () => {
    expect(packageAllows([], { id: 'f1', name: 'Plain' })).toBe(true);
    expect(packageAllows([{ id: 'f2', name: 'Galbi' }], { id: 'f1', name: 'Plain' })).toBe(false);
  });
});

describe('T-672 audit fix 2 - a link with no value rows is every flavour', () => {
  it('shows every flavour as ticked and no "No flavours ticked" line [kills: counting value rows instead of the link]', async () => {
    const w = await world('t672f-every');
    await asOrg(w.c.orgId, (tx) => startFlavourList(w.c.admin, tx));
    const a = await asOrg(w.c.orgId, (tx) => addFlavour(w.c.admin, { name: uid('Plain') }, tx));
    const b = await asOrg(w.c.orgId, (tx) => addFlavour(w.c.admin, { name: uid('Galbi') }, tx));
    await asOrg(w.c.orgId, (tx) => setAllowedFlavours(w.c.admin, { variantId: w.ready.variantId, optionValueIds: [a.id, b.id], min: 1, max: 2 }, tx));
    await sql`delete from menu_option_link_values where link_id in (select id from menu_option_group_links where variant_id = ${w.ready.variantId})`;
    const row = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA } }));
    expect(row).toMatch(/2 refills · 2 flavours/);
    expect(await windowOf(w, w.ready.itemId)).not.toContain('No flavours ticked');
  });
  it('ticking flavours on a package that had none writes limits 1 to 3 clamped to the number ticked, and the save can set them [kills: limits not sent / not clamped]', async () => {
    const w = await world('t672f-limits');
    await asOrg(w.c.orgId, (tx) => startFlavourList(w.c.admin, tx));
    const fl = [];
    for (const n of ['Plain', 'Galbi', 'Garlic', 'Bulgogi']) fl.push(await asOrg(w.c.orgId, (tx) => addFlavour(w.c.admin, { name: uid(n) }, tx)));
    session.actor = w.c.admin;
    const { savePackageSetupAction } = await ACTIONS();
    const base = { storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.bare.variantId, variantId: [w.bare.variantId], section: ['flavours'] };
    expect((await savePackageSetupAction(fd({ ...base, flavourIds: [fl[0]!.id] }))).ok).toBe(true);
    const lim = async () => (await sql<{ min_selections: number; max_selections: number }[]>`select min_selections, max_selections from menu_option_group_links where variant_id = ${w.bare.variantId}`)[0];
    expect(await lim()).toMatchObject({ min_selections: 1, max_selections: 1 });
    expect((await savePackageSetupAction(fd({ ...base, flavourIds: fl.map((f) => f.id), flavourMin: '2', flavourMax: '4' }))).ok).toBe(true);
    expect(await lim()).toMatchObject({ min_selections: 2, max_selections: 4 });
  });
});

describe('T-672 audit fix 3 - the gate comes before the field check', () => {
  it('a person with no grant is refused by the capability, not told about a typo [kills: field check before the gate]', async () => {
    const w = await world('t672f-gate');
    const { quickPriceAction, quickSwitchAction, savePackageSetupAction } = await ACTIONS();
    session.actor = w.c.staff;
    const typo = await quickPriceAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, slot: 'all', amount: '12.345', bundle: '', extra: '' }));
    const fine = await quickPriceAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, slot: 'all', amount: '12.00', bundle: '', extra: '' }));
    expect(typo.ok).toBe(false);
    expect(fine.ok).toBe(false);
    if (!typo.ok && !fine.ok) expect(typo.error).toBe(fine.error);
    const sw = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.bare.variantId, mode: 'on', slot: 'all', amount: '1.234', bundle: '', extra: '' }));
    const swFine = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.bare.variantId, mode: 'on', slot: 'all', amount: '1.23', bundle: '', extra: '' }));
    if (!sw.ok && !swFine.ok) expect(sw.error).toBe(swFine.error);
    expect(sw.ok).toBe(false);
    const save = await savePackageSetupAction(fd({ storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.bare.variantId, variantId: [w.bare.variantId], section: ['price'], slot: 'all', amount: '9.999', bundle: '', extra: '' }));
    const saveFine = await savePackageSetupAction(fd({ storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.bare.variantId, variantId: [w.bare.variantId], section: ['price'], slot: 'all', amount: '9.99', bundle: '', extra: '' }));
    expect(save.ok).toBe(false);
    if (!save.ok && !saveFine.ok) expect(save.error).toBe(saveFine.error);
    expect(await livePrice(w.bare.variantId, w.c.storeA)).toBe('299.00');
  });
});

describe('T-672 audit fix 4 - retired refills', () => {
  it('counts and "Customers will see" use ACTIVE refills only [kills: counting a retired refill]', async () => {
    const w = await world('t672f-retired-count');
    await retire(w);
    const page = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA } }));
    expect(page).toMatch(/1 refill · 0 flavours/);
    const win = await windowOf(w, w.ready.itemId);
    expect(win).toMatch(/Customers will see\s*Pork/);
    expect(win).not.toMatch(/Customers will see[^]*Chicken[^]*Changes show/);
  });
  it('saving the refills section never re-sends a retired id: it is dropped and the note says so [kills: a retired id written back / silent drop]', async () => {
    const w = await world('t672f-retired-save');
    await retire(w);
    session.actor = w.c.admin;
    const { savePackageSetupAction } = await ACTIONS();
    const r = await savePackageSetupAction(fd({ storeId: w.c.storeA, itemId: w.ready.itemId, mainVariantId: w.ready.variantId, variantId: [w.ready.variantId], section: ['refills'], refillItemIds: [w.pork.itemId, w.chicken.itemId, w.rice.itemId] }));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (r.ok) {
      expect(r.message).toContain('Retired refill');
      expect(r.note).toMatch(/Retired refill .*Chicken.* removed/);
    }
    expect(await refillIds(w.ready.variantId)).toEqual([w.pork.itemId, w.rice.itemId].sort());
  });
});

describe('T-672 audit fix 5 - "Customers will see" is what the tablet shows here', () => {
  it('a refill with no station here is left out of the preview and named as hidden, in the row and in the window [kills: showing an unservable refill / hidden line dropped]', async () => {
    const w = await world('t672f-hidden');
    await sql`delete from kitchen_routes where menu_item_id = ${w.chicken.itemId}`;
    const line = `Hidden at ${w.storeName}: Chicken (no kitchen station)`;
    const page = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA } }));
    expect(page).toContain(line);
    expect(page).toMatch(/2 refills/);
    const win = await windowOf(w, w.ready.itemId);
    expect(win).toContain(line);
    expect(win).toMatch(/Customers will see\s*Pork\s*Hidden at/);
  });
  it('a refill that is switched off here is hidden too, with its own reason [kills: only the station case handled]', async () => {
    const w = await world('t672f-hidden-off');
    const { switchVariantOff } = await import('@shareat/domain');
    await asOrg(w.c.orgId, (tx) => switchVariantOff(w.c.admin, { storeId: w.c.storeA, variantId: w.pork.variantId }, tx));
    expect(plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA } }))).toContain(`Hidden at ${w.storeName}: Pork (not on)`);
  });
});

describe('T-672 audit fix 8 - the row menu', () => {
  it('Copy price writes the price at the OTHER store through the same gate [kills: wrong store / ungated copy]', async () => {
    const w = await world('t672f-copy');
    const { copyPriceToStoreAction } = await ACTIONS();
    const form = { storeId: w.c.storeB, variantId: w.ready.variantId, slot: 'all', amount: '349.00', bundle: '', extra: '' };
    session.actor = w.c.staff;
    // T-702: the copy switches the package on at the other store, so it needs a kitchen there.
    await ensureRoute(w.c, w.c.storeB, w.ready.itemId);
    expect((await copyPriceToStoreAction(fd(form))).ok).toBe(false);
    expect(await livePrice(w.ready.variantId, w.c.storeB)).toBeNull();
    session.actor = w.c.admin;
    const r = await copyPriceToStoreAction(fd(form));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(await livePrice(w.ready.variantId, w.c.storeB)).toBe('349.00');
    expect((await copyPriceToStoreAction(fd({ ...form, amount: '' }))).ok).toBe(false);
  });
  it('Move up changes the arranged order; the first item cannot move up; a person without manage_menu is refused [kills: no reorder / wrong direction / ungated]', async () => {
    const w = await world('t672f-move');
    await sql`update menu_items set sort_order = 100 where id = ${w.ready.itemId}`;
    await sql`update menu_items set sort_order = 200 where id = ${w.bare.itemId}`;
    const { movePackageAction } = await ACTIONS();
    const order = async () => (await sql<{ id: string; sort_order: number }[]>`select id, sort_order from menu_items where id in (${w.ready.itemId}, ${w.bare.itemId})`).sort((a, b) => a.sort_order - b.sort_order).map((r) => r.id);
    expect(await order()).toEqual([w.ready.itemId, w.bare.itemId]);
    session.actor = w.c.staff;
    expect((await movePackageAction(fd({ itemId: w.bare.itemId, direction: 'up' }))).ok).toBe(false);
    expect(await order()).toEqual([w.ready.itemId, w.bare.itemId]);
    session.actor = w.c.admin;
    expect((await movePackageAction(fd({ itemId: w.bare.itemId, direction: 'up' }))).ok).toBe(true);
    expect(await order()).toEqual([w.bare.itemId, w.ready.itemId]);
    expect((await movePackageAction(fd({ itemId: w.bare.itemId, direction: 'down' }))).ok).toBe(true);
    expect(await order()).toEqual([w.ready.itemId, w.bare.itemId]);
  });
});
