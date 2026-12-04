import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * T-673 S2 (Ian, 3 Dec 2026: "the inventory must link so it automatically becomes unavailable when no inventory") - sold out BY ITSELF at zero stock. Migration 0309.
 * Real Postgres. A sale goes through the REAL `completeSale` (t531 `sell`); raw SQL is the oracle. Every case names the mutant it kills: [kills: ...].
 */
vi.mock('../../src/pos/per-sale-gate', async (orig) => {
  const m = await orig<typeof import('../../src/pos/per-sale-gate')>();
  return { ...m, lowersStockAtEachSale: vi.fn(m.lowersStockAtEachSale) };
});

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core';
import { lowersStockAtEachSale } from '../../src/pos/per-sale-gate';
import { transferNow } from '../../src/stock/transfers';
import { quantity } from '../../src/stock/quantity';
import { soldOutRepo, stockUsageRepo } from '@shareat/db';
import { clearSoldOut, markSoldOut } from '../../src/pos';
import { clearAutoSoldOutWhereStocked, evaluateAutoSoldOut, evaluateDayStartForOrg } from '../../src/stock/auto-sold-out';
import { recordMovement, recordMovements } from '../../src/stock/record-movement';
import { soldOutDayStartSweep } from '../../src/scheduler';
import { RATES } from './_fixtures/t525-pos';
import { asOrg, closeAll, sell, sql, world, type World } from './_fixtures/t531-day-close';

afterAll(async () => {
  await closeAll();
});

// The BUSINESS date of now (the day starts at 04:00): between midnight and 04:00 it is still yesterday.
const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
// Fixed-clock cases are built on the fixture's own business date, never a literal date (a literal goes stale the next day).
const NEXT_DAY = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const AT = () => new Date();
const SYSTEM_NAME = 'POS usage pull (system)';

/** A live world with the per-sale flag On, menu rules, a default room, and `kg` of the stock item on hand (one layer). Pork AND cola both depend on that one item (the fixture's rules). */
async function stocked(o: { kg?: string; flag?: boolean } = {}) {
  const f = await world('live', TODAY);
  const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
  const [r] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${f.orgId}, ${f.storeId}, 'MAIN', 'Main room', ${t!.id}, 'operating', true, ${f.personId}) returning id`;
  const kg = o.kg ?? '10';
  await movement(f, r!.id, f.stockItemId, kg, 'receipt');
  if (o.flag !== false) await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
  await sql`insert into menu_usage_source_switches (org_id, store_id, source, reason, created_by) values (${f.orgId}, ${f.storeId}, 'menu_rules', 'test', ${f.adminId})`;
  return { f, roomId: r!.id, typeId: t!.id };
}

/** A raw ledger row + layer (bypasses the domain hook on purpose: it is the "before" the hook is tested against). */
async function movement(f: World, roomId: string, itemId: string, qty: string, kind: 'receipt' | 'usage' = 'receipt') {
  const [m] = await sql<{ id: string }[]>`
    insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
    values (${f.orgId}, ${f.storeId}, ${roomId}, ${itemId}, now() - interval '3 days', ${qty}, ${kind}, 'test', ${globalThis.crypto.randomUUID()}, ${f.personId}) returning id`;
  if (Number(qty) > 0) {
    await sql`
      insert into stock_layers (org_id, store_id, item_id, received_at, quantity, unit_cost, remaining_quantity, source, source_id, movement_id)
      values (${f.orgId}, ${f.storeId}, ${itemId}, now() - interval '3 days', ${qty}, '100', ${qty}, 'delivery', ${globalThis.crypto.randomUUID()}, ${m!.id})`;
  }
}

const itemCode = () => `${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'A')}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`;
const porkSale = (f: World, qty = 1, at: Date = AT()) => sell(f, { at, items: [{ item: f.menu.pork, qty }], pay: [{ tenderId: f.cash, amount: String(qty * 250 + 1000) + '.00' }] });

type Row = { id: string; variant_id: string | null; menu_item_id: string; business_date: string; reason: string; set_by_person_id: string; cleared_at: Date | null; cleared_by_person_id: string | null };
const marks = (f: World) => sql<Row[]>`select id, variant_id, menu_item_id, business_date::text, reason, set_by_person_id, cleared_at, cleared_by_person_id from menu_sold_out where org_id = ${f.orgId} order by set_at, id`;
const active = async (f: World) => (await marks(f)).filter((r) => r.cleared_at === null);
const auditOf = (f: World, action: string) => sql<{ entity_id: string; actor_person_id: string | null; after: Record<string, unknown> | null }[]>`select entity_id, actor_person_id, after from audit_log where org_id = ${f.orgId} and action = ${action} order by recorded_at, id`;
const stateVersion = async (f: World): Promise<number> => Number((await sql<{ v: string }[]>`select state_version::text v from pos_stores where org_id = ${f.orgId} and store_id = ${f.storeId}`)[0]!.v);
const systemId = async (f: World) => (await sql<{ id: string }[]>`select id from persons where org_id = ${f.orgId} and display_name = ${SYSTEM_NAME}`)[0]?.id;
const stockIn = (f: World, roomId: string, itemId: string, qty: string) =>
  asOrg(f.orgId, (tx) => recordMovement(tx, { orgId: f.orgId, storeId: f.storeId, locationId: roomId, itemId, movedAt: new Date(), quantity: qty as never, kind: 'receipt', sourceType: 'test', sourceId: globalThis.crypto.randomUUID(), createdBy: f.personId }));
const stockOut = (f: World, roomId: string, itemId: string, qty: string) =>
  asOrg(f.orgId, (tx) => recordMovement(tx, { orgId: f.orgId, storeId: f.storeId, locationId: roomId, itemId, movedAt: new Date(), quantity: `-${qty}` as never, kind: 'usage', sourceType: 'test', sourceId: globalThis.crypto.randomUUID(), createdBy: f.personId }));
const dayStart = (f: World, at: Date = AT()) => asOrg(f.orgId, (tx) => evaluateDayStartForOrg(tx, f.orgId, at));
const clearByPerson = (f: World, item: { itemId: string; variantId: string }) =>
  asOrg(f.orgId, (tx) => clearSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: item.itemId, variantId: item.variantId }, RATES));

describe('T-673 S2 - sold out by itself at zero (rule 6)', () => {
  it('a sale that takes the stock to 0 marks every à-la-carte size that depends on it, reason auto_stock, set by the system person, audited, and the tablets are told [kills: no evaluator after the sale; reason left manual; a person as the actor; no state bump; no audit]', async () => {
    const { f } = await stocked({ kg: '0.2' });
    const v0 = await stateVersion(f);
    await porkSale(f, 1); // takes the last 0.2 kg
    const live = await active(f);
    expect(live.map((r) => r.variant_id).sort()).toEqual([f.menu.pork.variantId, f.menu.cola.variantId].sort()); // pork AND cola use the one item
    expect(live.every((r) => r.reason === 'auto_stock' && r.business_date === TODAY)).toBe(true);
    const sys = await systemId(f);
    expect(sys).toBeDefined();
    expect(live.every((r) => r.set_by_person_id === sys)).toBe(true);
    expect((await auditOf(f, 'menu.sold_out_auto_set')).length).toBe(2);
    expect((await auditOf(f, 'menu.sold_out_auto_set'))[0]!.actor_person_id).toBeNull(); // the system, not a person
    expect(await stateVersion(f)).toBeGreaterThan(v0);
    // package lines never become sold out by stock
    expect(live.some((r) => r.menu_item_id === f.menu.unli.itemId)).toBe(false);
  });

  it('while any stock is left nothing is marked; at exactly 0 it is [kills: <= turned into <; a threshold above zero]', async () => {
    const { f } = await stocked({ kg: '0.5' });
    await porkSale(f, 1); // 0.5 -> 0.3
    expect(await active(f)).toHaveLength(0);
    await porkSale(f, 1); // 0.3 -> 0.1
    expect(await active(f)).toHaveLength(0);
    await porkSale(f, 1); // wants 0.2, takes the last 0.1 (clamp): 0
    expect(await active(f)).toHaveLength(2);
  });

  it('store-wide: zero in the default room but stock in another room is NOT sold out [kills: reading the default room only]', async () => {
    const { f, typeId } = await stocked({ kg: '0.2' });
    await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
    const [r2] = await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
      values (${f.orgId}, ${f.storeId}, 'BACK', 'Back room', ${typeId}, 'operating', false, ${f.personId}) returning id`;
    await movement(f, r2!.id, f.stockItemId, '5');
    await porkSale(f, 1); // default room hits 0, store-wide 5
    expect(await active(f)).toHaveLength(0);
  });

  it('ANY recipe ingredient at zero blocks the item [kills: checking only the first ingredient / only the direct item]', async () => {
    const { f, roomId } = await stocked({ kg: '10' });
    const [b] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${itemCode()}, 'Sauce', 'raw_material', 'kg', ${f.personId}) returning id`;
    await movement(f, roomId, b!.id, '1');
    await movement(f, roomId, b!.id, '-1', 'usage'); // tracked, now exactly 0
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${f.recipeId}, ${f.stockItemId}, 100, 'g')`;
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${f.recipeId}, ${b!.id}, 50, 'g')`;
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, created_by) values (${f.orgId}, ${f.menu.cola.variantId}, 'recipe', ${f.recipeId}, ${f.personId})`;
    await dayStart(f);
    const live = await active(f);
    expect(live.map((r) => r.variant_id)).toEqual([f.menu.cola.variantId]); // cola by its recipe; pork (direct, stocked) stays on
  });

  it('an item the store never moved is untracked, not out of stock: nothing is marked [kills: reading "no movements" as zero]', async () => {
    const { f } = await stocked();
    const [fresh] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${itemCode()}, 'Never stocked', 'raw_material', 'kg', ${f.personId}) returning id`;
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${f.orgId}, ${f.menu.cola.variantId}, 'direct', ${fresh!.id}, 1, ${f.personId})`;
    await dayStart(f);
    expect(await active(f)).toHaveLength(0);
  });

  it('only where per-sale counting is effective: flag Off, or a store on the old pull, marks nothing [kills: dropping the lowersStockAtEachSale gate]', async () => {
    const a = await stocked({ kg: '0.2', flag: false });
    await movement(a.f, a.roomId, a.f.stockItemId, '-0.2', 'usage');
    await dayStart(a.f);
    expect(await active(a.f)).toHaveLength(0);
    const b = await stocked({ kg: '0.2' });
    await movement(b.f, b.roomId, b.f.stockItemId, '-0.2', 'usage');
    await sql`insert into menu_usage_source_switches (org_id, store_id, source, reason, created_by) values (${b.f.orgId}, ${b.f.storeId}, 'v1_pos_map', 'test', ${b.f.adminId})`;
    await dayStart(b.f);
    expect(await active(b.f)).toHaveLength(0);
  });

  it('a stock-out that is not a sale (wastage, transfer out, a count down) also runs the item out [kills: the hook ignoring negative movements]', async () => {
    const { f, roomId } = await stocked({ kg: '3' });
    await stockOut(f, roomId, f.stockItemId, '3');
    expect((await active(f)).map((r) => r.reason)).toEqual(['auto_stock', 'auto_stock']);
  });

  it('the day-start sweep marks what is already at zero; run twice it writes once [kills: no day-start pass; a non-idempotent insert]', async () => {
    const { f, roomId } = await stocked({ kg: '1' });
    await movement(f, roomId, f.stockItemId, '-1', 'usage');
    const first = await dayStart(f);
    expect(first.marked).toBe(2);
    const second = await dayStart(f);
    expect(second.marked).toBe(0);
    expect(await marks(f)).toHaveLength(2);
  });

  it('AFTER MIDNIGHT: at 02:10 Manila the day-start sweep marks the PREVIOUS calendar date (the business day starts at 04:00, not midnight) [kills: taking the calendar date of the clock]', async () => {
    const { f, roomId } = await stocked({ kg: '1' });
    await movement(f, roomId, f.stockItemId, '-1', 'usage');
    const at = new Date(`${TODAY}T18:10:00Z`); // NEXT_DAY 02:10 Manila
    await dayStart(f, at);
    const live = await active(f);
    expect(live).toHaveLength(2);
    expect(live.every((r) => r.business_date === TODAY)).toBe(true);
    // and at 04:05 the same morning it is the new day: a fresh row for NEXT_DAY
    await dayStart(f, new Date(`${TODAY}T20:05:00Z`));
    expect((await active(f)).map((r) => r.business_date).sort()).toEqual([TODAY, TODAY, NEXT_DAY, NEXT_DAY]);
  });

  it('the scheduler sweep runs the same work under a scheduler_runs row for the job [kills: a sweep that is not recorded / not wired]', async () => {
    const { f, roomId } = await stocked({ kg: '1' });
    await movement(f, roomId, f.stockItemId, '-1', 'usage');
    const r = await soldOutDayStartSweep({ orgId: f.orgId, now: AT(), trigger: 'manual' });
    expect(r.hadFailures).toBe(false);
    expect(r.outcomes[0]!.marked).toBe(2);
    const runs = await sql<{ job: string; outcome: string }[]>`select job, outcome from scheduler_runs where org_id = ${f.orgId} and job = 'sold_out_day_start'`;
    expect(runs).toEqual([{ job: 'sold_out_day_start', outcome: 'ok' }]);
  });

  it('a failure while marking NEVER fails the sale: the receipt and the stock stand, nothing is marked [kills: the evaluator outside its savepoint / its error not swallowed]', async () => {
    const { f } = await stocked({ kg: '0.2' });
    await sql.unsafe(`create or replace function t673s2_boom() returns trigger language plpgsql as $$ begin if new.org_id = '${f.orgId}' and new.reason = 'auto_stock' then raise exception 'boom'; end if; return new; end $$`);
    await sql.unsafe('create trigger t673s2_boom before insert on menu_sold_out for each row execute function t673s2_boom()');
    try {
      await porkSale(f, 1);
    } finally {
      await sql.unsafe('drop trigger if exists t673s2_boom on menu_sold_out');
    }
    const [rc] = await sql<{ n: number }[]>`select count(*)::int n from pos_sales_receipts where org_id = ${f.orgId}`;
    expect(rc!.n).toBe(1);
    expect(await marks(f)).toHaveLength(0);
    const [oh] = await sql<{ q: string }[]>`select coalesce(sum(quantity), 0)::text q from stock_movements where org_id = ${f.orgId}`;
    expect(oh!.q).toBe('0.000');
  });
});

describe('T-673 S2 - auto clear on stock-in (rule 6, second half)', () => {
  it('a stock-in that brings the item above zero clears the system mark, audited, tablets told; the system person clears it [kills: no clear hook; a clear that leaves cleared_by empty]', async () => {
    const { f, roomId } = await stocked({ kg: '0.2' });
    await porkSale(f, 1);
    expect(await active(f)).toHaveLength(2);
    const v0 = await stateVersion(f);
    await stockIn(f, roomId, f.stockItemId, '4');
    expect(await active(f)).toHaveLength(0);
    const sys = await systemId(f);
    expect((await marks(f)).every((r) => r.cleared_by_person_id === sys)).toBe(true);
    expect(await auditOf(f, 'menu.sold_out_auto_cleared')).toHaveLength(2);
    expect(await stateVersion(f)).toBeGreaterThan(v0);
  });

  it('a stock-in of an UNRELATED item leaves the mark standing [kills: clearing on any positive movement]', async () => {
    const { f, roomId } = await stocked({ kg: '0.2' });
    await porkSale(f, 1);
    const [other] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${itemCode()}, 'Unrelated', 'raw_material', 'kg', ${f.personId}) returning id`;
    await stockIn(f, roomId, other!.id, '9');
    expect(await active(f)).toHaveLength(2);
  });

  it('a recipe item stays sold out until EVERY zero ingredient is back [kills: clearing when one ingredient arrives]', async () => {
    const { f, roomId } = await stocked({ kg: '10' });
    const [b] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${itemCode()}, 'Sauce', 'raw_material', 'kg', ${f.personId}) returning id`;
    const [c] = await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by) values (${f.orgId}, ${itemCode()}, 'Cheese', 'raw_material', 'kg', ${f.personId}) returning id`;
    for (const id of [b!.id, c!.id]) {
      await movement(f, roomId, id, '1');
      await movement(f, roomId, id, '-1', 'usage');
    }
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${f.recipeId}, ${b!.id}, 50, 'g'), (${f.recipeId}, ${c!.id}, 50, 'g')`;
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, created_by) values (${f.orgId}, ${f.menu.cola.variantId}, 'recipe', ${f.recipeId}, ${f.personId})`;
    await dayStart(f);
    expect(await active(f)).toHaveLength(1);
    await stockIn(f, roomId, b!.id, '2');
    expect(await active(f)).toHaveLength(1); // cheese still zero
    await stockIn(f, roomId, c!.id, '2');
    expect(await active(f)).toHaveLength(0);
  });
});

describe('T-673 S2 - manual rows and the staff override (rules 5 and 7)', () => {
  it('a MANUAL mark is never cleared by a stock-in, and a manual whole-item mark is not doubled by an auto one [kills: the system clearing manual rows; the system marking over a manual row]', async () => {
    const { f, roomId } = await stocked({ kg: '0.2' });
    await asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.cola.itemId, variantId: null }, RATES));
    await porkSale(f, 1); // zero: pork gets an auto row; cola is already out (manual whole item)
    const rows = await active(f);
    expect(rows.filter((r) => r.reason === 'manual')).toHaveLength(1);
    expect(rows.filter((r) => r.reason === 'auto_stock').map((r) => r.menu_item_id)).toEqual([f.menu.pork.itemId]);
    await stockIn(f, roomId, f.stockItemId, '5');
    const after = await active(f);
    expect(after.map((r) => r.reason)).toEqual(['manual']); // the auto row went, the manual row stands
  });

  it('a person pressing "Available again" wins: the day-start sweep does not re-mark it that day [kills: re-marking over a staff override]', async () => {
    const { f } = await stocked({ kg: '0.2' });
    await porkSale(f, 1);
    await clearByPerson(f, f.menu.pork);
    expect((await active(f)).map((r) => r.variant_id)).toEqual([f.menu.cola.variantId]);
    await dayStart(f);
    expect((await active(f)).map((r) => r.variant_id)).toEqual([f.menu.cola.variantId]); // pork stays available
  });

  it('...unless another sale happens AFTER the override; a sale made BEFORE it (an offline replay) does not [kills: a flat "never re-mark today"; ignoring the override time]', async () => {
    const { f } = await stocked({ kg: '0.2' });
    await porkSale(f, 1);
    await clearByPerson(f, f.menu.pork);
    const [{ cleared_at }] = (await marks(f)).filter((r) => r.variant_id === f.menu.pork.variantId && r.cleared_at) as [Row];
    // an offline sale made just BEFORE the override (after the rules existed), replayed now: the staff member already knew
    await asOrg(f.orgId, (tx) => evaluateAutoSoldOut(tx, f.orgId, f.storeId, { trigger: 'sale', at: new Date(cleared_at!.getTime() - 1), businessDate: TODAY, soldVariantIds: [f.menu.pork.variantId] }));
    expect((await active(f)).map((r) => r.variant_id)).toEqual([f.menu.cola.variantId]);
    // a sale AFTER the override: sold out again
    await asOrg(f.orgId, (tx) => evaluateAutoSoldOut(tx, f.orgId, f.storeId, { trigger: 'sale', at: new Date(cleared_at!.getTime() + 60_000), businessDate: TODAY, soldVariantIds: [f.menu.pork.variantId] }));
    expect((await active(f)).map((r) => r.variant_id).sort()).toEqual([f.menu.pork.variantId, f.menu.cola.variantId].sort());
  });

  it('the SYSTEM clearing its own row is not an override: a later stock-out marks it again [kills: treating every clear as a staff override]', async () => {
    const { f, roomId } = await stocked({ kg: '0.2' });
    await porkSale(f, 1);
    await stockIn(f, roomId, f.stockItemId, '4'); // system clears both
    expect(await active(f)).toHaveLength(0);
    await stockOut(f, roomId, f.stockItemId, '4'); // out again
    expect(await active(f)).toHaveLength(2);
  });

  it('the repo itself refuses to clear a manual row [kills: clearAutoMark without its reason filter]', async () => {
    const { f } = await stocked({ kg: '9' });
    await asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.cola.itemId, variantId: null }, RATES));
    const [m] = await marks(f);
    const done = await asOrg(f.orgId, async (tx) => soldOutRepo.clearAutoMark(tx, f.orgId, m!.id, (await stockUsageRepo.systemAuthorId(tx, f.orgId))));
    expect(done).toBe(false);
    expect(await active(f)).toHaveLength(1);
  });

  it('clearAutoSoldOutWhereStocked leaves manual rows alone even when called directly and stock is plentiful [kills: a clear that ignores reason]', async () => {
    const { f } = await stocked({ kg: '9' });
    await asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.cola.itemId, variantId: null }, RATES));
    expect(await asOrg(f.orgId, (tx) => clearAutoSoldOutWhereStocked(tx, f.orgId, f.storeId))).toBe(0);
    expect(await active(f)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// FIX PASS (audit + BOSS rulings, 4 Dec 2026)
// ---------------------------------------------------------------------------------------------------------------------------------------
const gateCalls = () => vi.mocked(lowersStockAtEachSale);
const movRow = (f: World, roomId: string, itemId: string, qty: string, kind: 'receipt' | 'usage' | 'transfer_in' | 'transfer_out') => ({
  orgId: f.orgId, storeId: f.storeId, locationId: roomId, itemId, movedAt: new Date(), quantity: qty as never, kind, sourceType: 'test', sourceId: globalThis.crypto.randomUUID(), createdBy: f.personId,
});
async function secondRoom(f: World, typeId: string): Promise<string> {
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const [r] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${f.orgId}, ${f.storeId}, 'ROOM2', 'Second room', ${typeId}, 'operating', false, ${f.personId}) returning id`;
  return r!.id;
}

describe('T-673 S2 fix - one settle per batch, on the net state (audit finding 4 + hook cost)', () => {
  it('a transfer between two rooms of ONE store writes no sold-out row, no audit and no tablet bump, and asks the gate once [kills: a per-row hook / transferNow not batched]', async () => {
    const { f, roomId, typeId } = await stocked({ kg: '5' });
    const room2 = await secondRoom(f, typeId);
    const v0 = await stateVersion(f);
    gateCalls().mockClear();
    const res = await asOrg(f.orgId, (tx) => transferNow(tx, { storeId: f.storeId, fromLocationId: roomId, toLocationId: room2, lines: [{ itemId: f.stockItemId, quantity: quantity('5') }], actor: f.admin }));
    expect(res.ok).toBe(true);
    expect(await marks(f)).toHaveLength(0);
    expect(await auditOf(f, 'menu.sold_out_auto_set')).toHaveLength(0);
    expect(await auditOf(f, 'menu.sold_out_auto_cleared')).toHaveLength(0);
    expect(await stateVersion(f)).toBe(v0);
    expect(gateCalls()).toHaveBeenCalledTimes(1);
  });

  it('a production-shaped batch (the same item consumed then produced) never shows the transient zero [kills: a hook that settles per row]', async () => {
    const { f, roomId } = await stocked({ kg: '2' });
    const v0 = await stateVersion(f);
    await asOrg(f.orgId, (tx) => recordMovements(tx, [movRow(f, roomId, f.stockItemId, '-2', 'usage'), movRow(f, roomId, f.stockItemId, '3', 'receipt')]));
    expect(await marks(f)).toHaveLength(0);
    expect(await stateVersion(f)).toBe(v0);
  });

  it('a batch that nets to zero DOES mark, once per size [kills: a batch that never evaluates]', async () => {
    const { f, roomId } = await stocked({ kg: '3' });
    gateCalls().mockClear();
    await asOrg(f.orgId, (tx) => recordMovements(tx, [movRow(f, roomId, f.stockItemId, '-2', 'usage'), movRow(f, roomId, f.stockItemId, '-1', 'usage')]));
    expect((await active(f)).map((r) => r.reason)).toEqual(['auto_stock', 'auto_stock']);
    expect(gateCalls()).toHaveBeenCalledTimes(1);
  });

  it('a flag-off store costs ONE gate read for a whole batch, not one per row [kills: gating per row]', async () => {
    const { f, roomId } = await stocked({ kg: '9', flag: false });
    gateCalls().mockClear();
    await asOrg(f.orgId, (tx) => recordMovements(tx, [1, 2, 3, 4, 5].map(() => movRow(f, roomId, f.stockItemId, '-1', 'usage'))));
    expect(gateCalls()).toHaveBeenCalledTimes(1);
    expect(await marks(f)).toHaveLength(0);
  });

  it('only the sizes that use a touched item are read: an unrelated item reads none, the used item reads its sizes [kills: reading the whole store menu per movement]', async () => {
    const { f } = await stocked({ kg: '1' });
    const all = await asOrg(f.orgId, (tx) => soldOutRepo.autoSoldOutCandidates(tx, f.orgId, f.storeId));
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(await asOrg(f.orgId, (tx) => soldOutRepo.autoSoldOutCandidates(tx, f.orgId, f.storeId, [globalThis.crypto.randomUUID()]))).toHaveLength(0);
    expect(await asOrg(f.orgId, (tx) => soldOutRepo.autoSoldOutCandidates(tx, f.orgId, f.storeId, [f.stockItemId]))).toHaveLength(all.length);
  });
});

describe('T-673 S2 fix - a swallowed failure leaves a trace', () => {
  it('the hook failure is LOGGED with the store (and still never fails the movement) [kills: an empty catch]', async () => {
    const { f, roomId } = await stocked({ kg: '1' });
    const spy = vi.spyOn(logger, 'error').mockImplementation((() => undefined) as never);
    await sql.unsafe(`create or replace function t673s2_boom2() returns trigger language plpgsql as $$ begin if new.org_id = '${f.orgId}' and new.reason = 'auto_stock' then raise exception 'boom2'; end if; return new; end $$`);
    await sql.unsafe('create trigger t673s2_boom2 before insert on menu_sold_out for each row execute function t673s2_boom2()');
    try {
      await stockOut(f, roomId, f.stockItemId, '1');
    } finally {
      await sql.unsafe('drop trigger if exists t673s2_boom2 on menu_sold_out');
    }
    const logged = spy.mock.calls.map((c) => c[0] as Record<string, unknown>).find((o) => o && o.storeId === f.storeId);
    spy.mockRestore();
    expect(logged).toMatchObject({ orgId: f.orgId, storeId: f.storeId, what: 'reconcile' });
    expect(String(logged!.err)).toContain('boom2');
    expect(await marks(f)).toHaveLength(0);
  });
});

describe("T-673 S2 fix - staff 'Sold out' over the system's own mark (BOSS ruling)", () => {
  it('the person takes it over: the auto row is cleared AS that person and a MANUAL row is written, so the next stock-in never un-sells it [kills: "already out" short-circuit over an auto row]', async () => {
    const { f, roomId } = await stocked({ kg: '0.2' });
    await porkSale(f, 1); // zero: pork and cola get auto rows
    const r = await asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId }, RATES));
    expect(r.wrote).toBe(true);
    const all = await marks(f);
    const pork = all.filter((m) => m.variant_id === f.menu.pork.variantId);
    expect(pork).toHaveLength(2);
    const auto = pork.find((m) => m.reason === 'auto_stock')!;
    expect(auto.cleared_by_person_id).toBe(f.counterId);
    expect(auto.cleared_at).not.toBeNull();
    const manual = pork.find((m) => m.reason === 'manual')!;
    expect(manual.cleared_at).toBeNull();
    expect(manual.set_by_person_id).toBe(f.counterId);
    await stockIn(f, roomId, f.stockItemId, '5');
    const after = await active(f);
    expect(after.map((m) => `${m.variant_id}:${m.reason}`)).toEqual([`${f.menu.pork.variantId}:manual`]); // cola's auto row went; staff's pork mark stands
  });

  it('pressing it over a MANUAL row is still a plain "already marked" [kills: re-marking manual rows]', async () => {
    const { f } = await stocked({ kg: '5' });
    const press = () => asOrg(f.orgId, (tx) => markSoldOut(tx, f.counter, { storeId: f.storeId, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId }, RATES));
    expect((await press()).wrote).toBe(true);
    expect((await press()).wrote).toBe(false);
    expect(await marks(f)).toHaveLength(1);
  });
});

describe("T-673 S2 fix - the day-start sweep is hourly, once per store per business date, after the store's own hour", () => {
  const sweep = (f: World, now: Date) => soldOutDayStartSweep({ orgId: f.orgId, now, trigger: 'manual' });
  it('a second run for the same business date skips the store and writes nothing; 02:10 before the hour is still the swept date; 04:05 is a new date [kills: no swept record; a hard-coded daily time]', async () => {
    const { f, roomId } = await stocked({ kg: '1' });
    await movement(f, roomId, f.stockItemId, '-1', 'usage');
    const first = await sweep(f, new Date(`${TODAY}T10:00:00Z`)); // 18:00 Manila on TODAY
    expect(first.outcomes[0]).toMatchObject({ marked: 2, skipped: 0 });
    const second = await sweep(f, new Date(`${TODAY}T11:00:00Z`));
    expect(second.outcomes[0]).toMatchObject({ marked: 0, skipped: 1 });
    const early = await sweep(f, new Date(`${TODAY}T18:10:00Z`)); // 02:10 Manila on NEXT_DAY: the business date is still TODAY
    expect(early.outcomes[0]).toMatchObject({ marked: 0, skipped: 1 });
    expect(await auditOf(f, 'menu.sold_out_auto_set')).toHaveLength(2);
    const next = await sweep(f, new Date(`${TODAY}T20:05:00Z`)); // 04:05 Manila on NEXT_DAY: a new business date
    expect(next.outcomes[0]).toMatchObject({ marked: 2, skipped: 0 });
    const runs = await sql<{ n: number }[]>`select count(*)::int n from scheduler_runs where org_id = ${f.orgId} and job = 'sold_out_day_start' and outcome = 'ok'`;
    expect(runs[0]!.n).toBe(4);
  });

  it('a store whose per-sale flag is Off is not recorded as swept: turning it on later the same day still sweeps it [kills: recording a store the gate refused]', async () => {
    const { f, roomId } = await stocked({ kg: '1', flag: false });
    await movement(f, roomId, f.stockItemId, '-1', 'usage');
    expect((await sweep(f, new Date(`${TODAY}T10:00:00Z`))).outcomes[0]).toMatchObject({ marked: 0, skipped: 0 });
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
    expect((await sweep(f, new Date(`${TODAY}T11:00:00Z`))).outcomes[0]).toMatchObject({ marked: 2, skipped: 0 });
  });
});
