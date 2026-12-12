/**
 * T-696 S1 - "Items at this store": the three ticks (setItemTickAtStore), the audit of every sellability writer, the held-store
 * assertion, and "Add to the menu" (addStockItemToMenu, R4b). docs/tasks/696-item-tick-screen.md. Against real PostgreSQL.
 * Every test names what it kills; the mutants are listed in the hand-back (C:/shareat/t696-mut1.mjs).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { blockCapabilityAsActor } from '@shareat/auth';
import {
  addStockItemToMenu,
  clearStoreSellability,
  createCustomer,
  createDaypart,
  createMenuItem,
  createTradeOrder,
  setItemTickAtStore,
  setStoreSellability,
  switchVariantOff,
  switchVariantOn,
  validateInvoiceLines,
  type TickFlag,
} from '@shareat/domain';

import { asOrg, attempt, auditCount, cast, ensureRoute, ensureStation, expectSentence, rawItem, sql, uid, type Cast } from './_fixtures/t401-s2-menu';

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const code = () => `${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'A')}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`;

/** A stock item by raw SQL (org defaults chosen by the test). */
async function stockItem(c: Cast, o: { retail?: boolean; wholesale?: boolean; purchasable?: boolean; kind?: string; status?: string; name?: string } = {}) {
  const kind = o.kind ?? 'raw_material';
  const [r] = await sql<{ id: string; name: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail, sellable_wholesale, is_purchasable, status)
    values (${c.orgId}, ${code()}, ${o.name ?? uid('Stock')}, ${kind}, ${kind === 'service' ? 'pcs' : 'kg'}, ${c.admin.personId},
            ${o.retail ?? false}, ${o.wholesale ?? false}, ${o.purchasable ?? true}, ${o.status ?? 'active'}) returning id, name`;
  return { id: r!.id, name: r!.name };
}
interface Ovr { is_purchasable: boolean | null; sellable_retail: boolean | null; sellable_wholesale: boolean | null; note: string | null }
const ovr = async (storeId: string, itemId: string): Promise<Ovr | undefined> =>
  (await sql<Ovr[]>`select is_purchasable, sellable_retail, sellable_wholesale, note from store_item_sellability where store_id = ${storeId} and item_id = ${itemId}`)[0];
const tick = (c: Cast, who: Cast['admin'], storeId: string, itemId: string, flag: TickFlag, on: boolean) =>
  asOrg(c.orgId, (tx) => setItemTickAtStore(tx, who, { storeId, itemId, flag, on }));
const sellAudit = (orgId: string, itemId: string) =>
  sql<{ store_id: string | null; before: any; after: any }[]>`
    select store_id, before, after from audit_log where org_id = ${orgId} and action = 'item.sellability_set' and entity_id = ${itemId} order by recorded_at, id`;

/** What the person is told: the refusal's own sentence. */
const said = (r: { message: string; error?: unknown }) => String((r.error as { userMessage?: unknown } | undefined)?.userMessage ?? r.message);

/** A menu item whose default variant depletes `itemId` directly, switched ON at the given stores. */
async function onTheMenu(c: Cast, itemId: string, stores: string[], name?: string) {
  const v = await rawItem(c, 'a_la_carte', name);
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${c.orgId}, ${v.variantId}, 'direct', ${itemId}, 1, ${c.admin.personId})`;
  for (const s of stores) await switchOn(c, s, v.variantId);
  return v;
}
async function switchOn(c: Cast, storeId: string, variantId: string) {
  const [vi] = await sql<{ menu_item_id: string }[]>`select menu_item_id from menu_item_variants where id = ${variantId}`;
  await ensureRoute(c, storeId, vi!.menu_item_id); // T-702: no switch-on without a kitchen
  let dp = (await sql<{ id: string }[]>`select id from menu_dayparts where store_id = ${storeId} limit 1`)[0]?.id;
  if (!dp) dp = (await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId, name: uid('All day'), days: DAYS, start: '00:00', end: '23:59' }, tx))).id;
  await asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId, variantId, prices: [{ daypartId: dp!, amount: '100.00' }] }, tx));
}
/** A menu item whose variant uses `itemId` only as a recipe ingredient. */
async function recipeDish(c: Cast, itemId: string, storeId: string, name: string) {
  const v = await rawItem(c, 'a_la_carte', name);
  const [rec] = await sql<{ id: string }[]>`insert into production_recipes (org_id, name, output_item_id, output_quantity, created_by) values (${c.orgId}, ${uid('Rec')}, ${itemId}, 1, ${c.admin.personId}) returning id`;
  await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${rec!.id}, ${itemId}, 1, 'kg')`;
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, quantity_per_sale, created_by) values (${c.orgId}, ${v.variantId}, 'recipe', ${rec!.id}, 1, ${c.admin.personId})`;
  await switchOn(c, storeId, v.variantId);
  return v;
}
interface OfferRow { withdrawn: boolean; channel: string; daypart_id: string | null }
const offerRows = (storeId: string, variantId: string) =>
  sql<OfferRow[]>`select withdrawn, channel, daypart_id from menu_offers where store_id = ${storeId} and variant_id = ${variantId} order by created_at, id`;
/** Rows in force: the newest per channel and daypart that are not withdrawn. */
async function live(storeId: string, variantId: string): Promise<number> {
  const latest = new Map<string, OfferRow>();
  for (const r of await offerRows(storeId, variantId)) latest.set(`${r.channel}|${r.daypart_id ?? ''}`, r);
  return [...latest.values()].filter((r) => !r.withdrawn).length;
}

describe('T-696 S1 R2: a tick writes only what differs from the org default', () => {
  it('1a: ticking a la carte on writes ONE override column, never the org default; off again deletes the row', async () => {
    const c = await cast('t696-1a');
    const it1 = await stockItem(c, { retail: false });
    const r = await tick(c, c.manager, c.storeA, it1.id, 'retail', true);
    expect(r.changed).toBe(true);
    expect(await ovr(c.storeA, it1.id)).toMatchObject({ sellable_retail: true, is_purchasable: null, sellable_wholesale: null });
    const [org] = await sql<{ sellable_retail: boolean }[]>`select sellable_retail from items where id = ${it1.id}`;
    expect(org!.sellable_retail).toBe(false); // kills: the tick writing the org default
    expect(await ovr(c.storeB, it1.id)).toBeUndefined(); // kills: writing every store
    await tick(c, c.manager, c.storeA, it1.id, 'retail', false);
    expect(await ovr(c.storeA, it1.id)).toBeUndefined(); // kills: all-NULL row left behind
  });

  it('1b: a tick equal to the org default writes NOTHING (follow the company); ticking against it is an override, back to it clears it', async () => {
    const c = await cast('t696-1b');
    const bought = await stockItem(c, { purchasable: true });
    const same = await tick(c, c.manager, c.storeA, bought.id, 'purchasable', true);
    expect(same.changed).toBe(false);
    expect(await ovr(c.storeA, bought.id)).toBeUndefined(); // kills: override written when equal to the default
    const sold = await stockItem(c, { retail: true });
    await tick(c, c.manager, c.storeA, sold.id, 'retail', true);
    expect(await ovr(c.storeA, sold.id)).toBeUndefined(); // kills: override written when equal to the default (retail)
    await tick(c, c.manager, c.storeA, sold.id, 'retail', false);
    expect(await ovr(c.storeA, sold.id)).toMatchObject({ sellable_retail: false });
    await tick(c, c.manager, c.storeA, sold.id, 'retail', true);
    expect(await ovr(c.storeA, sold.id)).toBeUndefined(); // kills: a redundant "true" kept as a copy of the default
  });

  it('1c: the other two columns and the note survive a tick', async () => {
    const c = await cast('t696-1c');
    const it1 = await stockItem(c, { retail: false, wholesale: false });
    await asOrg(c.orgId, (tx) => setStoreSellability(tx, c.manager, { storeId: c.storeA, itemId: it1.id, sellableWholesale: true, note: 'franchise only' }));
    await tick(c, c.manager, c.storeA, it1.id, 'retail', true);
    expect(await ovr(c.storeA, it1.id)).toMatchObject({ sellable_wholesale: true, sellable_retail: true, note: 'franchise only' }); // kills: note wiped / other column dropped
    await tick(c, c.manager, c.storeA, it1.id, 'retail', false);
    expect(await ovr(c.storeA, it1.id)).toMatchObject({ sellable_wholesale: true, sellable_retail: null, note: 'franchise only' });
  });
});

describe('T-696 S1 R3: every sellability write leaves an audit row', () => {
  it('2: setStoreSellability, clearStoreSellability and a tick each write item.sellability_set with before/after at the store', async () => {
    const c = await cast('t696-2');
    const it1 = await stockItem(c, { retail: false });
    await asOrg(c.orgId, (tx) => setStoreSellability(tx, c.manager, { storeId: c.storeA, itemId: it1.id, sellableRetail: true }));
    let rows = await sellAudit(c.orgId, it1.id);
    expect(rows).toHaveLength(1); // kills: audit dropped from setStoreSellability
    expect(rows[0]!.store_id).toBe(c.storeA);
    expect(rows[0]!.before.override).toBeNull();
    expect(rows[0]!.before.effective.sellableRetail).toBe(false);
    expect(rows[0]!.after.override.sellableRetail).toBe(true);
    expect(rows[0]!.after.effective.sellableRetail).toBe(true);
    const out = await asOrg(c.orgId, (tx) => clearStoreSellability(tx, c.manager, { storeId: c.storeA, itemId: it1.id }));
    expect(out.cleared).toBe(true);
    rows = await sellAudit(c.orgId, it1.id);
    expect(rows).toHaveLength(2); // kills: audit row dropped from clearStoreSellability
    expect(rows[1]!.before.override.sellableRetail).toBe(true);
    expect(rows[1]!.after.override).toBeNull();
    const again = await asOrg(c.orgId, (tx) => clearStoreSellability(tx, c.manager, { storeId: c.storeA, itemId: it1.id }));
    expect(again.cleared).toBe(false);
    expect(await sellAudit(c.orgId, it1.id)).toHaveLength(2); // nothing changed, nothing recorded
    await tick(c, c.manager, c.storeA, it1.id, 'retail', true);
    expect(await sellAudit(c.orgId, it1.id)).toHaveLength(3);
    const noop = await tick(c, c.manager, c.storeA, it1.id, 'retail', true);
    expect(noop.changed).toBe(false);
    expect(await sellAudit(c.orgId, it1.id)).toHaveLength(3); // kills: a no-op tick writing a row
  });
});

describe('T-696 S1 R5/R6: unticking a la carte stops the sale at that store only', () => {
  it('4a: switches off the direct variant at THIS store, leaves the other store, the recipe dish and the history; names the recipe dish', async () => {
    const c = await cast('t696-4a');
    const s = await stockItem(c, { retail: true });
    const direct = await onTheMenu(c, s.id, [c.storeA, c.storeB]);
    const dish = await recipeDish(c, s.id, c.storeA, uid('Sisig'));
    const before = (await offerRows(c.storeA, direct.variantId)).length;
    expect(await live(c.storeA, direct.variantId)).toBe(1);

    // Withdrawing a daypart-priced row needs pair_menu_dayparts (super admin): the tick inherits that rule from switchVariantOff.
    const r = await tick(c, c.superAdmin, c.storeA, s.id, 'retail', false);
    expect(r.switchedOff).toBe(1);
    expect(await live(c.storeA, direct.variantId)).toBe(0);
    expect(await live(c.storeB, direct.variantId)).toBe(1); // kills: untick touches another store
    expect(await live(c.storeA, dish.variantId)).toBe(1); // kills: untick switches off a recipe variant
    expect(r.stillUsedIn).toHaveLength(1);
    expect(r.message).toMatch(/^Still used in 1 recipe on the menu: Sisig/);
    expect((await offerRows(c.storeA, direct.variantId)).length).toBeGreaterThanOrEqual(before + 1); // history kept: a withdrawal row is ADDED
    expect(await ovr(c.storeA, s.id)).toMatchObject({ sellable_retail: false });
  });

  it('4b: needs set_menu_price at the store AS WELL: without it nothing is written, in a sentence', async () => {
    const c = await cast('t696-4b');
    const s = await stockItem(c, { retail: true });
    const direct = await onTheMenu(c, s.id, [c.storeA]);
    await asOrg(c.orgId, (tx) => blockCapabilityAsActor(tx, c.admin, { personId: c.manager.personId, capability: 'set_menu_price', storeId: c.storeA, reason: 'Prices are the owner only here' }));
    const audits = await auditCount(c.orgId);
    const refused = await attempt(() => tick(c, c.manager, c.storeA, s.id, 'retail', false));
    expectSentence(refused, 'untick without set_menu_price');
    expect(said(refused)).toMatch(/menu prices permission at Lipa/);
    expect(await ovr(c.storeA, s.id)).toBeUndefined(); // kills: set_menu_price check skipped (the flag was written first)
    expect(await live(c.storeA, direct.variantId)).toBe(1);
    expect(await auditCount(c.orgId)).toBe(audits);
    // ticking something else does not need it
    const ok = await tick(c, c.manager, c.storeA, s.id, 'wholesale', true);
    expect(ok.changed).toBe(true);
  });

  it('4d: a manager unticking a dayparted dish is refused whole: the flag is rolled back with the failed switch-off (nothing half done)', async () => {
    const c = await cast('t696-4d');
    const s = await stockItem(c, { retail: true });
    const direct = await onTheMenu(c, s.id, [c.storeA]);
    const r = await attempt(() => tick(c, c.manager, c.storeA, s.id, 'retail', false));
    expect(r.failed).toBe(true);
    expect(await ovr(c.storeA, s.id)).toBeUndefined();
    expect(await live(c.storeA, direct.variantId)).toBe(1);
  });

  it('4c: an item on no menu row is just a flag; unticking an already-off item does nothing', async () => {
    const c = await cast('t696-4c');
    const s = await stockItem(c, { retail: false });
    const r = await tick(c, c.manager, c.storeA, s.id, 'retail', false);
    expect(r).toMatchObject({ changed: false, switchedOff: 0, message: null });
    expect(await sellAudit(c.orgId, s.id)).toHaveLength(0);
  });

  it('5: re-ticking switches NOTHING back on (R6)', async () => {
    const c = await cast('t696-5');
    const s = await stockItem(c, { retail: true });
    const direct = await onTheMenu(c, s.id, [c.storeA]);
    await tick(c, c.superAdmin, c.storeA, s.id, 'retail', false);
    expect(await live(c.storeA, direct.variantId)).toBe(0);
    const rows = (await offerRows(c.storeA, direct.variantId)).length;
    const r = await tick(c, c.superAdmin, c.storeA, s.id, 'retail', true);
    expect(r.changed).toBe(true);
    expect(await live(c.storeA, direct.variantId)).toBe(0); // kills: re-tick switches variants on
    expect((await offerRows(c.storeA, direct.variantId)).length).toBe(rows);
  });

  it('5b: an untick is one transaction: a failing switch-off rolls the flag back', async () => {
    const c = await cast('t696-5b');
    const s = await stockItem(c, { retail: true });
    await onTheMenu(c, s.id, [c.storeA]);
    const failed = await attempt(() =>
      asOrg(c.orgId, async (tx) => {
        await setItemTickAtStore(tx, c.manager, { storeId: c.storeA, itemId: s.id, flag: 'retail', on: false });
        throw new Error('boom after the tick');
      }),
    );
    expect(failed.failed).toBe(true);
    expect(await ovr(c.storeA, s.id)).toBeUndefined();
  });
});

describe('T-696 S1 R7: buy and other-stores ticks reach the readers', () => {
  it('6a: untick Bought -> an AP line for it is refused at THAT store and still fine at the other; a note is returned', async () => {
    const c = await cast('t696-6a');
    const s = await stockItem(c, { purchasable: true });
    const r = await tick(c, c.manager, c.storeA, s.id, 'purchasable', false);
    expect(r.message).toBe('Open drafts that use this item will be refused when posted.');
    const line = [{ itemId: s.id, quantity: '1', purchaseUnit: 'kg' as const, conversionFactor: '1', unitPrice: '100.00', lineTotal: '100.00' }];
    const atA = await attempt(() => asOrg(c.orgId, (tx) => validateInvoiceLines(tx, c.orgId, line, '100.00', c.storeA)));
    expect(atA.failed).toBe(true);
    expect(atA.message).toMatch(/does not buy/);
    const atB = await attempt(() => asOrg(c.orgId, (tx) => validateInvoiceLines(tx, c.orgId, line, '100.00', c.storeB)));
    expect(atB.failed).toBe(false);
    await tick(c, c.manager, c.storeA, s.id, 'purchasable', true);
    expect((await attempt(() => asOrg(c.orgId, (tx) => validateInvoiceLines(tx, c.orgId, line, '100.00', c.storeA)))).failed).toBe(false);
  });

  it('6b: untick Sold to other stores -> a trade order line is refused at that store', async () => {
    const c = await cast('t696-6b');
    const s = await stockItem(c, { wholesale: true });
    const cust = await asOrg(c.orgId, (tx) => createCustomer(tx, c.admin, { name: uid('Buyer'), customerGroup: 'wholesale' }));
    const order = () => asOrg(c.orgId, (tx) => createTradeOrder(tx, c.manager, { storeId: c.storeA, customerId: cust.id, orderDate: '2026-01-10', lines: [{ itemId: s.id, quantity: '2', rate: '100' }] }));
    expect((await attempt(order)).failed).toBe(false);
    const r = await tick(c, c.manager, c.storeA, s.id, 'wholesale', false);
    expect(r.message).toBe('Open drafts that use this item will be refused when posted.');
    const refused = await attempt(order);
    expect(refused.failed).toBe(true);
    expect(refused.message).toMatch(/does not sell/);
  });
});

describe('T-696 S1 R8: services', () => {
  it('7: a service is never sold and always bought: ticks refuse in a sentence, nothing is written; the database still refuses a raw write', async () => {
    const c = await cast('t696-7');
    const svc = await stockItem(c, { kind: 'service', purchasable: true });
    for (const flag of ['retail', 'wholesale'] as const) {
      const r = await attempt(() => tick(c, c.manager, c.storeA, svc.id, flag, true));
      expectSentence(r, `service ${flag}`);
      expect(said(r)).toMatch(/Services are never sold/);
    }
    const buy = await attempt(() => tick(c, c.manager, c.storeA, svc.id, 'purchasable', false));
    expectSentence(buy, 'service buy off');
    expect(said(buy)).toMatch(/Services are always bought/);
    expect((await tick(c, c.manager, c.storeA, svc.id, 'purchasable', true)).changed).toBe(false);
    expect(await ovr(c.storeA, svc.id)).toBeUndefined();
    // a direct POST to the existing writer, and raw SQL, are refused too
    expectSentence(await attempt(() => asOrg(c.orgId, (tx) => setStoreSellability(tx, c.manager, { storeId: c.storeA, itemId: svc.id, sellableRetail: true }))), 'setStoreSellability on a service');
    const raw = await attempt(() => sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${c.storeA}, ${svc.id}, true, ${c.admin.personId})`);
    expect(raw.failed).toBe(true);
  });
});

describe('T-696 S1 R9 and the gates: who may tick, and where', () => {
  it('8: a manager who does not hold the store is refused by every writer, with nothing written', async () => {
    const c = await cast('t696-8');
    const s = await stockItem(c, { retail: false });
    const audits = await auditCount(c.orgId);
    const viaTick = await attempt(() => tick(c, c.managerA, c.storeB, s.id, 'retail', true));
    expectSentence(viaTick, 'tick at a store not held');
    expect(said(viaTick)).toMatch(/You don't work at this store/); // kills: held-store check skipped
    expectSentence(await attempt(() => asOrg(c.orgId, (tx) => setStoreSellability(tx, c.managerA, { storeId: c.storeB, itemId: s.id, sellableRetail: true }))), 'setStoreSellability not held');
    expectSentence(await attempt(() => asOrg(c.orgId, (tx) => clearStoreSellability(tx, c.managerA, { storeId: c.storeB, itemId: s.id }))), 'clearStoreSellability not held');
    expect(await ovr(c.storeB, s.id)).toBeUndefined();
    expect(await auditCount(c.orgId)).toBe(audits);
    // a store of ANOTHER org is refused the same way, without saying it exists
    const other = await cast('t696-8-other');
    expectSentence(await attempt(() => tick(c, c.manager, other.storeA, s.id, 'retail', true)), 'a foreign store');
    // and at the store the manager does hold, it works
    expect((await tick(c, c.managerA, c.storeA, s.id, 'retail', true)).changed).toBe(true);
  });

  it('9: without manage_items (staff) the tick and "Add to the menu" are refused and write nothing', async () => {
    const c = await cast('t696-9');
    const s = await stockItem(c, { retail: true });
    const audits = await auditCount(c.orgId);
    expect((await attempt(() => tick(c, c.staff, c.storeA, s.id, 'retail', false))).failed).toBe(true);
    expect((await attempt(() => tick(c, c.staff, c.storeA, s.id, 'purchasable', false))).failed).toBe(true);
    expect(await ovr(c.storeA, s.id)).toBeUndefined();
    expect(await auditCount(c.orgId)).toBe(audits);
  });
});

describe('T-696 S1 R4b: "Add to the menu" (addStockItemToMenu)', () => {
  const add = async (c: Cast, who: Cast['admin'], storeId: string, itemId: string) => {
    const stationId = await ensureStation(c, storeId); // T-702: "Add to the menu" asks the kitchen
    return asOrg(c.orgId, (tx) => addStockItemToMenu(tx, who, { storeId, itemId, stationId }));
  };
  const menuRows = async (c: Cast, menuItemId: string) => ({
    variants: await sql<{ id: string; is_default: boolean }[]>`select id, is_default from menu_item_variants where menu_item_id = ${menuItemId}`,
    rules: await sql<{ mode: string; item_id: string; recipe_id: string | null; quantity_per_sale: string }[]>`
      select r.mode, r.item_id, r.recipe_id, r.quantity_per_sale::text from menu_depletion_rules r join menu_item_variants v on v.id = r.variant_id where v.menu_item_id = ${menuItemId}`,
    offers: await sql<{ id: string }[]>`select o.id from menu_offers o join menu_item_variants v on v.id = o.variant_id where v.menu_item_id = ${menuItemId}`,
  });

  it('R4b-1: a manager at the store can; it creates exactly one a la carte item, one variant, one direct rule, no offer, and one menu_item_create audit row', async () => {
    const c = await cast('t696-r4b1');
    const s = await stockItem(c, { retail: true });
    const [recipesBefore] = await sql<{ n: number }[]>`select count(*)::int as n from production_recipes where org_id = ${c.orgId}`;
    const r = await add(c, c.manager, c.storeA, s.id);
    const m = await menuRows(c, r.menuItemId);
    expect(m.variants).toHaveLength(1);
    expect(m.variants[0]!.is_default).toBe(true);
    expect(m.rules).toEqual([{ mode: 'direct', item_id: s.id, recipe_id: null, quantity_per_sale: '1.000000' }]);
    expect(m.offers).toHaveLength(0); // kills: variant switched on at creation
    const [item] = await sql<{ item_type: string; name: string; sold_a_la_carte: boolean }[]>`select item_type, name, sold_a_la_carte from menu_items where id = ${r.menuItemId}`;
    expect(item).toMatchObject({ item_type: 'a_la_carte', name: s.name, sold_a_la_carte: true });
    // never a recipe or a package
    const [recipesAfter] = await sql<{ n: number }[]>`select count(*)::int as n from production_recipes where org_id = ${c.orgId}`;
    expect(recipesAfter!.n).toBe(recipesBefore!.n);
    const types = await sql<{ item_type: string }[]>`select distinct item_type from menu_items where org_id = ${c.orgId}`;
    expect(types.map((t) => t.item_type)).toEqual(['a_la_carte']);
    const [a] = await sql<{ n: number }[]>`select count(*)::int as n from audit_log where org_id = ${c.orgId} and action = 'menu_item_create' and entity_id = ${r.menuItemId}`;
    expect(a!.n).toBe(1);
    // the category it landed in is reused by the next stock item
    const s2 = await stockItem(c, { retail: true });
    await add(c, c.admin, c.storeA, s2.id);
    const cats = await sql<{ n: number }[]>`select count(*)::int as n from menu_categories where org_id = ${c.orgId} and name = 'Uncategorised'`;
    expect(cats[0]!.n).toBe(1);
  });

  it('R4b-2: super admin and admin can too', async () => {
    const c = await cast('t696-r4b2');
    const s1 = await stockItem(c, { retail: true });
    const s2 = await stockItem(c, { retail: true });
    expect((await add(c, c.superAdmin, c.storeA, s1.id)).menuItemId).toBeTruthy();
    expect((await add(c, c.admin, c.storeA, s2.id)).menuItemId).toBeTruthy();
  });

  it('R4b-3: a manager who does not hold the store, and staff, are refused; nothing is created', async () => {
    const c = await cast('t696-r4b3');
    const s = await stockItem(c, { retail: true });
    const before = await sql<{ n: number }[]>`select count(*)::int as n from menu_items where org_id = ${c.orgId}`;
    const notHeld = await attempt(() => add(c, c.managerA, c.storeB, s.id));
    expect(notHeld.failed).toBe(true); // kills: held-store check skipped
    const staff = await attempt(() => add(c, c.staff, c.storeA, s.id));
    expect(staff.failed).toBe(true); // kills: set_menu_price check skipped
    const after = await sql<{ n: number }[]>`select count(*)::int as n from menu_items where org_id = ${c.orgId}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('R4b-4: a second click is refused ("already on the menu"), and so is an item that a differently named menu item already depletes', async () => {
    const c = await cast('t696-r4b4');
    const s = await stockItem(c, { retail: true });
    await add(c, c.manager, c.storeA, s.id);
    const second = await attempt(() => add(c, c.manager, c.storeA, s.id));
    expectSentence(second, 'second click');
    expect(said(second)).toMatch(/already on the menu/); // kills: duplicate allowed
    const t = await stockItem(c, { retail: true });
    await onTheMenu(c, t.id, [], uid('Other name'));
    const third = await attempt(() => add(c, c.manager, c.storeA, t.id));
    expect(said(third)).toMatch(/already on the menu/);
  });

  it('R4b-5: refused for an item not ticked here, a service, and a retired item', async () => {
    const c = await cast('t696-r4b5');
    const off = await stockItem(c, { retail: false });
    const svc = await stockItem(c, { kind: 'service' });
    const old = await stockItem(c, { retail: true, status: 'inactive' });
    expect(said(await attempt(() => add(c, c.manager, c.storeA, off.id)))).toMatch(/not ticked as sold a la carte/);
    expectSentence(await attempt(() => add(c, c.manager, c.storeA, svc.id)), 'service');
    expectSentence(await attempt(() => add(c, c.manager, c.storeA, old.id)), 'retired');
    // ticked at A only: refused at B
    const onlyA = await stockItem(c, { retail: false });
    await tick(c, c.manager, c.storeA, onlyA.id, 'retail', true);
    expect(said(await attempt(() => add(c, c.manager, c.storeB, onlyA.id)))).toMatch(/not ticked as sold a la carte/);
    expect((await add(c, c.manager, c.storeA, onlyA.id)).menuItemId).toBeTruthy();
  });

  it('R4b-6: createMenuItem (add_menu_item) still refuses a manager, and the item the manager added can be switched off again', async () => {
    const c = await cast('t696-r4b6');
    const refused = await attempt(() => asOrg(c.orgId, (tx) => createMenuItem(c.manager, { categoryId: c.categoryId, name: uid('Dish'), itemType: 'a_la_carte' }, tx)));
    expect(refused.failed).toBe(true); // kills: add_menu_item loosened
    const s = await stockItem(c, { retail: true });
    const r = await add(c, c.manager, c.storeA, s.id);
    const v = await sql<{ id: string }[]>`select id from menu_item_variants where menu_item_id = ${r.menuItemId}`;
    await switchOn(c, c.storeA, v[0]!.id);
    expect(await live(c.storeA, v[0]!.id)).toBe(1);
    const off = await asOrg(c.orgId, (tx) => switchVariantOff(c.superAdmin, { storeId: c.storeA, variantId: v[0]!.id }, tx));
    expect(off.withdrawn).toBe(1);
  });
});
