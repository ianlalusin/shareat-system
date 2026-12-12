import { afterAll, describe, expect, it, vi } from 'vitest';

import { addFlavour, allowedFlavoursOf, loadStoreMenu, setAllowedFlavours, setPackageRefills, startFlavourList } from '@shareat/domain';
import { asOrg, cast, legacySwitchVariantOn, fd, plain, rawItem, rawRule, render, session, sql, uid, type Cast } from './t401-s4-common';

/**
 * T-672 S3 - the Refills tab draws what the domain says, and each control writes through the SAME domain function (and gate) as the page it replaces.
 * Each test names the mutant it kills.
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
async function on(c: Cast, variantId: string) {
  await asOrg(c.orgId, (tx) => legacySwitchVariantOn(c.admin, { storeId: c.storeA, variantId, prices: [{}] }, tx));
}
async function refill(c: Cast, name: string, sortOrder: number, side: boolean) {
  const r = await rawItem(c, 'refill', name);
  await sql`update menu_items set sort_order = ${sortOrder}, refill_is_side = ${side} where id = ${r.itemId}`;
  return r;
}
async function isOnHere(c: Cast, variantId: string): Promise<boolean> {
  const [r] = await sql<{ withdrawn: boolean }[]>`select withdrawn from menu_offers where variant_id = ${variantId} and store_id = ${c.storeA} and channel = 'store' order by effective_from desc, created_at desc limit 1`;
  return !!r && !r.withdrawn;
}
async function isSide(itemId: string): Promise<boolean> {
  return (await sql<{ refill_is_side: boolean }[]>`select refill_is_side from menu_items where id = ${itemId}`)[0]!.refill_is_side;
}

/** Pork (meat, ready, flavoured, in 2 packages), Chicken (meat, on, NO station), Beef (meat, off), Rice (side, on, ready). One flavour list with two flavours. */
async function world(hint: string) {
  const c = await cast(hint);
  const grill = await station(c, 'Meat');
  const pork = await refill(c, 'Pork', 10, false);
  const chicken = await refill(c, 'Chicken', 20, false);
  const beef = await refill(c, 'Beef', 30, false);
  const rice = await refill(c, 'Rice', 40, true);
  for (const r of [pork, chicken, beef, rice]) await rawRule(c, r.variantId);
  for (const r of [pork, rice, beef]) await route(c, r.itemId, grill);
  for (const r of [pork, chicken, rice]) await on(c, r.variantId);
  await asOrg(c.orgId, (tx) => startFlavourList(c.admin, tx));
  const f1 = await asOrg(c.orgId, (tx) => addFlavour(c.admin, { name: uid('Plain') }, tx));
  const f2 = await asOrg(c.orgId, (tx) => addFlavour(c.admin, { name: uid('Bulgogi') }, tx));
  await asOrg(c.orgId, (tx) => setAllowedFlavours(c.admin, { menuItemId: pork.itemId, optionValueIds: [f1.id] }, tx));
  const p1 = await rawItem(c, 'package', uid('Feast One'));
  const p2 = await rawItem(c, 'package', uid('Feast Two'));
  await asOrg(c.orgId, async (tx) => {
    await setPackageRefills(c.admin, { packageVariantId: p1.variantId, refillItemIds: [pork.itemId, rice.itemId] }, tx);
    await setPackageRefills(c.admin, { packageVariantId: p2.variantId, refillItemIds: [pork.itemId] }, tx);
  });
  return { c, grill, pork, chicken, beef, rice, f1, f2, p1 };
}

describe('T-672 S3 - the Refills tab', () => {
  it('groups MEATS and SIDES, says Ready / Needs setup / Off per row, counts packages, and the tab shows its needs-setup count [kills: group split / status / package count / tab count]', async () => {
    const w = await world('t672s3-page');
    const html = await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'refills' } });
    const t = plain(html);
    expect(t).toContain('MEAT REFILLS · 1 per order');
    expect(t).toContain('OTHER REFILLS · keep a quantity');
    expect(t.indexOf('Pork')).toBeLessThan(t.indexOf('Chicken'));
    expect(t.indexOf('Beef')).toBeLessThan(t.indexOf('OTHER REFILLS · keep a quantity'));
    expect(t.indexOf('OTHER REFILLS · keep a quantity')).toBeLessThan(t.indexOf('Rice'));
    expect(t).toContain('in 2 packages');
    expect(t).toContain('in 1 package');
    expect(t).toContain('1 flavour');
    expect(t).toContain('Plain');
    expect(t).toContain('Needs setup · 1');
    expect(t).toContain('Refills 4 1 needs setup');
    expect(t).toContain('Pick a station');
    expect(html).toContain('aria-label="Search refills"');
  });

  it('the Needs-setup filter keeps only the refill that needs it [kills: filter not applied to refills]', async () => {
    const w = await world('t672s3-filter');
    const t = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'refills', show: 'needs' } }));
    expect(t).toContain('Chicken');
    expect(t).not.toContain('Rice');
    expect(t).not.toContain('MEAT REFILLS · 1 per order Pork');
  });

  it('Meat | Side flips the flag through editMenuItem; staff are refused by the same gate and nothing changes; a non-refill is refused [kills: flag not written / gate missing / any item accepted]', async () => {
    const w = await world('t672s3-kind');
    const { quickRefillKindAction } = await ACTIONS();
    session.actor = w.c.staff;
    const denied = await quickRefillKindAction(fd({ itemId: w.pork.itemId, kind: 'side' }));
    expect(denied.ok).toBe(false);
    expect(await isSide(w.pork.itemId)).toBe(false);
    session.actor = w.c.admin;
    expect((await quickRefillKindAction(fd({ itemId: w.pork.itemId, kind: 'side' }))).ok).toBe(true);
    expect(await isSide(w.pork.itemId)).toBe(true);
    expect((await quickRefillKindAction(fd({ itemId: w.pork.itemId, kind: 'meat' }))).ok).toBe(true);
    expect(await isSide(w.pork.itemId)).toBe(false);
    const wrong = await quickRefillKindAction(fd({ itemId: w.p1.itemId, kind: 'side' }));
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toMatch(/not a refill/i);
  });

  it('the refill switch turns it on with no price and off again; staff are refused [kills: free ignored / off not withdrawing / gate missing]', async () => {
    const w = await world('t672s3-switch');
    const { quickSwitchAction } = await ACTIONS();
    session.actor = w.c.staff;
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'on', free: '1' }))).ok).toBe(false);
    expect(await isOnHere(w.c, w.beef.variantId)).toBe(false);
    session.actor = w.c.admin;
    const r = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'on', free: '1' }));
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await isOnHere(w.c, w.beef.variantId)).toBe(true);
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'off' }))).ok).toBe(true);
    expect(await isOnHere(w.c, w.beef.variantId)).toBe(false);
  });

  it('the kitchen select on a refill routes it and clears "Pick a station" [kills: refill kitchen not wired]', async () => {
    const w = await world('t672s3-kitchen');
    const { quickKitchenAction } = await ACTIONS();
    session.actor = w.c.admin;
    expect((await quickKitchenAction(fd({ storeId: w.c.storeA, itemId: w.chicken.itemId, stationId: w.grill }))).ok).toBe(true);
    const t = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'refills' } }));
    expect(t).not.toContain('Pick a station');
    expect(t).toContain('Refills 4');
    expect(t).not.toContain('needs setup');
  });

  it('Edit saves the refill\'s flavours through setAllowedFlavours, none ticked removes the link (a plain refill); staff and non-refills are refused [kills: flavours not written / none = all / gate missing / any item accepted]', async () => {
    const w = await world('t672s3-flav');
    const { saveRefillFlavoursAction } = await ACTIONS();
    session.actor = w.c.staff;
    expect((await saveRefillFlavoursAction(fd({ itemId: w.pork.itemId, flavourIds: [w.f1.id, w.f2.id] }))).ok).toBe(false);
    expect((await asOrg(w.c.orgId, (tx) => allowedFlavoursOf(tx, w.c.orgId, { menuItemId: w.pork.itemId }))).optionValueIds).toEqual([w.f1.id]);
    session.actor = w.c.admin;
    expect((await saveRefillFlavoursAction(fd({ itemId: w.pork.itemId, flavourIds: [w.f1.id, w.f2.id] }))).ok).toBe(true);
    expect((await asOrg(w.c.orgId, (tx) => allowedFlavoursOf(tx, w.c.orgId, { menuItemId: w.pork.itemId }))).optionValueIds.sort()).toEqual([w.f1.id, w.f2.id].sort());
    expect((await saveRefillFlavoursAction(fd({ itemId: w.pork.itemId, flavourIds: [] }))).ok).toBe(true);
    expect((await asOrg(w.c.orgId, (tx) => allowedFlavoursOf(tx, w.c.orgId, { menuItemId: w.pork.itemId }))).linked).toBe(false);
    const wrong = await saveRefillFlavoursAction(fd({ itemId: w.p1.itemId, flavourIds: [w.f1.id] }));
    expect(wrong.ok).toBe(false);
  });
});

describe('T-672 S3 audit fixes', () => {
  const groupsOf = async (c: Cast, itemId: string) => {
    const menu = await asOrg(c.orgId, (tx) => loadStoreMenu(tx, c.orgId, c.storeA));
    return menu.menu.items.find((i) => i.id === itemId)!.variants.flatMap((v) => v.optionGroups);
  };
  const linked = async (c: Cast, itemId: string) => (await asOrg(c.orgId, (tx) => allowedFlavoursOf(tx, c.orgId, { menuItemId: itemId }))).linked;

  it('flipping a flavoured Meat to Side clears the flavour link in the same write, and the tablet offers no flavour for it [kills: stale link left / tablet still asks which flavour]', async () => {
    const w = await world('t672s3-flip-clear');
    const { quickRefillKindAction } = await ACTIONS();
    session.actor = w.c.admin;
    expect(await linked(w.c, w.pork.itemId)).toBe(true);
    expect((await groupsOf(w.c, w.pork.itemId)).length).toBe(1);
    expect((await quickRefillKindAction(fd({ itemId: w.pork.itemId, kind: 'side' }))).ok).toBe(true);
    expect(await isSide(w.pork.itemId)).toBe(true);
    expect(await linked(w.c, w.pork.itemId)).toBe(false);
    expect(await groupsOf(w.c, w.pork.itemId)).toEqual([]);
    const [a] = await sql<{ n: string }[]>`select count(*)::text n from audit_log where org_id = ${w.c.orgId} and action = 'menu.flavours_allowed_set' and entity_id = ${w.pork.itemId}`;
    expect(Number(a!.n)).toBeGreaterThanOrEqual(1);
  });

  it('a refusal in the flip changes nothing: staff change neither the kind nor the link [kills: flag and link written outside one gate]', async () => {
    const w = await world('t672s3-flip-atomic');
    const { quickRefillKindAction } = await ACTIONS();
    session.actor = w.c.staff;
    expect((await quickRefillKindAction(fd({ itemId: w.pork.itemId, kind: 'side' }))).ok).toBe(false);
    expect(await isSide(w.pork.itemId)).toBe(false);
    expect(await linked(w.c, w.pork.itemId)).toBe(true);
  });

  it('the domain refuses to give a side flavours, in plain words, and still lets a stale link be cleared [kills: side accepted flavours / clearing blocked]', async () => {
    const w = await world('t672s3-side-domain');
    const err = await asOrg(w.c.orgId, (tx) => setAllowedFlavours(w.c.admin, { menuItemId: w.rice.itemId, optionValueIds: [w.f1.id] }, tx)).then(() => null, (e: unknown) => e as { userMessage?: string });
    expect(err?.userMessage).toBe('A side has no flavours. Switch it to a meat first if guests should pick a flavour.');
    expect(await linked(w.c, w.rice.itemId)).toBe(false);
    expect((await asOrg(w.c.orgId, (tx) => setAllowedFlavours(w.c.admin, { menuItemId: w.rice.itemId, optionValueIds: [] }, tx))).changed).toBe(false);
  });

  it('the projection ignores a flavour link left on a side (belt and braces) [kills: projection trusts the link]', async () => {
    const w = await world('t672s3-side-projection');
    const [g] = await sql<{ id: string }[]>`select option_group_id id from menu_option_group_links where menu_item_id = ${w.pork.itemId} limit 1`;
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, status, created_by) values (${w.c.orgId}, ${g!.id}, ${w.rice.itemId}, 'active', ${w.c.admin.personId})`;
    expect(await linked(w.c, w.rice.itemId)).toBe(true);
    expect(await groupsOf(w.c, w.rice.itemId)).toEqual([]);
    expect((await groupsOf(w.c, w.pork.itemId)).length).toBe(1);
  });

  it('a non-refill id and a missing id are refused by the same guard in both actions [kills: guard skipped when the item is missing]', async () => {
    const w = await world('t672s3-guard');
    const { quickRefillKindAction, saveRefillFlavoursAction } = await ACTIONS();
    session.actor = w.c.admin;
    const missing = '99999999-9999-4999-8999-999999999999';
    for (const id of [missing, w.p1.itemId]) {
      expect((await quickRefillKindAction(fd({ itemId: id, kind: 'side' }))).ok).toBe(false);
      expect((await saveRefillFlavoursAction(fd({ itemId: id, flavourIds: [] }))).ok).toBe(false);
    }
  });

  it("the switch acts on ALL of a refill's variants at this store: on = all on, off = all off [kills: only the named variant switched]", async () => {
    const w = await world('t672s3-multi');
    const { quickSwitchAction } = await ACTIONS();
    session.actor = w.c.admin;
    const [v2] = await sql<{ id: string }[]>`insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, created_by) values (${w.c.orgId}, ${w.beef.itemId}, 'Large', false, 5, ${w.c.admin.personId}) returning id`;
    await rawRule(w.c, v2!.id);
    const both = [w.beef.variantId, v2!.id];
    const r = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'on', free: '1' }));
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    for (const v of both) expect(await isOnHere(w.c, v)).toBe(true);
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'off', free: '1' }))).ok).toBe(true);
    for (const v of both) expect(await isOnHere(w.c, v)).toBe(false);
  });

  it('a free switch on a store with dayparts turns the refill on, and staff are still refused first [kills: free path skipping the gate / refill refused at a dayparted store]', async () => {
    const w = await world('t672s3-dayparted');
    const { quickSwitchAction } = await ACTIONS();
    const all = [0, 1, 2, 3, 4, 5, 6];
    await sql`insert into menu_dayparts (org_id, store_id, name, days, start_time, end_time, created_by) values (${w.c.orgId}, ${w.c.storeA}, 'Lunch', ${all}, '06:00', '14:00', ${w.c.admin.personId}), (${w.c.orgId}, ${w.c.storeA}, 'Dinner', ${all}, '14:00', '23:59', ${w.c.admin.personId})`;
    session.actor = w.c.staff;
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'on', free: '1' }))).ok).toBe(false);
    session.actor = w.c.admin;
    const r = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.beef.variantId, mode: 'on', free: '1' }));
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(await isOnHere(w.c, w.beef.variantId)).toBe(true);
  });
});
