/**
 * T-685 audit fix M2/M3 - the usage check after the POS v1 pull was retired. TESTER; real Postgres; raw fixtures, NO pull engine.
 * Restores what the deleted t401-s6 (band, post gate, close refusal, audit rulings A3/A4) and t420 (cook credit) files proved, on
 * fixtures that need no pull: a pull that is still in the database (old data, no writer) is inserted by raw SQL only where the
 * snapshot path reads it (`snapshotVariancesFor`).
 *
 * M2: "covered" means the store really lowers stock at each sale ON THAT DATE (`lowersStockAtEachSale`), not "has active menu links".
 */
import { afterAll, describe, expect, it } from 'vitest';
import { auditLogRepo, closeDb } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { postUsage, saveUsageDraft, voidProduction, createProductionDraft, postProduction, setItemStatus } from '@shareat/domain';
import { usageCloseRefusal, unpostedUsageDraftCount } from '../../src/stock/usage-check-report';
import { isWithinUsageTolerance, snapshotVariancesFor, usageVariancesFor } from '../../src/stock/usage-tolerance';
import { testItemCode } from './_fixtures/item-code';
import { asOrg, makeDay, rawLink, rawRule, rawVariant, refusalOf, sold, sql, stockUp, uid, world, type World } from './t401-s5-setup';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const DAY = '2026-08-20';
const MONTH: [string, string] = ['2026-08-01', '2026-08-31'];

// ---------------------------------------------------------------------------------------------------------------------
describe('the band (pure) [kills: < for <=; dividing by actual; floats]', () => {
  const cases: [string, string, string, boolean][] = [
    ['10', '10', '0.10', true], ['10', '11', '0.10', true], ['10', '9', '0.10', true],
    ['10', '11.1', '0.10', false], ['10', '8.9', '0.10', false], ['7', '7.7', '0.10', true], ['3', '3.3', '0.10', true],
    ['10', '15', '0.50', true], ['10', '15.1', '0.50', false],
    ['0', '1', '0.10', false], ['0', '1', '0.50', false], ['0', '0', '0.10', true], ['10', '0', '0.10', false], ['10', '0', '1.00', false],
  ];
  for (const [e, a, t, inside] of cases) {
    it(`expected ${e}, actual ${a}, tolerance ${t} -> ${inside ? 'inside' : 'outside'}`, () => {
      expect(isWithinUsageTolerance(e, a, t)).toBe(inside);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
async function setSwitch(w: World, o: { flag?: boolean; mode?: 'off' | 'test' | 'live'; liveFrom?: string | null } = {}) {
  const flag = o.flag ?? true;
  const mode = o.mode ?? 'live';
  if (flag) {
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${w.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${w.admin.personId}, 'test')`;
  }
  const liveFrom = o.liveFrom === undefined ? (mode === 'live' ? '2026-01-01' : null) : o.liveFrom;
  await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by) values (${w.orgId}, ${w.a.storeId}, ${mode}, ${liveFrom}, ${w.manager.personId})
            on conflict (store_id) do update set mode = excluded.mode, live_from = excluded.live_from`;
}
/** Store A has an ACTIVE menu link to a direct-cheese rule (the old v1 link table, as it stays after T-685). */
async function linkedCheeseRule(w: World) {
  const v = await rawVariant(w, 'Cheese plate');
  await rawRule(w, v, { mode: 'direct', itemId: w.cheese, quantityPerSale: '1' });
  await rawLink(w, w.a.storeId, uid('k'), v);
}
async function draft(w: World, itemId: string, qty: string, over: { storeId?: string; locationId?: string; day?: string; kind?: 'usage' | 'wastage' } = {}): Promise<string> {
  const kind = over.kind ?? 'usage';
  const r = await asOrg(w.orgId, (tx) =>
    saveUsageDraft(tx, over.storeId === w.b.storeId ? w.manager : w.staff, {
      orgId: w.orgId, storeId: over.storeId ?? w.a.storeId, locationId: over.locationId ?? w.a.kitchen, kind, usedOn: over.day ?? DAY,
      ...(kind === 'wastage' ? { reasonCode: 'spoilage' } : {}),
      lines: [{ itemId, quantity: qty }],
    }),
  );
  if (!r.ok) throw new Error(`fixture: draft refused: ${r.reason}`);
  return r.recordId;
}
const post = (w: World, id: string, reason?: string) =>
  asOrg(w.orgId, (tx) => postUsage(tx, w.manager, { recordId: id, ...(reason ? { verifyOutOfTolerance: { reason } } : {}) }));
const close = (w: World) => asOrg(w.orgId, (tx) => usageCloseRefusal(tx, w.orgId, MONTH[0], MONTH[1]));
const variances = (w: World, day = DAY) => asOrg(w.orgId, (tx) => usageVariancesFor(tx, w.orgId, w.a.storeId, day));

describe('M2 - covered means the store really lowers stock at each sale on that date', () => {
  it('an UNSWITCHED store (links, POS v2 off) with an old manual usage record is not flagged and does not block the month close [kills: covered = has active links]', async () => {
    const w = await world('m2a');
    await linkedCheeseRule(w);
    await stockUp(w, w.a.storeId, w.a.kitchen, w.cheese, '1000');
    const id = await draft(w, w.cheese, '5');
    expect(await variances(w)).toEqual([]);
    expect(await refusalOf(() => post(w, id)), 'posts with no reason').toBeNull();
    expect(await close(w)).toBeNull();
  });

  it('the same store switched over (flag on, POS v2 live from before the date) covers the item: expected 0 with actual 5 is out of band, refused without a reason [control]', async () => {
    const w = await world('m2b');
    await linkedCheeseRule(w);
    await setSwitch(w);
    await stockUp(w, w.a.storeId, w.a.kitchen, w.cheese, '1000');
    const id = await draft(w, w.cheese, '5');
    const rows = await variances(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ itemId: w.cheese, expected: '0', withinBand: false });
    expect(await refusalOf(() => post(w, id))).toMatch(/expected/);
    expect(await refusalOf(() => post(w, id, 'I counted it twice'))).toBeNull();
    expect(await close(w), 'verified with a reason: nothing unexplained').toBeNull();
  });

  it('flag off, POS v2 not live, or live only from AFTER the date: nothing is covered; live from the date is covered [kills: any of the three conditions dropped]', async () => {
    const off = await world('m2c1');
    await linkedCheeseRule(off);
    await setSwitch(off, { flag: false });
    expect(await variances(off)).toEqual([]);
    const test = await world('m2c2');
    await linkedCheeseRule(test);
    await setSwitch(test, { mode: 'test' });
    expect(await variances(test)).toEqual([]);
    const later = await world('m2c3');
    await linkedCheeseRule(later);
    await setSwitch(later, { liveFrom: '2026-08-21' });
    expect(await variances(later)).toEqual([]);
    const same = await world('m2c4');
    await linkedCheeseRule(same);
    await setSwitch(same, { liveFrom: DAY });
    expect((await variances(same)).map((v) => v.itemId)).toEqual([same.cheese]);
  });

  it("a recipe rule covers the recipe's active lines (cheese and rice), a no_stock rule covers nothing, an uncovered item never appears", async () => {
    const w = await world('m2d');
    await setSwitch(w);
    const v1 = await rawVariant(w, 'Box');
    await rawRule(w, v1, { mode: 'recipe', recipeId: w.recipeId });
    await rawLink(w, w.a.storeId, uid('k'), v1);
    const v2 = await rawVariant(w, 'Water');
    await rawRule(w, v2, { mode: 'no_stock' });
    await rawLink(w, w.a.storeId, uid('k'), v2);
    await stockUp(w, w.a.storeId, w.a.kitchen, w.coke, '100');
    await draft(w, w.coke, '3');
    const ids = (await variances(w)).map((r) => r.itemId).sort();
    expect(ids).toEqual([w.cheese, w.rice].sort());
  });

  it('DEF-1105: a meat sold on its own with no v1 link is not checked, so package usage of it needs no reason', async () => {
    const w = await world('m2e');
    await setSwitch(w);
    const v = await rawVariant(w, 'Pork plate');
    await rawRule(w, v, { mode: 'direct', itemId: w.pork, quantityPerSale: '1' });
    await sql`
      insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, pricing_mode, amount, withdrawn, created_by)
      values (${w.orgId}, ${w.a.storeId}, ${v}, 'store', now(), 'fixed', '100.00', false, ${w.admin.personId})`;
    await stockUp(w, w.a.storeId, w.a.kitchen, w.pork, '100');
    await draft(w, w.pork, '3');
    expect(await variances(w)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
/** An old pull still in the database (no writer any more): one line with a draft_expected_qty snapshot, linked to the record. */
async function legacyPull(w: World, recordId: string, itemId: string, expected: string, day = DAY): Promise<void> {
  const dayId = await makeDay(w, w.a.storeId, day, sold([{ key: 'a', qty: 1 }]));
  const [p] = await sql<{ id: string }[]>`
    insert into pos_usage_pulls (org_id, store_id, sales_day_id, location_id, snapshot_taken_at) values (${w.orgId}, ${w.a.storeId}, ${dayId}, ${w.a.kitchen}, now()) returning id`;
  await sql`
    insert into pos_usage_pull_lines (pull_id, section, line_key, pos_item_key, pos_item_name, item_id, location_id, quantity, usage_record_id, draft_expected_qty)
    values (${p!.id}, 'direct', ${uid('l')}, 'a', 'a', ${itemId}, ${w.a.kitchen}, ${expected}, ${recordId}, ${expected})`;
}
const snap = (w: World, recordId: string, lines: { itemId: string; quantity: string }[], locationId = w.a.kitchen) =>
  asOrg(w.orgId, (tx) => snapshotVariancesFor(tx, w.orgId, { id: recordId, storeId: w.a.storeId, usedOn: DAY, locationId }, lines));

describe('M3 - snapshot verdicts (audit rulings A3/A4) on an old pull row', () => {
  it("judged against the record's own snapshot: 10 of 10 inside, 12 of 10 outside; no snapshot = nothing to judge [kills: live recomputation]", async () => {
    const w = await world('m3a');
    const r = await draft(w, w.cheese, '12');
    expect(await snap(w, r, [{ itemId: w.cheese, quantity: '12' }])).toEqual([]);
    await legacyPull(w, r, w.cheese, '10');
    expect((await snap(w, r, [{ itemId: w.cheese, quantity: '10' }]))[0]).toMatchObject({ withinBand: true });
    expect((await snap(w, r, [{ itemId: w.cheese, quantity: '12' }]))[0]).toMatchObject({ withinBand: false });
  });

  it("an item whose line staff deleted still counts (actual 0 against its snapshot); other records' quantities never count [kills: only items present; summing the day]", async () => {
    const w = await world('m3b');
    const r = await draft(w, w.coke, '1');
    await draft(w, w.cheese, '10'); // another record holding cheese
    await legacyPull(w, r, w.cheese, '10');
    const rows = await snap(w, r, [{ itemId: w.coke, quantity: '1' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ itemId: w.cheese, withinBand: false });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('M3 - the month close refusal', () => {
  it('a DRAFT blocks with a sentence about drafts; voided it no longer blocks; another month and another org never block', async () => {
    const w = await world('m3c');
    const other = await world('m3c-other');
    await draft(other, other.cheese, '1');
    await draft(w, w.cheese, '1', { day: '2026-07-31' });
    expect(await close(w), 'July draft is not August').toBeNull();
    const aug = await draft(w, w.cheese, '1');
    expect(await close(w)).toMatch(/1 usage record is still a draft/);
    await sql`update stock_usage_records set status = 'void', voided_at = now(), voided_by = ${w.admin.personId}, void_reason = 'fixture' where id = ${aug}`;
    expect(await close(w)).toBeNull();
  });

  it('a wastage draft does not hold the month open', async () => {
    const w = await world('m3d');
    await draft(w, w.cheese, '1', { kind: 'wastage' });
    expect(await close(w)).toBeNull();
  });

  it('posted out of band with no reason blocks ("outside the tolerance"); a verification row explains it; an auto-posted record never blocks', async () => {
    const w = await world('m3e');
    await stockUp(w, w.a.storeId, w.a.kitchen, w.cheese, '1000');
    const id = await draft(w, w.cheese, '12');
    await legacyPull(w, id, w.cheese, '10');
    // post it with the gate bypassed (raw): an unexplained out-of-band post
    await sql`update stock_usage_records set status = 'posted', posted_at = now(), posted_by = ${w.manager.personId} where id = ${id}`;
    expect(await close(w)).toMatch(/outside the tolerance/);
    await asOrg(w.orgId, (tx) =>
      auditLogRepo.append(tx, w.orgId, { actorPersonId: w.manager.personId, action: 'stock.usage_tolerance_verified', storeId: w.a.storeId, entityId: id, before: null, after: { itemId: w.cheese, businessDate: DAY, expected: '10', actual: '12', tolerance: '0.1', reason: 'counted' }, source: 'web' }));
    expect(await close(w)).toBeNull();
  });

  it('an auto-posted out-of-band record never blocks [kills: counting auto-posted as unexplained]', async () => {
    const w = await world('m3e2');
    const id = await draft(w, w.cheese, '12');
    await legacyPull(w, id, w.cheese, '10');
    await sql`update stock_usage_records set status = 'posted', posted_at = now(), posted_by = ${w.manager.personId}, auto_posted = true where id = ${id}`;
    expect(await close(w)).toBeNull();
  });
});

describe('M3 - the day-close draft count', () => {
  it("counts that store's usage drafts of that date only: not posted, void, wastage, another date or store; a person with no scope is refused", async () => {
    const w = await world('m3f');
    await stockUp(w, w.a.storeId, w.a.kitchen, w.cheese, '1000');
    await draft(w, w.cheese, '1');
    await draft(w, w.coke, '1');
    await draft(w, w.cheese, '1', { day: '2026-08-19' });
    await draft(w, w.cheese, '1', { kind: 'wastage' });
    await draft(w, w.cheese, '1', { storeId: w.b.storeId, locationId: w.b.kitchen });
    await stockUp(w, w.a.storeId, w.a.kitchen, w.sauce, '100');
    const posted = await draft(w, w.sauce, '1');
    expect(await refusalOf(() => post(w, posted)), 'fixture: the post went through').toBeNull();
    const voided = await draft(w, w.pork, '1');
    await sql`update stock_usage_records set status = 'void', voided_at = now(), voided_by = ${w.admin.personId}, void_reason = 'fixture' where id = ${voided}`;
    const n = (actor: Actor, storeId = w.a.storeId) => asOrg(w.orgId, (tx) => unpostedUsageDraftCount(tx, actor, { storeId, businessDate: DAY }));
    expect(await n(w.staff)).toBe(2);
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Outsider') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${w.b.storeId})`;
    await expect(n({ personId: p!.id, orgId: w.orgId })).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('M3 - posted cooking is credited to the usage check (t420)', () => {
  async function cookWorld() {
    const w = await world('t420');
    const [adobo] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${w.orgId}, ${testItemCode()}, 'Adobo', 'raw_material', 'kg', ${w.admin.personId}) returning id`;
    const [rec] = await sql<{ id: string }[]>`insert into production_recipes (org_id, name, output_item_id, output_quantity, created_by) values (${w.orgId}, 'Pork cook', ${adobo!.id}, 0.5, ${w.admin.personId}) returning id`;
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${rec!.id}, ${w.pork}, 500, 'g')`;
    await stockUp(w, w.a.storeId, w.a.kitchen, w.pork, '100');
    await stockUp(w, w.a.storeId, w.a.display!, w.pork, '100');
    return { w, adobo: adobo!.id, recipeId: rec!.id };
  }
  const cook = async (c: Awaited<ReturnType<typeof cookWorld>>, locationId: string) => {
    const d = await asOrg(c.w.orgId, (tx) =>
      createProductionDraft(tx, c.w.manager, {
        orgId: c.w.orgId, storeId: c.w.a.storeId, locationId, kind: 'cook', producedOn: DAY, labourCost: '0', recipeId: c.recipeId, inputs: [],
        outputs: [{ itemId: c.adobo, quantity: '0.5', unit: 'kg' }],
      } as Parameters<typeof createProductionDraft>[2]),
    );
    if (!d.ok) throw new Error(`fixture: cook draft refused: ${d.reason}`);
    const p = await asOrg(c.w.orgId, (tx) => postProduction(tx, c.w.manager, { recordId: d.recordId }));
    if (!p.ok) throw new Error(`fixture: cook post refused: ${JSON.stringify(p)}`);
    return d.recordId;
  };

  it('snapshot 0.700, staff record 0.200, a posted cook of 0.500 in the SAME room -> cooked 0.500 and inside the band; a cook in another room, or a voided one, gives no credit [kills: no credit; store-wide credit; void counted]', async () => {
    const c = await cookWorld();
    const r = await draft(c.w, c.w.pork, '0.2');
    await legacyPull(c.w, r, c.w.pork, '0.7');
    expect((await snap(c.w, r, [{ itemId: c.w.pork, quantity: '0.2' }]))[0], 'control: no cook').toMatchObject({ cooked: '0', withinBand: false });
    await cook(c, c.w.a.display!);
    expect((await snap(c.w, r, [{ itemId: c.w.pork, quantity: '0.2' }]))[0], 'other room').toMatchObject({ cooked: '0', withinBand: false });
    const id = await cook(c, c.w.a.kitchen);
    expect((await snap(c.w, r, [{ itemId: c.w.pork, quantity: '0.2' }]))[0]).toMatchObject({ cooked: '0.500', withinBand: true });
    const v = await asOrg(c.w.orgId, (tx) => voidProduction(tx, c.w.manager, { recordId: id, reason: 'cooked the wrong thing' }));
    expect(v.ok).toBe(true);
    expect((await snap(c.w, r, [{ itemId: c.w.pork, quantity: '0.2' }]))[0]).toMatchObject({ cooked: '0', withinBand: false });
  });

  it('the month close judges with cooking at close time: posted 0.200 + cook 0.500 against 0.700 -> no refusal; void the cook -> "outside the tolerance"', async () => {
    const c = await cookWorld();
    const r = await draft(c.w, c.w.pork, '0.2');
    await legacyPull(c.w, r, c.w.pork, '0.7');
    await sql`update stock_usage_records set status = 'posted', posted_at = now(), posted_by = ${c.w.manager.personId} where id = ${r}`;
    const id = await cook(c, c.w.a.kitchen);
    expect(await close(c.w)).toBeNull();
    await asOrg(c.w.orgId, (tx) => voidProduction(tx, c.w.manager, { recordId: id, reason: 'cooked the wrong thing' }));
    expect(await close(c.w)).toMatch(/outside the tolerance/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe('T-685 L8 - an item named by an active menu rule cannot be retired, with or without an old v1 link', () => {
  const retire = (w: World, itemId: string) =>
    refusalOf(() => asOrg(w.orgId, (tx) => setItemStatus(tx, w.superAdmin, { itemId, status: 'inactive' })));

  it('a direct rule on an active menu variant blocks retiring its item (no link row at all) [kills: readout gated on links]', async () => {
    const w = await world('l8a');
    const v = await rawVariant(w, 'Cheese plate');
    await rawRule(w, v, { mode: 'direct', itemId: w.cheese, quantityPerSale: '1' });
    expect(await retire(w, w.cheese)).toMatch(/menu stock rule/);
    const [row] = await sql<{ status: string }[]>`select status from items where id = ${w.cheese}`;
    expect(row!.status).toBe('active');
    expect(await retire(w, w.pork), 'control: an item no rule names retires').toBeNull();
  });

  it("a recipe rule blocks retiring the recipe's ingredient; a replaced rule and a retired menu item do not [kills: counting replaced rules / retired items]", async () => {
    const w = await world('l8b');
    const v = await rawVariant(w, 'Box');
    await rawRule(w, v, { mode: 'recipe', recipeId: w.recipeId });
    expect(await retire(w, w.rice)).toMatch(/menu stock rule/);
    const v2 = await rawVariant(w, 'Rice bowl');
    await rawRule(w, v2, { mode: 'direct', itemId: w.sauce, quantityPerSale: '1' });
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, effective_from, created_by) values (${w.orgId}, ${v2}, 'no_stock', now() + interval '1 second', ${w.admin.personId})`;
    await new Promise((r) => setTimeout(r, 1500));
    expect(await retire(w, w.sauce), 'the rule naming sauce was replaced').toBeNull();
    const v3 = await rawVariant(w, 'Old plate');
    await rawRule(w, v3, { mode: 'direct', itemId: w.coke, quantityPerSale: '1' });
    await sql`update menu_items set status = 'retired' where id = (select menu_item_id from menu_item_variants where id = ${v3})`;
    expect(await retire(w, w.coke), 'a retired menu item does not hold the item').toBeNull();
  });
});
