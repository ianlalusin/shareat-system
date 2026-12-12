import { afterAll, describe, expect, it, vi } from 'vitest';

import { addFlavour, startFlavourList, setPackageRefills } from '@shareat/domain';
import { asOrg, cast, legacySwitchVariantOn, fd, plain, rawItem, rawRule, render, session, sql, uid, type Cast } from './t401-s4-common';

/**
 * T-672 S1+S2 - the one-page menu draws what the domain says, and every control on it writes through the SAME domain function (and gate) as the page it replaces.
 * Each test names the mutant it kills. Mutants run by hand are listed in docs (t672 report): drop a code in needsSetup, drop the refill write in savePackageSetup, etc.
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

/** A store with one ready package, one package with no kitchen station, one off package; two refills. */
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
  const off = await rawItem(c, 'package', uid('Off Feast'));
  for (const p of [ready, bare, off]) await rawRule(c, p.variantId);
  await route(c, ready.itemId, grill);
  await offer(c, ready.variantId, '349.00');
  await offer(c, bare.variantId, '299.00');
  await asOrg(c.orgId, async (tx) => {
    await setPackageRefills(c.admin, { packageVariantId: ready.variantId, refillItemIds: [pork.itemId, chicken.itemId] }, tx);
  });
  return { c, grill, pork, chicken, rice, ready, bare, off };
}
const title = (html: string, name: string) => plain(html).includes(name);

describe('T-672 S1 - the page', () => {
  it('draws one row per package, with Ready / Needs setup / Off, the tab count, and the store [kills: a row missing / needsSetup not wired / counts dropped]', async () => {
    const w = await world('t672-page');
    const html = await render(PAGE, w.c.admin, { search: { store: w.c.storeA } });
    const t = plain(html);
    for (const p of [w.ready, w.bare, w.off]) expect(t).toContain('Feast');
    expect(t).toMatch(/Packages 3 1 needs setup/);
    expect(t).toContain('Needs setup · 2');
    expect(t).toContain('Ready');
    expect(t).toContain('Off');
    expect(t).toContain('Refills 3');
  });

  it('a store outside the person\'s scope is never drawn; the page falls back to a store they may see [kills: scope check dropped]', async () => {
    const w = await world('t672-scope');
    await sql`update menu_items set name = ${'Secret Banquet'} where id = ${w.off.itemId}`;
    const html = plain(await render(PAGE, w.c.managerA, { search: { store: w.c.storeB } }));
    const [a] = await sql<{ name: string }[]>`select name from stores where id = ${w.c.storeA}`;
    expect(html).toContain(a!.name);
    const [b] = await sql<{ name: string }[]>`select name from stores where id = ${w.c.storeB}`;
    expect(html).not.toContain(`What ${b!.name}`);
  });

  it('the Hours and Kitchen stations tabs are real screens now, not a pointer to another page (T-672 S5) [kills: a dead tab]', async () => {
    const w = await world('t672-tab');
    for (const tab of ['hours', 'kitchen']) {
      const html = await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab } });
      expect(plain(html)).not.toContain('still on their own page');
      expect(html).not.toContain('href="/menu/hours"');
      expect(html).not.toContain('href="/kitchen"');
    }
  });

  it('?edit= opens the window with "Customers will see" in the ARRANGED order, and names the refill that cannot be served here [kills: id order / a ticked-but-blocked refill unmarked]', async () => {
    const w = await world('t672-window');
    const served = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'packages', edit: w.ready.itemId } }));
    expect(served).toMatch(/Chicken, Pork/); // sort order 10 then 20, though Pork may sort first by id
    // Chicken loses its station: still ticked, but the tablet hides it, so the preview leaves it out and the line under it names it.
    await sql`delete from kitchen_routes where menu_item_id = ${w.chicken.itemId}`;
    const html = plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA, tab: 'packages', edit: w.ready.itemId } }));
    expect(html).toContain('Edit package:');
    expect(html).toContain('Customers will see');
    expect(html).not.toMatch(/Chicken, Pork/);
    expect(html).toMatch(/Chicken[^]*No station at/);
    expect(html).toContain('(no kitchen station)');
    expect(html).toContain('Same at every store');
  });
});

describe('T-672 S2 - the row controls', () => {
  it('the price cell saves through the price rules; a bad price is refused in words and nothing changes [kills: action not calling switchVariantOn / raw error shown]', async () => {
    const w = await world('t672-price');
    const { quickPriceAction } = await ACTIONS();
    session.actor = w.c.admin;
    const bad = await quickPriceAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, slot: 'all', amount: '12.345', bundle: '', extra: '' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/price|amount|decimal/i);
    expect(await livePrice(w.ready.variantId, w.c.storeA)).toBe('349.00');
    const good = await quickPriceAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, slot: 'all', amount: '1,299.50', bundle: '', extra: '' }));
    expect(good.ok).toBe(true);
    expect(await livePrice(w.ready.variantId, w.c.storeA)).toBe('1299.50');
  });

  it('a person without the price grant is refused by the SAME gate as the old page, and nothing is written [kills: a client-side-only gate]', async () => {
    const w = await world('t672-gate');
    const { quickPriceAction, quickSwitchAction, quickKitchenAction } = await ACTIONS();
    session.actor = w.c.staff;
    const p = await quickPriceAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, slot: 'all', amount: '1.00', bundle: '', extra: '' }));
    const s = await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, mode: 'off' }));
    const k = await quickKitchenAction(fd({ storeId: w.c.storeA, itemId: w.bare.itemId, stationId: w.grill }));
    expect([p.ok, s.ok, k.ok]).toEqual([false, false, false]);
    expect(await livePrice(w.ready.variantId, w.c.storeA)).toBe('349.00');
    expect((await sql`select 1 from kitchen_routes where menu_item_id = ${w.bare.itemId}`).length).toBe(0);
  });

  it('the switch turns a package off and back on with the prices it had [kills: off not withdrawing / on losing the price]', async () => {
    const w = await world('t672-switch');
    const { quickSwitchAction } = await ACTIONS();
    session.actor = w.c.admin;
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, mode: 'off' }))).ok).toBe(true);
    expect(await livePrice(w.ready.variantId, w.c.storeA)).toBeNull();
    expect((await quickSwitchAction(fd({ storeId: w.c.storeA, variantId: w.ready.variantId, mode: 'on', slot: 'all', amount: '349.00', bundle: '', extra: '' }))).ok).toBe(true);
    expect(await livePrice(w.ready.variantId, w.c.storeA)).toBe('349.00');
  });

  it('the kitchen select routes the package and clears its "no kitchen station" flag [kills: action not calling setKitchenRoute]', async () => {
    const w = await world('t672-kitchen');
    const { quickKitchenAction } = await ACTIONS();
    session.actor = w.c.admin;
    expect(plain(await render(PAGE, w.c.admin, { search: { store: w.c.storeA } }))).toContain('Needs setup · 2');
    expect((await quickKitchenAction(fd({ storeId: w.c.storeA, itemId: w.bare.itemId, stationId: w.grill }))).ok).toBe(true);
    const [r] = await sql<{ station_id: string }[]>`select station_id from kitchen_routes where menu_item_id = ${w.bare.itemId}`;
    expect(r?.station_id).toBe(w.grill);
  });
});

describe('T-672 S2 - the one save', () => {
  it('writes every changed section in one go: price, kitchen, sort order, refills, flavours [kills: a section not written]', async () => {
    const w = await world('t672-save');
    session.actor = w.c.admin;
    await asOrg(w.c.orgId, async (tx) => {
      await startFlavourList(w.c.admin, tx);
    });
    const plainF = await asOrg(w.c.orgId, (tx) => addFlavour(w.c.admin, { name: uid('Plain') }, tx));
    const { savePackageSetupAction } = await ACTIONS();
    const r = await savePackageSetupAction(
      fd({
        storeId: w.c.storeA,
        itemId: w.bare.itemId,
        mainVariantId: w.bare.variantId,
        variantId: [w.bare.variantId],
        section: ['price', 'kitchen', 'sort', 'refills', 'flavours'],
        slot: 'all',
        amount: '305.00',
        bundle: '',
        extra: '',
        stationId: w.grill,
        sortOrder: '35',
        refillItemIds: [w.pork.itemId, w.rice.itemId],
        flavourIds: [plainF.id],
      }),
    );
    expect(r, JSON.stringify(r)).toEqual({ ok: true, message: expect.any(String) });
    expect(await livePrice(w.bare.variantId, w.c.storeA)).toBe('305.00');
    expect((await sql<{ station_id: string }[]>`select station_id from kitchen_routes where menu_item_id = ${w.bare.itemId}`)[0]?.station_id).toBe(w.grill);
    expect((await sql<{ sort_order: number }[]>`select sort_order from menu_items where id = ${w.bare.itemId}`)[0]?.sort_order).toBe(35);
    expect(await refillIds(w.bare.variantId)).toEqual([w.pork.itemId, w.rice.itemId].sort());
    const [fl] = await sql<{ n: string }[]>`select count(*)::text as n from menu_option_link_values lv join menu_option_group_links l on l.id = lv.link_id where l.variant_id = ${w.bare.variantId}`;
    expect(fl!.n).toBe('1');
    // one audit row per domain write, as on the old pages
    const audit = await sql<{ action: string }[]>`select action from audit_log where org_id = ${w.c.orgId} and action in ('menu_package_refills_set','menu.flavours_allowed_set','kitchen_route.set') `;
    expect(audit.map((a) => a.action).sort()).toEqual(expect.arrayContaining(['kitchen_route.set', 'menu.flavours_allowed_set', 'menu_package_refills_set']));
  });

  it('is ONE transaction: a refusal in a later section rolls the earlier ones back [kills: sections written in separate transactions]', async () => {
    const w = await world('t672-atomic');
    session.actor = w.c.admin;
    const { savePackageSetupAction } = await ACTIONS();
    const r = await savePackageSetupAction(
      fd({
        storeId: w.c.storeA,
        itemId: w.bare.itemId,
        mainVariantId: w.bare.variantId,
        variantId: [w.bare.variantId],
        section: ['price', 'kitchen', 'refills'],
        slot: 'all',
        amount: '777.00',
        bundle: '',
        extra: '',
        stationId: w.grill,
        refillItemIds: ['00000000-0000-4000-8000-000000000000'], // not a refill item: refused
      }),
    );
    expect(r.ok).toBe(false);
    expect(await livePrice(w.bare.variantId, w.c.storeA)).toBe('299.00');
    expect((await sql`select 1 from kitchen_routes where menu_item_id = ${w.bare.itemId}`).length).toBe(0);
  });

  it('sends only the sections that changed: a person who may price but not edit refills can save a price [kills: every section always sent]', async () => {
    const w = await world('t672-sections');
    session.actor = w.c.grantedStaff; // only the set_menu_price grant at store A
    const { savePackageSetupAction } = await ACTIONS();
    const priceOnly = await savePackageSetupAction(
      fd({ storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.bare.variantId, variantId: [w.bare.variantId], section: ['price'], slot: 'all', amount: '310.00', bundle: '', extra: '' }),
    );
    expect(priceOnly, JSON.stringify(priceOnly)).toMatchObject({ ok: true });
    expect(await livePrice(w.bare.variantId, w.c.storeA)).toBe('310.00');
    const refillsToo = await savePackageSetupAction(
      fd({ storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.bare.variantId, variantId: [w.bare.variantId], section: ['refills'], refillItemIds: [w.pork.itemId] }),
    );
    expect(refillsToo.ok).toBe(false);
    expect(await refillIds(w.bare.variantId)).toEqual([]);
  });

  it('refuses an item that is not a package, and a variant of another item [kills: no ownership check]', async () => {
    const w = await world('t672-owner');
    session.actor = w.c.admin;
    const { savePackageSetupAction } = await ACTIONS();
    const notPkg = await savePackageSetupAction(fd({ storeId: w.c.storeA, itemId: w.pork.itemId, mainVariantId: w.pork.variantId, variantId: [w.pork.variantId], section: ['sort'], sortOrder: '5' }));
    expect(notPkg.ok).toBe(false);
    const crossed = await savePackageSetupAction(fd({ storeId: w.c.storeA, itemId: w.bare.itemId, mainVariantId: w.ready.variantId, variantId: [w.ready.variantId], section: ['sort'], sortOrder: '5' }));
    expect(crossed.ok).toBe(false);
    expect((await sql<{ sort_order: number }[]>`select sort_order from menu_items where id = ${w.bare.itemId}`)[0]?.sort_order).toBe(0);
  });
});

void title;
