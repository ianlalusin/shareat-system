import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-673 S1 (Ian, 3 Dec 2026, "Count each sale live") - a paid sale lowers stock at once. docs/tasks (spec: 673-spec.md, "BOSS rulings, 3 Dec").
 * Real Postgres. A sale goes through the REAL `completeSale` (t531 `sell`); raw SQL is the oracle for what was written.
 * Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { findingsRepo } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { autoPostDueUsageDrafts, buildPlan, storeLowersStockToday } from '@shareat/domain';
import { lowerStockForSale, stockLoweredAtSaleOnDay } from '../../src/pos/sale-usage';
import { applyPosEvents } from '../../src/pos/inbox';
import { plainDay } from './_fixtures/t525-pos';
import { asOrg, closeAll, sell, sql, world, type World } from './_fixtures/t531-day-close';

afterAll(async () => {
  await closeAll();
});

// The BUSINESS date of now, not the calendar date: the business day starts at 04:00 (pos.business_day_start_hour), so between midnight and 04:00 it is yesterday (CI ran 02:05 Manila).
const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
// Offers and rules cannot be back-dated, so a sale's device time is ~now (like every POS test).
const AT = () => new Date();

/** A world live from today, a default operating room, and `kg` of the stock item on hand (one layer at `cost` per kg). */
/** A sales day for a store that was on the v1 feed: made while the store is not live yet, then the store goes live from the past. `dayFor` is its business date. */
async function oldFeedDay(f: World): Promise<string> {
  // A typed day with the figure-lock trigger off for the one insert (the lock refuses a day any other way for a linked store).
  await sql`alter table sales_days disable trigger sales_days_figure_lock`;
  try {
    await sql`insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, created_by) values (${f.orgId}, ${f.storeId}, ${TODAY}, 0, 0, 0, ${f.personId})`;
  } finally {
    await sql`alter table sales_days enable trigger sales_days_figure_lock`;
  }
  await sql`update pos_stores set mode = 'live', live_from = '2026-01-01' where store_id = ${f.storeId}`;
  return (await sql<{ id: string }[]>`select id from sales_days where store_id = ${f.storeId} and business_date = ${TODAY}`)[0]!.id;
}

async function stocked(o: { kg?: string; cost?: string; flag?: boolean; source?: 'menu_rules' | 'v1_pos_map'; mode?: 'test' | 'live'; room?: boolean } = {}) {
  const f = await world(o.mode ?? 'live', TODAY);
  let roomId: string | null = null;
  if (o.room !== false) {
    const [t] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
    const [r] = await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
      values (${f.orgId}, ${f.storeId}, 'MAIN', 'Main room', ${t!.id}, 'operating', true, ${f.personId}) returning id`;
    roomId = r!.id;
    const kg = o.kg ?? '10';
    const [m] = await sql<{ id: string }[]>`
      insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
      values (${f.orgId}, ${f.storeId}, ${roomId}, ${f.stockItemId}, now() - interval '3 days', ${kg}, 'receipt', 'test', ${globalThis.crypto.randomUUID()}, ${f.personId}) returning id`;
    await sql`
      insert into stock_layers (org_id, store_id, item_id, received_at, quantity, unit_cost, remaining_quantity, source, source_id, movement_id)
      values (${f.orgId}, ${f.storeId}, ${f.stockItemId}, now() - interval '3 days', ${kg}, ${o.cost ?? '100'}, ${kg}, 'delivery', ${globalThis.crypto.randomUUID()}, ${m!.id})`;
  }
  if (o.flag !== false) {
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
  }
  if ((o.source ?? 'menu_rules') === 'menu_rules') {
    await sql`insert into menu_usage_source_switches (org_id, store_id, source, reason, created_by) values (${f.orgId}, ${f.storeId}, 'menu_rules', 'test', ${f.adminId})`;
  }
  return { f, roomId };
}

/** T-673 S2: an item that runs out is sold out by itself, and the till refuses it; staff press "Available again" (a person's clear) before the next sale of what S1 is measuring. */
const availableAgain = (f: World) =>
  sql`update menu_sold_out set cleared_at = now(), cleared_by_person_id = ${f.counterId} where org_id = ${f.orgId} and cleared_at is null`;

const porkSale = (f: World, qty = 1, at: Date = AT()) =>
  sell(f, { at, items: [{ item: f.menu.pork, qty }], pay: [{ tenderId: f.cash, amount: String(qty * 250 + 1000) + '.00' }] });

const onHand = async (f: World): Promise<string> =>
  (await sql<{ q: string }[]>`select coalesce(sum(quantity), 0)::text q from stock_movements where org_id = ${f.orgId} and item_id = ${f.stockItemId}`)[0]!.q;
const saleMovements = (f: World) =>
  sql<{ id: string; quantity: string; kind: string; source_id: string; location_id: string }[]>`
    select id, quantity::text, kind, source_id, location_id from stock_movements where org_id = ${f.orgId} and source_type = 'pos_sale_line' order by moved_at, id`;
const auditOf = (f: World, action: string) =>
  sql<{ entity_id: string; after: Record<string, string> }[]>`select entity_id, after from audit_log where org_id = ${f.orgId} and action = ${action} order by recorded_at, id`;
const receiptCount = async (f: World) => Number((await sql<{ n: number }[]>`select count(*)::int n from pos_sales_receipts where org_id = ${f.orgId}`)[0]!.n);
const stockName = async (f: World) => (await sql<{ name: string }[]>`select name from items where id = ${f.stockItemId}`)[0]!.name;

describe('T-673 S1 - each sale lowers stock', () => {
  it('the setting is OFF by default: with no flag row a paid sale moves no stock [kills: a default of On]', async () => {
    const { f } = await stocked({ flag: false });
    await porkSale(f);
    expect(await saleMovements(f)).toHaveLength(0);
    expect(await onHand(f)).toBe('10.000');
  });

  it('flag On + menu rules + new POS live: a sale of 2 pork takes 0.4 off at the default room, relieves the FIFO layer, and posts the consumption entry; the receipt stands [kills: skipping the writer; skipping the books]', async () => {
    const { f, roomId } = await stocked({ cost: '100' });
    const sale = await porkSale(f, 2);
    const moves = await saleMovements(f);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ quantity: '-0.400', kind: 'usage', location_id: roomId });
    const [line] = await sql<{ id: string }[]>`select id from pos_sales_receipt_lines where receipt_id = ${sale.receiptId}`;
    expect(moves[0]!.source_id).toBe(line!.id); // idempotency key = the receipt line
    expect(await onHand(f)).toBe('9.600');
    const [layer] = await sql<{ remaining_quantity: string }[]>`select remaining_quantity::text from stock_layers where org_id = ${f.orgId} and item_id = ${f.stockItemId}`;
    expect(layer!.remaining_quantity).toBe('9.600');
    const entries = await sql<{ debit: string; code: string }[]>`
      select jl.debit::text, a.code from journal_entries je join journal_lines jl on jl.entry_id = je.id join accounts a on a.id = jl.account_id
       where je.org_id = ${f.orgId} and je.source_type = 'pos_sale_usage' and jl.debit > 0`;
    expect(entries).toEqual([{ debit: '40.00', code: '5100' }]); // 0.4 kg x 100 = 40.00 to the raw-material (food) COGS account
    expect(await receiptCount(f)).toBe(1);
  });

  it('a store on the POS item maps, or whose new POS is not live, lowers nothing [kills: dropping the usage-source check; dropping the live check]', async () => {
    const a = await stocked({ source: 'v1_pos_map' });
    await porkSale(a.f);
    expect(await saleMovements(a.f)).toHaveLength(0);
    const b = await stocked({ mode: 'test' });
    await porkSale(b.f);
    expect(await saleMovements(b.f)).toHaveLength(0);
    expect(await receiptCount(a.f)).toBe(1);
  });

  it('only à la carte lines deplete: a package line (which also has a rule row) takes nothing [kills: dropping the line-kind check]', async () => {
    const { f } = await stocked();
    await sell(f, { at: AT(), items: [{ item: f.menu.unli, qty: 2 }, { item: f.menu.pork, qty: 1 }], heads: 2, pay: [{ tenderId: f.cash, amount: '2000.00' }] });
    const moves = await saleMovements(f);
    expect(moves).toHaveLength(1);
    expect(moves[0]!.quantity).toBe('-0.200');
  });

  it('CLAMP: selling more than is on hand takes what is there and stops at zero, never below; the sale stands and the shortfall is audited, sold vs taken [kills: removing the clamp]', async () => {
    const { f } = await stocked({ kg: '0.3' });
    await porkSale(f, 3); // wants 0.6
    const moves = await saleMovements(f);
    expect(moves).toHaveLength(1);
    expect(moves[0]!.quantity).toBe('-0.300');
    expect(await onHand(f)).toBe('0.000');
    expect(await receiptCount(f)).toBe(1);
    const [short] = await auditOf(f, 'pos.sale_stock_short');
    expect(short!.after).toMatchObject({ sold: '0.600', taken: '0.300', itemId: f.stockItemId });
    expect(await auditOf(f, 'pos.sale_stock_failed')).toHaveLength(0);
    // a second sale with nothing left: still goes through, takes nothing, no movement, a second audit row
    await availableAgain(f);
    await porkSale(f, 1);
    expect(await saleMovements(f)).toHaveLength(1);
    expect(await onHand(f)).toBe('0.000');
    expect(await auditOf(f, 'pos.sale_stock_short')).toHaveLength(2);
  });

  it('the derived finding names the item and the store, and there is ONE per item per day however many sales ran short [kills: no finding; one finding per sale]', async () => {
    const { f } = await stocked({ kg: '0.3' });
    await porkSale(f, 3);
    await availableAgain(f);
    await porkSale(f, 1);
    await availableAgain(f);
    await porkSale(f, 2);
    const name = await stockName(f);
    const found = await asOrg(f.orgId, (tx) => findingsRepo.saleStockShort(tx, f.orgId));
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toContain(`${name}: sold more than the stock at Lipa — receive the delivery or count it`);
    expect(found[0]!.storeId).toBe(f.storeId);
  });

  it('a sale is NEVER failed by stock: with no default room the sale commits, the stock work rolls back, and a finding says why [kills: letting a stock error out of completeSale]', async () => {
    const { f } = await stocked({ room: false });
    const sale = await porkSale(f, 1);
    expect(await receiptCount(f)).toBe(1);
    const [s] = await sql<{ status: string }[]>`select status from table_sessions where id = ${sale.sessionId}`;
    expect(s!.status).toBe('paid');
    expect(await saleMovements(f)).toHaveLength(0);
    const [failed] = await auditOf(f, 'pos.sale_stock_failed');
    expect(failed!.after.reason).toMatch(/no default stock room/);
    const found = await asOrg(f.orgId, (tx) => findingsRepo.saleStockFailed(tx, f.orgId));
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toMatch(/^Could not lower stock for Pork belly on receipt .+-01-\d{6}: the store has no default stock room/);
  });

  it('a savepoint, not the sale: a database refusal inside the stock work (a room under count) rolls back only the stock work [kills: no savepoint around the stock work]', async () => {
    const { f, roomId } = await stocked();
    const [cs] = await sql<{ id: string }[]>`
      insert into count_sessions (org_id, store_id, status, counted_on, opened_by) values (${f.orgId}, ${f.storeId}, 'open', ${TODAY}, ${f.personId}) returning id`;
    await sql`insert into count_session_locations (session_id, location_id) values (${cs!.id}, ${roomId})`;
    await porkSale(f, 1);
    expect(await receiptCount(f)).toBe(1);
    expect(await saleMovements(f)).toHaveLength(0);
    const [failed] = await auditOf(f, 'pos.sale_stock_failed');
    expect(failed!.after.reason).toMatch(/frozen|count/i);
  });

  it('IDEMPOTENT: the writer run again for the same receipt writes nothing and raises no failure [kills: removing the already-written check]', async () => {
    const { f } = await stocked();
    const sale = await porkSale(f, 2);
    const lines = await sql<{ id: string; session_line_id: string; qty: number }[]>`select id, session_line_id, qty from pos_sales_receipt_lines where receipt_id = ${sale.receiptId}`;
    for (let i = 0; i < 2; i++) {
      await asOrg(f.orgId, (tx) =>
        lowerStockForSale(tx, f.counter, {
          storeId: f.storeId, pairingId: f.pairingId, sessionId: sale.sessionId, receiptId: sale.receiptId, receiptNo: 'X-01-000001', businessDate: TODAY, at: AT(),
          lines: lines.map((l) => ({ receiptLineId: l.id, sessionLineId: l.session_line_id, qty: l.qty })),
        }));
    }
    expect(await saleMovements(f)).toHaveLength(1);
    expect(await onHand(f)).toBe('9.600');
    expect(await auditOf(f, 'pos.sale_stock_failed')).toHaveLength(0);
  });

  it('an unconvertible recipe unit takes nothing for that ingredient and raises ONE needs-setup finding however many sales [kills: dropping the needs-setup audit]', async () => {
    const { f } = await stocked();
    // Pork's rule becomes a recipe: 1 pork per portion in a unit the system cannot turn into kg ('pcs'), plus 100 g that it can.
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${f.recipeId}, ${f.stockItemId}, 1, 'pcs')`;
    await sql`insert into production_recipe_lines (recipe_id, item_id, quantity, unit) values (${f.recipeId}, ${f.stockItemId}, 100, 'g')`;
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, recipe_id, created_by) values (${f.orgId}, ${f.menu.pork.variantId}, 'recipe', ${f.recipeId}, ${f.personId})`;
    await new Promise((r) => setTimeout(r, 1500)); // the new rule is in force from the database's now(); the sale's device time must be after it
    await porkSale(f, 1);
    await porkSale(f, 1);
    const moves = await saleMovements(f);
    expect(moves.map((m) => m.quantity)).toEqual(['-0.100', '-0.100']); // the g line only
    expect(await auditOf(f, 'pos.sale_stock_needs_setup')).toHaveLength(2);
    const found = await asOrg(f.orgId, (tx) => findingsRepo.saleStockNeedsSetup(tx, f.orgId));
    expect(found).toHaveLength(1);
    expect(found[0]!.detail).toMatch(/Pork belly sells at Lipa but its recipe cannot take stock off automatically/);
  });
});

describe('T-673 S1 - the tablet inbox', () => {
  it('a sale arriving through the inbox lowers stock once; the batch resent writes nothing more [kills: the inbox path skipping the writer; a replay writing twice]', async () => {
    const { f } = await stocked();
    const d = plainDay(f); // open a stand, 2 pork, pay 500.00
    const now = new Date();
    const send = () => applyPosEvents({ pairing: { pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId }, events: d.events }, { readRules: async () => ({ vatPercentBasisPoints: 1200n, scPwdPercentBasisPoints: 2000n, businessDayStartHour: 4, tableWarnMinutes: 90, saleVarianceToleranceCentavos: 1n, requirePinLineActions: false }), now: () => now });
    const first = await send();
    expect(first.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await saleMovements(f)).map((m) => m.quantity)).toEqual(['-0.400']);
    const again = await send();
    expect(again.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    expect(await saleMovements(f)).toHaveLength(1);
    expect(await onHand(f)).toBe('9.600');
  });
});

/** A per-sale stock movement on a business day, as a real sale would leave one (the FACT the pull and the auto-post go by). */
async function fakeSaleMovement(f: World, roomId: string | null, at: Date) {
  await sql`
    insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
    values (${f.orgId}, ${f.storeId}, ${roomId}, ${f.stockItemId}, ${at}, -0.1, 'usage', 'pos_sale_line', ${globalThis.crypto.randomUUID()}, ${f.personId})`;
}
const pullFor = (f: World, dayId: string, roomId: string | null) =>
  asOrg(f.orgId, (tx) => buildPlan(tx, f.manager, { orgId: f.orgId, storeId: f.storeId, salesDayId: dayId, locationId: roomId! }));
const reasonOf = (o: unknown): string => (o as { reason?: string }).reason ?? '';
const NOTICE = /Stock was lowered at each sale on this day; count to correct any gap/;

async function pullDraft(f: World, roomId: string | null, dayId: string) {
  const [rec] = await sql<{ id: string }[]>`
    insert into stock_usage_records (org_id, store_id, location_id, kind, status, used_on, created_by) values (${f.orgId}, ${f.storeId}, ${roomId}, 'usage', 'draft', ${TODAY}, ${f.personId}) returning id`;
  await sql`insert into stock_usage_lines (record_id, line_no, item_id, quantity) values (${rec!.id}, 1, ${f.stockItemId}, 1)`;
  const [pull] = await sql<{ id: string }[]>`
    insert into pos_usage_pulls (org_id, store_id, sales_day_id, location_id, snapshot_taken_at) values (${f.orgId}, ${f.storeId}, ${dayId}, ${roomId}, now()) returning id`;
  await sql`insert into pos_usage_pull_lines (pull_id, section, line_key, pos_item_key, pos_item_name, item_id, location_id, quantity, usage_record_id)
            values (${pull!.id}, 'direct', 'direct:x', 'x', 'X', ${f.stockItemId}, ${roomId}, 1, ${rec!.id})`;
  return rec!.id;
}

describe('T-673 S1 - no double counting, decided by the FACT of the day', () => {
  it('a store-day with a per-sale movement is refused by the pull, in words [kills: dropping the check in buildPlan]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const dayId = await oldFeedDay(f);
    await fakeSaleMovement(f, roomId, new Date());
    const out = await pullFor(f, dayId, roomId);
    expect(out.ok).toBe(false);
    expect(reasonOf(out)).toMatch(NOTICE);
  });

  it('(a) the flag switched OFF today after sales already came off per sale: the pull STILL refuses that day, no double relief [kills: reading the flag now instead of the movements]', async () => {
    const { f, roomId } = await stocked({ flag: false, mode: 'test' });
    const dayId = await oldFeedDay(f);
    await fakeSaleMovement(f, roomId, new Date());
    expect(reasonOf(await pullFor(f, dayId, roomId))).toMatch(NOTICE);
  });

  it('(a2) the usage source set back to the POS maps after per-sale ran: the day is still refused [kills: reading the usage source now]', async () => {
    const { f, roomId } = await stocked({ source: 'v1_pos_map', mode: 'test' });
    const dayId = await oldFeedDay(f);
    await fakeSaleMovement(f, roomId, new Date());
    expect(reasonOf(await pullFor(f, dayId, roomId))).toMatch(NOTICE);
  });

  it('(b) a store switched on today with the flag On, whose day had NO per-sale movement: the pull is NOT refused for per-sale, so the usage is not lost [kills: refusing on the flag alone]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const dayId = await oldFeedDay(f);
    expect(reasonOf(await pullFor(f, dayId, roomId))).not.toMatch(/lowered at each sale/);
  });

  it('(b2) a movement on ANOTHER day does not refuse this day; one on this day (a mid-day switch) refuses the whole day [kills: a range too wide; a range too narrow]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const dayId = await oldFeedDay(f);
    await fakeSaleMovement(f, roomId, new Date(Date.now() - 2 * 86400e3));
    expect(reasonOf(await pullFor(f, dayId, roomId))).not.toMatch(/lowered at each sale/);
    await fakeSaleMovement(f, roomId, new Date());
    expect(reasonOf(await pullFor(f, dayId, roomId))).toMatch(NOTICE);
  });

  it('the auto-post leaves a pull draft of such a store-day alone and says why; the draft stays a draft [kills: dropping the check in the auto-post]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const dayId = await oldFeedDay(f);
    await fakeSaleMovement(f, roomId, new Date());
    const recId = await pullDraft(f, roomId, dayId);
    const later = new Date(Date.now() + 5 * 86400e3);
    const result = await asOrg(f.orgId, (tx) => autoPostDueUsageDrafts(tx, later));
    expect(result.posted).toHaveLength(0);
    expect(result.skipped.map((x) => x.reason).join(' ')).toMatch(/lowered at each sale/);
    const [after] = await sql<{ status: string }[]>`select status from stock_usage_records where id = ${recId}`;
    expect(after!.status).toBe('draft');
  });

  it('the auto-post does NOT refuse for per-sale when the day has no per-sale movement, even with the flag On [kills: the auto-post reading the flag now]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const dayId = await oldFeedDay(f);
    await pullDraft(f, roomId, dayId);
    const later = new Date(Date.now() + 5 * 86400e3);
    const result = await asOrg(f.orgId, (tx) => autoPostDueUsageDrafts(tx, later));
    expect(result.skipped.map((x) => x.reason).join(' ')).not.toMatch(/lowered at each sale/);
  });

  it('the usage screen says so: storeLowersStockToday is true for such a store and false when the flag is off or the source is the POS maps [kills: a notice that always says no]', async () => {
    const on = await stocked();
    expect(await asOrg(on.f.orgId, (tx) => storeLowersStockToday(tx, on.f.manager, on.f.storeId))).toBe(true);
    const off = await stocked({ flag: false });
    expect(await asOrg(off.f.orgId, (tx) => storeLowersStockToday(tx, off.f.manager, off.f.storeId))).toBe(false);
    const maps = await stocked({ source: 'v1_pos_map' });
    expect(await asOrg(maps.f.orgId, (tx) => storeLowersStockToday(tx, maps.f.manager, maps.f.storeId))).toBe(false);
  });
});

describe('T-673 S1 - late replay into a closed stock month', () => {
  it('a sale of a closed month posts today and an audit note says "Posted today: <date> stock month is closed"; an open-month sale writes no note [kills: dropping the note; noting every sale]', async () => {
    const { f } = await stocked({ flag: false });
    const sale = await porkSale(f, 2);
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
    await sql`update pos_stores set mode = 'live', live_from = '2026-01-01' where store_id = ${f.storeId}`;
    await sql`update fiscal_periods set status = 'closed' where org_id = ${f.orgId} and starts_on <= '2026-11-01'`;
    const lines = await sql<{ id: string; session_line_id: string; qty: number }[]>`select id, session_line_id, qty from pos_sales_receipt_lines where receipt_id = ${sale.receiptId}`;
    const run = (businessDate: string) =>
      asOrg(f.orgId, (tx) =>
        lowerStockForSale(tx, f.counter, {
          storeId: f.storeId, pairingId: f.pairingId, sessionId: sale.sessionId, receiptId: sale.receiptId, receiptNo: 'X-01-000002', businessDate, at: AT(),
          lines: lines.map((l) => ({ receiptLineId: l.id, sessionLineId: l.session_line_id, qty: l.qty })),
        }));
    await run('2026-11-15');
    const notes = await auditOf(f, 'pos.sale_stock_late_replay');
    expect(notes).toHaveLength(1);
    expect(notes[0]!.after.note).toBe('Posted today: 2026-11-15 stock month is closed');
    expect(await saleMovements(f)).toHaveLength(1); // it was posted, today
    await run(TODAY);
    expect(await auditOf(f, 'pos.sale_stock_late_replay')).toHaveLength(1); // today's month is open: nothing more to say
  });
});

describe('T-673 S1 - after midnight, before the business day starts (CI failure 4 Dec 02:05 Manila)', () => {
  const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);

  it('a sale at 02:10 the morning after still lowers stock, and its OWN day (not the next) is the one the pull leaves alone [kills: windowing the day at midnight instead of at the start hour]', async () => {
    const { f } = await stocked({ cost: '100' });
    // 02:10 Manila the day after TODAY is business day TODAY (04:00 start). Offers cannot be back-dated, so never earlier than now.
    const at = new Date(Math.max(Date.now(), Date.parse(`${nextDay(TODAY)}T02:10:00+08:00`)));
    await porkSale(f, 2, at);
    const moves = await saleMovements(f);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ quantity: '-0.400', kind: 'usage' });
    const [m] = await sql<{ moved_at: Date }[]>`select moved_at from stock_movements where id = ${moves[0]!.id}`;
    expect(m!.moved_at.getTime()).toBe(at.getTime());
    expect(await asOrg(f.orgId, (tx) => stockLoweredAtSaleOnDay(tx, f.orgId, f.storeId, TODAY))).toBe(true);
    expect(await asOrg(f.orgId, (tx) => stockLoweredAtSaleOnDay(tx, f.orgId, f.storeId, nextDay(TODAY)))).toBe(false);
  });

  it('the business-day window: 02:10 belongs to the day before, 04:00 starts the next [kills: no start-hour shift, either direction]', async () => {
    const { f, roomId } = await stocked({ mode: 'test' });
    const D = nextDay(TODAY);
    const lowered = (day: string) => asOrg(f.orgId, (tx) => stockLoweredAtSaleOnDay(tx, f.orgId, f.storeId, day));
    await fakeSaleMovement(f, roomId, new Date(`${nextDay(D)}T02:10:00+08:00`)); // business day D
    expect(await lowered(D)).toBe(true);
    expect(await lowered(nextDay(D))).toBe(false);
    const { f: g, roomId: gRoom } = await stocked({ mode: 'test' }); // a second store: the ledger is append-only
    const loweredG = (day: string) => asOrg(g.orgId, (tx) => stockLoweredAtSaleOnDay(tx, g.orgId, g.storeId, day));
    await fakeSaleMovement(g, gRoom, new Date(`${nextDay(D)}T04:00:00+08:00`)); // exactly the start of business day D+1
    expect(await loweredG(D)).toBe(false);
    expect(await loweredG(nextDay(D))).toBe(true);
  });
});
