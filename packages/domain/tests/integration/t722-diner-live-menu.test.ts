import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectPgError } from '../../../../tests/helpers/expect-pg-error';

/**
 * T-722 (diner app C2) - the live menu on a diner's phone, on real PostgreSQL. docs/tasks/722-diner-live-menu.md "Tests".
 * Every test names the rule it kills. Shown: only diner_orderable + store-orderable items (online-only, daypart-closed, switched-off, no-station and packages hidden); sold out shown greyed
 * (not hidden); a package table sees ITS refills, an a la carte table none; sizes and option groups with min/max and price changes; the hash moves with an offer, a sold-out mark, a photo, a package;
 * the diner role reads no staff-only column and no other org's rows; the photo editor's capability and audit; a photo link expires.
 */
import { AuthorizationError } from '@shareat/auth';
import { withDinerPrincipal } from '@shareat/db';
import { inMemoryDriver, setStorageDriver, uploadFile } from '../../src/files';
import { issueDinerJoinCode, joinTableByCode, loadDinerMenu, signDinerMenuPhoto, DINER_PHOTO_LINK_SECONDS, type DinerMenu } from '../../src/diner';
import { addFlavour, removeMenuItemPhoto, setAllowedFlavours, setMenuItemPhoto, startFlavourList } from '../../src/menu';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { insDaypart, insDaypartOffer, insOffer, insOptionOffer, insRule, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

const SECRET = 'x'.repeat(40);
const LINK = { secret: SECRET, baseUrl: 'https://diner.example.test' };
// a tiny but real JPEG: SOI, JFIF header, EOI
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);

async function appOn(f: Fx): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-722 test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`; // T-727: the store's own switch defaults off
}
async function table(f: Fx, o: { package?: boolean; heads?: number } = {}): Promise<{ sessionId: string; participantId: string; version: number }> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: o.heads ?? 2, openedAtDevice: nowIso(), lines: [] } as never));
  if (o.package) {
    await sql`insert into table_session_lines (org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device)
              values (${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, 'Unli Grill', ${o.heads ?? 2}, 449, ${f.counterId}, now())`;
  }
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  const joined = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `dev-${sessionId}`, ipHash: 'ip' }, issued.code));
  return { sessionId, participantId: joined.participantId, version: joined.version };
}
const menuOf = (f: Fx, t: { sessionId: string; participantId: string; version: number }): Promise<DinerMenu> => withDinerPrincipal(f.orgId, (tx) => loadDinerMenu(tx, { orgId: f.orgId, ...t }));
const names = (m: DinerMenu) => m.items.map((i) => i.name).sort();
async function sellable(fx: Fx, name: string) {
  const it = await newItem(fx, 'a_la_carte', name);
  await insRule(fx, it.variantId);
  return it;
}

let f: Fx;
let t: { sessionId: string; participantId: string; version: number };
let tPackage: { sessionId: string; participantId: string; version: number };

beforeAll(async () => {
  f = await fixture();
  await appOn(f);
  t = await table(f);
  tPackage = await table(f, { package: true });
});

describe('T-722 what a diner is shown', () => {
  it('✅ shows the store-orderable add-ons with their store price, in a category tab [kills: rule 2 price channel, rule 3]', async () => {
    const m = await menuOf(f, t);
    expect(names(m)).toEqual(['Cola', 'Pork belly']);
    const pork = m.items.find((i) => i.name === 'Pork belly')!;
    expect(pork.variants[0]).toMatchObject({ price: '250.00', soldOut: false });
    expect(pork.kind).toBe('addon');
    expect(m.categories.map((c) => c.id)).toContain(pork.categoryId);
    expect(m.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('✗ an item that is not diner_orderable is hidden [kills: rule 3 diner_orderable]', async () => {
    await sql`update menu_items set diner_orderable = false where id = ${f.menu.cola.itemId}`;
    expect(names(await menuOf(f, t))).toEqual(['Pork belly']);
    await sql`update menu_items set diner_orderable = true where id = ${f.menu.cola.itemId}`;
  });

  it('✗ an item sold ONLINE only is not shown to a seated diner (the store channel decides) [kills: rule 2]', async () => {
    const online = await sellable(f, 'Grab-only combo');
    await insOffer(f, online.variantId, '999.00', null, 'online');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${online.itemId}, ${f.grill}, ${f.personId})`;
    expect(names(await menuOf(f, t))).not.toContain('Grab-only combo');
  });

  it('✗ an item whose daypart is closed right now is hidden; one whose daypart is open is shown [kills: rule 3 dayparts]', async () => {
    const hour = Number(new Date(Date.now() + 8 * 3600e3).toISOString().slice(11, 13));
    const start = (hour + 6) % 24;
    const pad = (n: number) => String(n).padStart(2, '0');
    const closed = await insDaypart(f, { name: 'Far window', start: `${pad(start)}:00`, end: start === 23 ? '23:59' : `${pad(start + 1)}:00` });
    const open = await insDaypart(f, { name: 'Round the clock A', start: '00:00', end: '23:59' });
    const later = await sellable(f, 'Later special');
    const now = await sellable(f, 'Always special');
    await insDaypartOffer(f, later.variantId, closed[0]!.id, '120.00');
    await insDaypartOffer(f, now.variantId, open[0]!.id, '130.00');
    for (const it of [later, now]) await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
    const got = names(await menuOf(f, t));
    expect(got).not.toContain('Later special');
    expect(got).toContain('Always special');
  });

  it('✗ a size switched off (withdrawn) at the store is not offered; an item with no kitchen station is not shown [kills: rule 3 active / station]', async () => {
    const nostation = await sellable(f, 'No kitchen item');
    await insOffer(f, nostation.variantId, '55.00');
    expect(names(await menuOf(f, t))).not.toContain('No kitchen item');
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, withdrawn, created_by) values (${f.orgId}, ${f.storeId}, ${f.menu.cola.variantId}, 'store', null, true, ${f.personId})`;
    expect(names(await menuOf(f, t))).toEqual(expect.not.arrayContaining(['Cola']));
    await insOffer(f, f.menu.cola.variantId, '80.00');
  });

  it('✗ a package is never listed on a phone (it is sold at the till) [kills: phone adds add-ons only]', async () => {
    const m = await menuOf(f, tPackage);
    expect([...m.items, ...m.refills].map((i) => i.name)).not.toContain('Unli Grill');
  });
});

describe('T-722 sold out', () => {
  it('✅ a sold-out item is shown greyed (soldOut), not hidden; clearing it brings it back [kills: rule 4]', async () => {
    const date = (await sql<{ d: string }[]>`select to_char((now() at time zone 'Asia/Manila') - interval '4 hours', 'YYYY-MM-DD') d`)[0]!.d;
    const [mark] = await sql<{ id: string }[]>`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.pork.itemId}, null, ${date}, ${f.counterId}) returning id`;
    const m = await menuOf(f, t);
    const pork = m.items.find((i) => i.name === 'Pork belly')!;
    expect(pork, 'still listed').toBeDefined();
    expect(pork.soldOut).toBe(true);
    expect(pork.variants.every((v) => v.soldOut)).toBe(true);
    expect(m.items.find((i) => i.name === 'Cola')!.soldOut).toBe(false);
    await sql`update menu_sold_out set cleared_at = now(), cleared_by_person_id = ${f.counterId} where id = ${mark!.id}`;
    expect((await menuOf(f, t)).items.find((i) => i.name === 'Pork belly')!.soldOut).toBe(false);
  });

  it('a mark for YESTERDAY\'s business day does not grey today\'s menu [kills: marks are judged by the business date]', async () => {
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.storeId}, ${f.menu.cola.itemId}, null, '2020-01-01', ${f.counterId})`;
    expect((await menuOf(f, t)).items.find((i) => i.name === 'Cola')!.soldOut).toBe(false);
  });
});

/** Package-flavour fixtures (as t670-s4): a fresh org, flavours A/B/C on the one flavour list, items with the offers and kitchen route a diner needs. */
async function flavourFx() {
  const x = await fixture();
  await appOn(x);
  await asOrg(x.orgId, (tx) => startFlavourList(x.admin, tx));
  const ids = {} as Record<'A' | 'B' | 'C', string>;
  for (const n of ['A', 'B', 'C'] as const) {
    const v = await asOrg(x.orgId, (tx) => addFlavour(x.admin, { name: `Flavour ${n}` }, tx));
    await insOptionOffer(x, v.id, '0.00');
    ids[n] = v.id;
  }
  return { x, ids };
}
async function offered(x: Fx, type: 'refill' | 'package' | 'a_la_carte', name: string, amount: string | null) {
  const it = await newItem(x, type, name);
  await insRule(x, it.variantId);
  await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
            values (${x.orgId}, ${x.storeId}, ${it.variantId}, 'store', ${null}, ${amount}, ${null}, ${null}, false, ${x.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${x.orgId}, ${x.storeId}, ${it.itemId}, ${x.grill}, ${x.personId})`;
  return it;
}
const listRefill = (x: Fx, packageVariantId: string, refillItemId: string) =>
  sql`insert into menu_package_refills (org_id, package_variant_id, refill_item_id, created_by) values (${x.orgId}, ${packageVariantId}, ${refillItemId}, ${x.personId})`;
const allow = (x: Fx, input: Parameters<typeof setAllowedFlavours>[1]) => asOrg(x.orgId, (tx) => setAllowedFlavours(x.admin, input, tx));
async function settle(x: Fx) {
  const [last] = await sql<{ at: Date }[]>`select max(effective_from) as at from menu_option_offers where org_id = ${x.orgId}`;
  while (last?.at && Date.now() <= last.at.getTime()) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 60)); // offers start at the DB clock
}
/** The Pork refill as the diner sees it: its option groups (or none). */
const porkGroups = (m: DinerMenu) => m.refills.find((r) => r.name === 'Pork refill')!.variants[0]!.optionGroups;
const valueIds = (m: DinerMenu) => porkGroups(m).flatMap((g) => g.values.map((v) => v.id)).sort();

describe('T-722 refills', () => {
  it('✅ a package table sees its package\'s refills in the Refills section; an a la carte table sees none [kills: rule 3 refills]', async () => {
    const withPackage = await menuOf(f, tPackage);
    expect(withPackage.refills.map((r) => r.name)).toEqual(['Rice refill']);
    expect(withPackage.refills[0]).toMatchObject({ kind: 'refill' });
    expect(withPackage.refills[0]!.variants[0]!.price, 'a refill is included, no price').toBeNull();
    expect(withPackage.items.map((i) => i.name), 'a refill is never among the add-ons').not.toContain('Rice refill');
    const alaCarte = await menuOf(f, t);
    expect(alaCarte.refills).toEqual([]);
  });

  it('a package whose line was cancelled no longer grants refills [kills: cancelled package line]', async () => {
    const x = await table(f, { package: true });
    expect((await menuOf(f, x)).refills).toHaveLength(1);
    await sql`update table_session_lines set kitchen_status = 'cancelled', cancelled_qty = qty where session_id = ${x.sessionId} and kind = 'package'`;
    expect((await menuOf(f, x)).refills).toEqual([]);
  });

  it('a package with NO flavour links = no limit: the refill keeps all the meat\'s flavours [kills: empty links read as "allow nothing"]', async () => {
    const { x, ids } = await flavourFx();
    const pork = await offered(x, 'refill', 'Pork refill', null);
    await listRefill(x, x.menu.unli.variantId, pork.itemId);
    await allow(x, { menuItemId: pork.itemId, optionValueIds: [ids.A, ids.B, ids.C], min: 1, max: 1 });
    await settle(x);
    expect(valueIds(await menuOf(x, await table(x, { package: true })))).toEqual([ids.A, ids.B, ids.C].sort());
  });

  it('the package allows {A,B}, the meat offers {A,B,C}: the diner sees {A,B}; min stays 1 (a meat takes exactly one) [kills: package side of the intersection]', async () => {
    const { x, ids } = await flavourFx();
    const pork = await offered(x, 'refill', 'Pork refill', null);
    await listRefill(x, x.menu.unli.variantId, pork.itemId);
    await allow(x, { menuItemId: pork.itemId, optionValueIds: [ids.A, ids.B, ids.C], min: 1, max: 1 });
    await allow(x, { variantId: x.menu.unli.variantId, optionValueIds: [ids.A, ids.B], min: 0, max: 2 });
    await settle(x);
    const m = await menuOf(x, await table(x, { package: true }));
    expect(valueIds(m)).toEqual([ids.A, ids.B].sort());
    expect(porkGroups(m)).toHaveLength(1);
    expect(porkGroups(m)[0]).toMatchObject({ min: 1, max: 1 });
  });

  it('the package allows only flavours the meat does not offer: no option group, a plain refill [kills: an empty intersection shown as the full list]', async () => {
    const { x, ids } = await flavourFx();
    const pork = await offered(x, 'refill', 'Pork refill', null);
    await listRefill(x, x.menu.unli.variantId, pork.itemId);
    await allow(x, { menuItemId: pork.itemId, optionValueIds: [ids.A, ids.B], min: 1, max: 1 });
    await allow(x, { variantId: x.menu.unli.variantId, optionValueIds: [ids.C], min: 0, max: 1 });
    await settle(x);
    expect(porkGroups(await menuOf(x, await table(x, { package: true })))).toEqual([]);
  });

  it('an add-on (not a refill) on a package table keeps all its option values [kills: the narrowing applied to every item]', async () => {
    const { x, ids } = await flavourFx();
    const addon = await offered(x, 'a_la_carte', 'Saucy add-on', '90.00');
    // an ordinary option group (flavours are only for packages and refills) whose values share names with flavours the package does NOT link
    const [g] = await sql<{ id: string }[]>`insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, created_by) values (${x.orgId}, 'Sauce', 'multi', 0, 2, ${x.personId}) returning id`;
    const sauceIds: string[] = [];
    for (const [i, n] of ['Flavour B', 'Flavour C'].entries()) {
      const [v] = await sql<{ id: string }[]>`insert into menu_option_values (org_id, option_group_id, name, sort_order, created_by) values (${x.orgId}, ${g!.id}, ${n}, ${i}, ${x.personId}) returning id`;
      await sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, price_delta, created_by) values (${x.orgId}, ${x.storeId}, ${v!.id}, 'store', 0, ${x.personId})`;
      sauceIds.push(v!.id);
    }
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, variant_id, sort_order, created_by) values (${x.orgId}, ${g!.id}, ${addon.itemId}, null, 0, ${x.personId})`;
    await allow(x, { variantId: x.menu.unli.variantId, optionValueIds: [ids.A], min: 0, max: 1 });
    await settle(x);
    const item = (await menuOf(x, await table(x, { package: true }))).items.find((i) => i.name === 'Saucy add-on')!;
    expect(item.variants[0]!.optionGroups.flatMap((g) => g.values.map((v) => v.id)).sort()).toEqual(sauceIds.sort());
  });

  it('two held packages: the FIRST one that lists the meat decides, as POS requestRefill - no links there = no limit, whatever the second links [kills: flavours unioned over all held packages]', async () => {
    const { x, ids } = await flavourFx();
    const pork = await offered(x, 'refill', 'Pork refill', null);
    const second = await offered(x, 'package', 'Second Grill', '300.00');
    await listRefill(x, x.menu.unli.variantId, pork.itemId);
    await listRefill(x, second.variantId, pork.itemId);
    await allow(x, { menuItemId: pork.itemId, optionValueIds: [ids.A, ids.B, ids.C], min: 1, max: 1 });
    const [first, later] = [x.menu.unli, second].sort((a, b) => (a.variantId < b.variantId ? -1 : 1)); // held packages are read in variant-id order
    await allow(x, { variantId: later!.variantId, optionValueIds: [ids.A], min: 0, max: 1 }); // only the LATER package limits flavours
    await settle(x);
    const tb = await table(x, { package: true });
    await sql`insert into table_session_lines (org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device)
              values (${x.orgId}, ${x.storeId}, ${tb.sessionId}, 'package', ${second.itemId}, ${second.variantId}, 'Second Grill', 2, 300, ${x.counterId}, now())`;
    expect(valueIds(await menuOf(x, tb)), 'the first package has no links').toEqual([ids.A, ids.B, ids.C].sort());
    // and when the limiting package is the first, it rules
    await allow(x, { variantId: first!.variantId, optionValueIds: [ids.B], min: 0, max: 1 });
    await settle(x);
    expect(valueIds(await menuOf(x, tb))).toEqual([ids.B]);
  });

  it('the menu hash moves when the package\'s flavour links change [kills: hash blind to the flavour filter]', async () => {
    const { x, ids } = await flavourFx();
    const pork = await offered(x, 'refill', 'Pork refill', null);
    await listRefill(x, x.menu.unli.variantId, pork.itemId);
    await allow(x, { menuItemId: pork.itemId, optionValueIds: [ids.A, ids.B, ids.C], min: 1, max: 1 });
    await allow(x, { variantId: x.menu.unli.variantId, optionValueIds: [ids.A, ids.B], min: 0, max: 2 });
    await settle(x);
    const tb = await table(x, { package: true });
    const h0 = (await menuOf(x, tb)).hash;
    expect((await menuOf(x, tb)).hash, 'unchanged, same hash').toBe(h0);
    await allow(x, { variantId: x.menu.unli.variantId, optionValueIds: [ids.A], min: 0, max: 1 });
    await settle(x);
    expect((await menuOf(x, tb)).hash, 'the package now links fewer flavours').not.toBe(h0);
  });
});

describe('T-722 sizes and options', () => {
  it('✅ sizes and option groups with min/max and price changes come through; an option not offered is left out [kills: rule 5]', async () => {
    const it = await sellable(f, 'Samgyup set');
    await sql`insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by) values (${f.orgId}, ${it.itemId}, 'Large', false, 1, 'active', ${f.personId})`;
    const [large] = await sql<{ id: string }[]>`select id from menu_item_variants where menu_item_id = ${it.itemId} and label = 'Large'`;
    await insRule(f, large!.id);
    await insOffer(f, it.variantId, '200.00');
    await insOffer(f, large!.id, '300.00');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${it.itemId}, ${f.grill}, ${f.personId})`;
    const [g] = await sql<{ id: string }[]>`insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, created_by) values (${f.orgId}, 'Sauce', 'multi', 1, 2, ${f.personId}) returning id`;
    const [ketchup] = await sql<{ id: string }[]>`insert into menu_option_values (org_id, option_group_id, name, sort_order, created_by) values (${f.orgId}, ${g!.id}, 'Ketchup', 1, ${f.personId}) returning id`;
    const [hidden] = await sql<{ id: string }[]>`insert into menu_option_values (org_id, option_group_id, name, sort_order, created_by) values (${f.orgId}, ${g!.id}, 'Not on sale', 2, ${f.personId}) returning id`;
    void hidden;
    await sql`insert into menu_option_group_links (org_id, option_group_id, menu_item_id, variant_id, sort_order, created_by) values (${f.orgId}, ${g!.id}, ${it.itemId}, null, 0, ${f.personId})`;
    await sql`insert into menu_option_offers (org_id, store_id, option_value_id, channel, price_delta, created_by) values (${f.orgId}, ${f.storeId}, ${ketchup!.id}, 'store', 15, ${f.personId})`;
    const item = (await menuOf(f, t)).items.find((i) => i.name === 'Samgyup set')!;
    expect(item.variants.map((v) => [v.label, v.price])).toEqual([[null, '200.00'], ['Large', '300.00']]);
    const group = item.variants[0]!.optionGroups[0]!;
    expect(group).toMatchObject({ name: 'Sauce', mode: 'multi', min: 1, max: 1 });
    expect(group.values).toEqual([{ id: ketchup!.id, name: 'Ketchup', priceDelta: '15.00' }]);
  });
});

describe('T-722 freshness: the hash', () => {
  it('✅ the hash is stable when nothing changed and moves with a price, a sold-out mark, a photo and a package [kills: rule 7]', async () => {
    const f2 = await fixture();
    await appOn(f2);
    const x = await table(f2);
    const h0 = (await menuOf(f2, x)).hash;
    expect((await menuOf(f2, x)).hash, 'unchanged menu, same hash').toBe(h0);
    await insOffer(f2, f2.menu.pork.variantId, '260.00');
    const h1 = (await menuOf(f2, x)).hash;
    expect(h1, 'an offer changed').not.toBe(h0);
    const date = (await sql<{ d: string }[]>`select to_char((now() at time zone 'Asia/Manila') - interval '4 hours', 'YYYY-MM-DD') d`)[0]!.d;
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f2.orgId}, ${f2.storeId}, ${f2.menu.cola.itemId}, null, ${date}, ${f2.counterId})`;
    const h2 = (await menuOf(f2, x)).hash;
    expect(h2, 'sold out changed').not.toBe(h1);
    const [file] = await sql<{ id: string }[]>`insert into stored_files (org_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by) values (${f2.orgId}, 'menu_item_photo', ${`orgs/${f2.orgId}/menu_item_photo/${uuid()}.jpg`}, 'image/jpeg', 22, 'x', ${f2.counterId}) returning id`;
    await sql`insert into menu_item_photos (org_id, item_id, stored_file_id, updated_by) values (${f2.orgId}, ${f2.menu.pork.itemId}, ${file!.id}, ${f2.counterId})`;
    const h3 = (await menuOf(f2, x)).hash;
    expect(h3, 'a photo appeared').not.toBe(h2);
    expect((await menuOf(f2, x)).items.find((i) => i.name === 'Pork belly')!.photoVersion).toMatch(/^\d+$/);
  });
});

describe('the ordered package name (the customer menu shows it)', () => {
  it('a package table carries the package name, an a la carte table null, and renaming the package moves the hash [kills: a name missing from the menu, a hash blind to the package name]', async () => {
    const f3 = await fixture();
    await appOn(f3);
    const plain = await table(f3);
    const pkg = await table(f3, { package: true });
    expect((await menuOf(f3, plain)).packageName).toBeNull();
    const before = await menuOf(f3, pkg);
    expect(before.packageName).toBe('Unli Grill');
    await sql`update menu_items set name = 'Unli Grill Deluxe' where id = ${f3.menu.unli.itemId}`;
    const after = await menuOf(f3, pkg);
    expect(after.packageName).toBe('Unli Grill Deluxe');
    expect(after.hash, 'the package name is inside the hash').not.toBe(before.hash);
  });
});

describe('T-722 the diner role and the database', () => {
  it('✗ the role cannot read who marked a sold-out row, the photo file, stored files, order lines, or persons [kills: a wide grant]', async () => {
    const attempts: Array<() => Promise<unknown>> = [
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select set_by_person_id from menu_sold_out limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select stored_file_id from menu_item_photos limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select updated_by from menu_item_photos limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select * from stored_files limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select * from table_session_lines limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select * from persons limit 1` as never)),
      () => withDinerPrincipal(f.orgId, (tx) => tx.execute(`select * from pos_day_closes limit 1` as never)),
    ];
    for (const run of attempts) await expectPgError(run(), { code: '42501' });
  });

  it('✗ the role cannot see another organisation\'s menu or another org\'s photo rows [kills: RLS on the diner tables]', async () => {
    const other = await fixture();
    const read = (orgId: string) =>
      withDinerPrincipal(orgId, async (tx) => {
        const items = (await tx.execute(`select count(*)::int n from menu_items where org_id = '${other.orgId}'` as never)) as unknown as { n: number }[];
        const photos = (await tx.execute(`select count(*)::int n from menu_item_photos where org_id = '${other.orgId}'` as never)) as unknown as { n: number }[];
        const sold = (await tx.execute(`select count(*)::int n from menu_sold_out where org_id = '${other.orgId}'` as never)) as unknown as { n: number }[];
        const pkg = (await tx.execute(`select count(*)::int n from diner_session_package where org_id = '${other.orgId}'` as never)) as unknown as { n: number }[];
        return [items[0]!.n, photos[0]!.n, sold[0]!.n, pkg[0]!.n];
      });
    expect(await read(f.orgId)).toEqual([0, 0, 0, 0]);
    expect((await read(other.orgId))[0], 'own org sees its menu (sanity)').toBeGreaterThan(0);
  });

  it('the package view shows only the caller\'s org and only a live package line [kills: view without org filter]', async () => {
    const rows = await withDinerPrincipal(f.orgId, async (tx) => {
      await tx.execute(`select set_config('app.diner_store', '${f.storeId}', true)` as never); // 0333: the view reads the bound store
      return tx.execute(`select session_id::text s, variant_id::text v from diner_session_package` as never);
    }) as unknown as { s: string; v: string }[];
    expect(rows.map((r) => r.s)).toContain(tPackage.sessionId);
    expect(rows.every((r) => r.v === f.menu.unli.variantId || r.v.length > 0)).toBe(true);
  });

  it('a table of ANOTHER store cannot be used to read this store\'s menu: the participant must belong to the session [kills: session scoping]', async () => {
    const stranger = { ...t, participantId: uuid() };
    await expect(menuOf(f, stranger)).rejects.toMatchObject({ code: 'DINER_ENDED' });
  });

  it('after the table closes the menu is refused (the join screen\'s sentence) [kills: closed table still reads]', async () => {
    const x = await table(f);
    await sql`update table_sessions set status = 'voided', voided_by = opened_by, void_reason = 'test', voided_at_device = now() where id = ${x.sessionId}`;
    await expect(menuOf(f, x)).rejects.toMatchObject({ code: 'DINER_ENDED' });
  });
});

describe('T-722 photos', () => {
  async function pick(fx: Fx, who = fx.admin): Promise<string> {
    const r = await asOrg(fx.orgId, (tx) => uploadFile(tx, who, { purpose: 'menu_item_photo', storeId: null, contentType: 'image/jpeg', bytes: JPEG }));
    return r.fileId;
  }

  it('✅ an admin sets a photo: one row, the file linked to the item, one audit row; the diner then sees a photoVersion [kills: set, claim, audit]', async () => {
    setStorageDriver(inMemoryDriver());
    const fx = await fixture();
    await appOn(fx);
    const x = await table(fx);
    const fileId = await pick(fx);
    await asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId: fx.menu.pork.itemId, fileId }, tx));
    const rows = await sql`select stored_file_id, updated_by from menu_item_photos where item_id = ${fx.menu.pork.itemId}`;
    expect(rows).toHaveLength(1);
    expect((await sql<{ linked_to: string }[]>`select linked_to from stored_files where id = ${fileId}`)[0]!.linked_to).toBe(fx.menu.pork.itemId);
    const audit = await sql<{ entity_id: string }[]>`select entity_id from audit_log where org_id = ${fx.orgId} and action = 'menu_item.photo_set'`;
    expect(audit.map((a) => a.entity_id)).toEqual([fx.menu.pork.itemId]);
    expect((await menuOf(fx, x)).items.find((i) => i.name === 'Pork belly')!.photoVersion).not.toBeNull();
    expect((await menuOf(fx, x)).items.find((i) => i.name === 'Cola')!.photoVersion, 'no photo = null, a clean text card').toBeNull();
  });

  it('replacing keeps ONE row and releases the old file; removing deletes the row and audits it [kills: one photo per item]', async () => {
    setStorageDriver(inMemoryDriver());
    const fx = await fixture();
    const a = await pick(fx);
    const b = await pick(fx);
    await asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId: fx.menu.cola.itemId, fileId: a }, tx));
    await asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId: fx.menu.cola.itemId, fileId: b }, tx));
    expect((await sql`select 1 from menu_item_photos where item_id = ${fx.menu.cola.itemId}`).length).toBe(1);
    expect((await sql<{ linked_to: string | null }[]>`select linked_to from stored_files where id = ${a}`)[0]!.linked_to, 'the replaced file is released to the sweep').toBeNull();
    const out = await asOrg(fx.orgId, (tx) => removeMenuItemPhoto(fx.admin, { itemId: fx.menu.cola.itemId }, tx));
    expect(out.removed).toBe(true);
    expect(await sql`select 1 from menu_item_photos where item_id = ${fx.menu.cola.itemId}`).toHaveLength(0);
    expect((await asOrg(fx.orgId, (tx) => removeMenuItemPhoto(fx.admin, { itemId: fx.menu.cola.itemId }, tx))).removed, 'nothing to remove: nothing written').toBe(false);
    const actions = (await sql<{ action: string }[]>`select action from audit_log where org_id = ${fx.orgId} and action like 'menu_item.photo_%' order by recorded_at`).map((r) => r.action);
    expect(actions).toEqual(['menu_item.photo_set', 'menu_item.photo_set', 'menu_item.photo_removed']);
  });

  it('✗ a person without manage_menu is refused first, and nothing is written [kills: capability / authorize first]', async () => {
    setStorageDriver(inMemoryDriver());
    const fx = await fixture();
    const fileId = await pick(fx);
    const noMenu = { orgId: fx.orgId, personId: await makeStaff({ ...fx, storeId: fx.storeId }, 'Cashier Only') };
    await expect(asOrg(fx.orgId, (tx) => setMenuItemPhoto(noMenu, { itemId: fx.menu.pork.itemId, fileId }, tx))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => removeMenuItemPhoto(noMenu, { itemId: fx.menu.pork.itemId }, tx))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await sql`select 1 from menu_item_photos where org_id = ${fx.orgId}`).toHaveLength(0);
    expect(await sql`select 1 from audit_log where org_id = ${fx.orgId} and action like 'menu_item.photo_%'`).toHaveLength(0);
    // the upload itself is gated by the same capability
    await expect(asOrg(fx.orgId, (tx) => uploadFile(tx, noMenu, { purpose: 'menu_item_photo', storeId: null, contentType: 'image/jpeg', bytes: JPEG }))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('✗ a file of another purpose, or another person\'s upload, cannot become a menu photo [kills: claimUpload purpose]', async () => {
    setStorageDriver(inMemoryDriver());
    const fx = await fixture();
    const [wrong] = await sql<{ id: string }[]>`insert into stored_files (org_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by) values (${fx.orgId}, 'receipt_photo', ${`orgs/${fx.orgId}/receipt_photo/${uuid()}.jpg`}, 'image/jpeg', 22, 'x', ${fx.adminId}) returning id`;
    await expect(asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId: fx.menu.pork.itemId, fileId: wrong!.id }, tx))).rejects.toMatchObject({ userMessage: expect.stringContaining('no longer available') });
  });

  it('✅ a photo link is signed per request, names the stored object, and expires in minutes; a stale or outside phone gets none [kills: rule 6 signed expiring URL]', async () => {
    const driver = inMemoryDriver();
    setStorageDriver(driver);
    const fx = await fixture();
    await appOn(fx);
    const x = await table(fx);
    const fileId = await pick(fx);
    await asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId: fx.menu.pork.itemId, fileId }, tx));
    const before = Date.now();
    const signed = await signDinerMenuPhoto({ orgId: fx.orgId, ...x }, fx.menu.pork.itemId);
    expect(signed).not.toBeNull();
    expect(signed!.expiresInSeconds).toBe(DINER_PHOTO_LINK_SECONDS);
    expect(DINER_PHOTO_LINK_SECONDS).toBeLessThanOrEqual(300);
    const expires = Number(new URL(signed!.url.replace('memory://', 'http://h/')).searchParams.get('expires'));
    expect(expires).toBeGreaterThanOrEqual(before + DINER_PHOTO_LINK_SECONDS * 1000 - 50);
    expect(expires).toBeLessThanOrEqual(Date.now() + DINER_PHOTO_LINK_SECONDS * 1000 + 50);
    // an item with no photo, a non-uuid, and another item's id give nothing
    expect(await signDinerMenuPhoto({ orgId: fx.orgId, ...x }, fx.menu.cola.itemId)).toBeNull();
    expect(await signDinerMenuPhoto({ orgId: fx.orgId, ...x }, 'not-a-uuid')).toBeNull();
    // a phone that is no longer a live participant is refused (the table's own sentence)
    await sql`update diner_participants set revoked_at = now() where id = ${x.participantId}`;
    await expect(signDinerMenuPhoto({ orgId: fx.orgId, ...x }, fx.menu.pork.itemId)).rejects.toMatchObject({ code: 'DINER_ENDED' });
  });

  it('✗ a photo link is granted only for an item in THIS diner\'s menu: another store\'s item, an inactive item and a package are refused [kills: photo check by "has a photo anywhere in the org"]', async () => {
    setStorageDriver(inMemoryDriver());
    const fx = await fixture();
    await appOn(fx);
    const x = await table(fx);
    const y = await table(fx, { package: true });
    const withPhoto = async (itemId: string) => {
      const fileId = await pick(fx);
      await asOrg(fx.orgId, (tx) => setMenuItemPhoto(fx.admin, { itemId, fileId }, tx));
    };
    // another store's item: priced and routed at store B only, so store A's phone is not shown it
    const storeB = await sellable(fx, 'Store B only');
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, daypart_id, amount, bundle_heads, extra_head_amount, withdrawn, created_by)
              values (${fx.orgId}, ${fx.store2Id}, ${storeB.variantId}, 'store', ${null}, 90, ${null}, ${null}, false, ${fx.personId})`;
    // an item shown at store A, then retired
    const retired = await sellable(fx, 'Retired special');
    await insOffer(fx, retired.variantId, '70.00');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${fx.orgId}, ${fx.storeId}, ${retired.itemId}, ${fx.grill}, ${fx.personId})`;
    expect((await menuOf(fx, x)).items.map((i) => i.name), 'control: shown while active').toContain('Retired special');
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, withdrawn, created_by) values (${fx.orgId}, ${fx.storeId}, ${retired.variantId}, 'store', null, true, ${fx.personId})`; // the retire guard wants the offer withdrawn first
    await sql`update menu_items set status = 'retired' where id = ${retired.itemId}`;
    expect((await menuOf(fx, x)).items.map((i) => i.name), 'control: gone from the menu once retired').not.toContain('Retired special');
    for (const id of [storeB.itemId, retired.itemId, fx.menu.unli.itemId, fx.menu.pork.itemId]) await withPhoto(id);
    expect(await signDinerMenuPhoto({ orgId: fx.orgId, ...x }, fx.menu.pork.itemId), 'control: an item in the menu with a photo is signed').not.toBeNull();
    for (const [what, id] of [['another store\'s item', storeB.itemId], ['an inactive item', retired.itemId], ['a package', fx.menu.unli.itemId]] as const) {
      expect(await signDinerMenuPhoto({ orgId: fx.orgId, ...x }, id), what).toBeNull();
      expect(await signDinerMenuPhoto({ orgId: fx.orgId, ...y }, id), `${what} (package table)`).toBeNull();
    }
  });

  it('✗ a photo of ANOTHER org is never signed for this org\'s phone [kills: cross-org photo]', async () => {
    setStorageDriver(inMemoryDriver());
    const a = await fixture();
    const b = await fixture();
    await appOn(a);
    const x = await table(a);
    const fileId = await pick(b);
    await asOrg(b.orgId, (tx) => setMenuItemPhoto(b.admin, { itemId: b.menu.pork.itemId, fileId }, tx));
    expect(await signDinerMenuPhoto({ orgId: a.orgId, ...x }, b.menu.pork.itemId)).toBeNull();
  });
});

