import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-795 - `docs/tasks/795-item-pack.md`. One item sold by the piece and by the pack: the pack on the item, both prices,
 * the order line, returns. Real Postgres, real `authorize()`, APP_ROLE under an org principal.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import {
  changeItemBaseUnit,
  confirmTradeOrder,
  createCustomer,
  createItem,
  createPriceList,
  createTradeOrder,
  dispatchTradeOrder,
  fieldOfRefusal,
  noQuoteSentence,
  quoteWithReason,
  recordCustomerReturn,
  saveItem,
  setDefaultPriceList,
  setItemPurchaseUnit,
  setPrice,
  updateBranchOrderLine,
  voidCustomerReturn,
} from '@shareat/domain';
import { receiveDelivery } from '../../src/deliveries/receive';
import { quantity } from '../../src/stock/quantity';
import { testItemCode } from './_fixtures/item-code';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

async function fixture(hint: string) {
  const code = uid(`t795-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  const mkStore = async (label: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(label)}, ${`Store ${label}`}) returning id`;
    return s!.id;
  };
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const storeId = await mkStore('a');
  const otherStoreId = await mkStore('b');
  const mkPerson = async (role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${role}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${otherStoreId})`;
    return p!.id;
  };
  const superId = await mkPerson('super_admin');
  const adminId = await mkPerson('admin');
  const [locType] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${orgId}, 'STK', 'Stockroom') returning id`;
  const [loc] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${orgId}, ${storeId}, 'A', 'Stockroom A', ${locType!.id}, 'operating', true, ${superId}) returning id`;
  const [file] = await sql<{ id: string }[]>`
    insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
    values (${orgId}, ${storeId}, 'receipt_photo', ${`orgs/${orgId}/receipt_photo/${uid('f')}.jpg`}, 'image/jpeg', 1024, ${uid('sum')}, ${superId})
    returning id`;
  return {
    orgId, storeId, otherStoreId, locationId: loc!.id, fileId: file!.id,
    boss: actor(orgId, superId), admin: actor(orgId, adminId),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function newItem(f: Fixture, baseUnit: 'pcs' | 'kg' = 'pcs'): Promise<string> {
  const { id } = await asOrg(f.orgId, (tx) =>
    createItem(tx, f.boss, { code: testItemCode(), name: `Drink ${uid('n')}`, kind: 'raw_material', baseUnit, sellableWholesale: true }),
  );
  return id;
}
const setPack = (f: Fixture, itemId: string, unit: 'box' | 'pack' | null, size: string | null) =>
  asOrg(f.orgId, (tx) => setItemPurchaseUnit(tx, f.boss, { itemId, purchaseUnit: unit, purchaseFactor: size }));

async function stock(f: Fixture, itemId: string, qty: string): Promise<void> {
  const [d] = await sql<{ id: string }[]>`
    insert into deliveries (org_id, store_id, kind, delivered_on, proof_file_id, created_by)
    values (${f.orgId}, ${f.storeId}, 'purchase', '2026-01-01', ${f.fileId}, ${f.boss.personId}) returning id`;
  await asOrg(f.orgId, (tx) =>
    receiveDelivery(tx, {
      orgId: f.orgId, storeId: f.storeId, deliveryId: d!.id, deliveredOn: '2026-01-01',
      locations: [{ id: f.locationId, role: 'operating', purpose: 'normal', isDefault: true, status: 'active' }],
      receivedBy: f.boss.personId,
      lines: [{ lineId: '1', itemId, itemKind: 'raw_material', receivedQuantity: quantity(qty), conversionFactor: '1', unitCost: '10.0000', locationId: f.locationId }],
    }),
  );
}
const onHand = async (f: Fixture, itemId: string) =>
  Number((await sql<{ q: string }[]>`select coalesce(sum(quantity), 0)::text as q from stock_movements where item_id = ${itemId} and store_id = ${f.storeId}`)[0]!.q);

/** A default price setup and an outside buyer priced from it. */
async function buyer(f: Fixture): Promise<{ listId: string; customerId: string }> {
  const list = await asOrg(f.orgId, (tx) => createPriceList(tx, f.boss, { name: uid('Wholesale') }));
  await asOrg(f.orgId, (tx) => setDefaultPriceList(tx, f.boss, { priceListId: list.id }));
  const c = await asOrg(f.orgId, (tx) => createCustomer(tx, f.boss, { name: uid('Buyer'), customerGroup: 'wholesale' }));
  return { listId: list.id, customerId: c.id };
}
const price = (f: Fixture, listId: string, itemId: string, rate: string, unit: string) =>
  asOrg(f.orgId, (tx) => setPrice(tx, f.boss, { priceListId: listId, itemId, rate, unit }));

type Draft = Parameters<typeof createTradeOrder>[2]['lines'][number];
const order = (f: Fixture, customerId: string, lines: Draft[]) =>
  asOrg(f.orgId, (tx) => createTradeOrder(tx, f.boss, { storeId: f.storeId, customerId, orderDate: '2026-01-15', lines }));
const dispatch = (f: Fixture, orderId: string) => asOrg(f.orgId, (tx) => dispatchTradeOrder(tx, f.boss, { orderId }));

const lineRows = (orderId: string) =>
  sql<{ id: string; quantity: string; unit: string; rate: string; line_total: string; pack_unit: string | null; pack_size: string | null; pack_rate: string | null }[]>`
    select id, quantity, unit, rate, line_total, pack_unit, pack_size, pack_rate from trade_order_lines where order_id = ${orderId} order by (pack_unit is null), created_at, id`;
const orderCount = async (f: Fixture) => Number((await sql<{ n: string }[]>`select count(*) as n from trade_orders where org_id = ${f.orgId}`)[0]!.n);
const itemRow = async (id: string) =>
  (await sql<{ purchase_unit: string | null; purchase_factor: string | null; base_unit: string; sellable_retail: boolean }[]>`
    select purchase_unit, purchase_factor, base_unit, sellable_retail from items where id = ${id}`)[0]!;

async function failure(p: PromiseLike<unknown>): Promise<{ userMessage?: string; message: string; field?: string }> {
  try {
    await p;
  } catch (err) {
    return err as { userMessage?: string; message: string };
  }
  throw new Error('expected the call to be refused');
}
/** One Save; a refusal comes back as the rule owner's own error, not the field wrapper. */
const save = (f: Fixture, who: Actor, input: Parameters<typeof saveItem>[2]) =>
  asOrg(f.orgId, (tx) => saveItem(tx, who, input)).catch((err) => {
    throw fieldOfRefusal(err).error;
  });

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('T-795 the pack on the item', () => {
  it('saveItem sets, changes and clears it, only when changed', async () => {
    const f = await fixture('save');
    const id = await newItem(f);
    const none = { unit: null, size: null };
    expect((await save(f, f.boss, { itemId: id, pack: { unit: 'pack', size: '6' }, opened: { pack: none } })).changed).toEqual(['Pack']);
    expect(await itemRow(id)).toMatchObject({ purchase_unit: 'pack', purchase_factor: '6.000000' });
    expect((await save(f, f.boss, { itemId: id, pack: { unit: 'pack', size: '6' }, opened: { pack: { unit: 'pack', size: '6.000000' } } })).changed).toEqual([]);
    expect((await save(f, f.boss, { itemId: id, pack: { unit: 'box', size: '24' }, opened: { pack: { unit: 'pack', size: '6' } } })).changed).toEqual(['Pack']);
    // "No pack" still posts the old size in its box.
    expect((await save(f, f.boss, { itemId: id, pack: { unit: null, size: '24' }, opened: { pack: { unit: 'box', size: '24' } } })).changed).toEqual(['Pack']);
    expect(await itemRow(id)).toMatchObject({ purchase_unit: null, purchase_factor: null });
  }, 60_000);

  it('a person without the right is refused and nothing is saved', async () => {
    const f = await fixture('right');
    const id = await newItem(f);
    const err = await failure(save(f, f.admin, { itemId: id, pack: { unit: 'pack', size: '6' } }));
    expect(err).toBeInstanceOf(AuthorizationError);
    expect((await itemRow(id)).purchase_unit).toBeNull();
  }, 60_000);

  it.each([
    ['pcs', '1'], ['pcs', '2.5'], ['pcs', ''], ['kg', '1.2345'],
  ] as const)('%s pack of "%s" is refused in words, and the tick saved with it is not', async (base, size) => {
    const f = await fixture('size');
    const id = await newItem(f, base);
    const err = await failure(save(f, f.boss, { itemId: id, flags: { isPurchasable: true, sellableRetail: true, sellableWholesale: true }, pack: { unit: 'pack', size } }));
    expect(err.userMessage).toMatch(/pack/i);
    expect(await itemRow(id)).toMatchObject({ purchase_unit: null, sellable_retail: false });
  }, 60_000);

  it('a measured item takes a fraction; a size with no kind of pack is refused', async () => {
    const f = await fixture('frac');
    const id = await newItem(f, 'kg');
    await save(f, f.boss, { itemId: id, pack: { unit: 'sack', size: '0.5' } });
    expect((await itemRow(id)).purchase_factor).toBe('0.500000');
    const other = await newItem(f);
    const err = await failure(save(f, f.boss, { itemId: other, pack: { unit: null, size: '6' }, opened: { pack: { unit: null, size: null } } }));
    expect(err.userMessage).toMatch(/pack/i);
  }, 60_000);

  it('the unit cannot change under a pack; clearing the pack in the same Save works', async () => {
    const f = await fixture('unit');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const err = await failure(asOrg(f.orgId, (tx) => changeItemBaseUnit(tx, f.boss, { itemId: id, baseUnit: 'kg' })));
    expect(err.userMessage).toBe('Clear the pack first, then change the unit.');
    await save(f, f.boss, { itemId: id, pack: { unit: null, size: null }, baseUnit: 'kg' });
    expect(await itemRow(id)).toMatchObject({ purchase_unit: null, base_unit: 'kg' });
  }, 60_000);

  it('a stale form is refused whole', async () => {
    const f = await fixture('stale');
    const id = await newItem(f);
    await setPack(f, id, 'box', '24');
    const err = await failure(save(f, f.boss, { itemId: id, pack: { unit: 'pack', size: '6' }, opened: { pack: { unit: null, size: null } } }));
    expect(err.userMessage).toMatch(/Someone else changed/);
    expect((await itemRow(id)).purchase_unit).toBe('box');
  }, 60_000);
});

describe('T-795 the quote', () => {
  it('per piece, per pack, a pack taken away, and "Per pcs" turning a per-pack row back', async () => {
    const f = await fixture('quote');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    const quote = () => asOrg(f.orgId, (tx) => quoteWithReason(tx, f.orgId, b.customerId, id));

    await price(f, b.listId, id, '54.17', 'pcs');
    expect((await quote()).quote).toMatchObject({ rate: '54.17', packRate: '325.02', perPack: false });

    await price(f, b.listId, id, '325.00', 'pack');
    expect((await quote()).quote).toMatchObject({ rate: '54.17', packRate: '325.00', perPack: true });

    await setPack(f, id, null, null);
    const gone = await quote();
    expect(gone).toMatchObject({ quote: null, reason: 'pack_missing' });
    expect(noQuoteSentence('pack_missing', 'Milk', 'X')).toBe('Milk is priced per pack but has no pack. Set the pack on the item, or change this price.');

    await price(f, b.listId, id, '54.17', 'pcs');
    expect((await quote()).quote).toMatchObject({ rate: '54.17', packRate: null, perPack: false });
  }, 60_000);
});

describe('T-795 the order line', () => {
  it('4 packs of 6 at 325.00: 24 pcs, exactly 1300.00, and the same item by the piece beside it', async () => {
    const f = await fixture('order');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    await price(f, b.listId, id, '325.00', 'pack');
    await stock(f, id, '100');

    const { orderId, totalAmount } = await order(f, b.customerId, [
      { itemId: id, quantity: '4', sellBy: 'pack', packSizeShown: '6' },
      { itemId: id, quantity: '2' },
    ]);
    expect(totalAmount).toBe('1408.34');
    const [packLine, pieceLine] = await lineRows(orderId);
    expect(packLine).toMatchObject({ quantity: '24.000', unit: 'pcs', rate: '54.17', line_total: '1300.00', pack_unit: 'pack', pack_size: '6.000', pack_rate: '325.00' });
    expect(pieceLine).toMatchObject({ quantity: '2.000', unit: 'pcs', rate: '54.17', line_total: '108.34', pack_unit: null, pack_size: null, pack_rate: null });

    // The item and the list change afterwards; the order does not.
    await setPack(f, id, 'box', '10');
    await price(f, b.listId, id, '999.00', 'pcs');
    expect((await lineRows(orderId))[0]).toMatchObject({ pack_unit: 'pack', pack_size: '6.000', pack_rate: '325.00', line_total: '1300.00' });

    await asOrg(f.orgId, (tx) => confirmTradeOrder(tx, f.boss, { orderId }));
    const done = await dispatch(f, orderId);
    expect(await onHand(f, id)).toBe(74);
    const [charge] = await sql<{ total_amount: string }[]>`select total_amount from ar_charges where id = ${done.chargeId}`;
    expect(charge!.total_amount).toBe('1408.34');
  }, 60_000);

  it('a typed price is the pack price', async () => {
    const f = await fixture('typed');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    const { orderId } = await order(f, b.customerId, [{ itemId: id, quantity: '3', sellBy: 'pack', packSizeShown: '6', rate: '100.00' }]);
    expect((await lineRows(orderId))[0]).toMatchObject({ quantity: '18.000', rate: '16.67', line_total: '300.00', pack_rate: '100.00' });
  }, 60_000);

  it('a stale size, half a pack, zero packs and an item with no pack are refused with nothing written', async () => {
    const f = await fixture('refuse');
    const id = await newItem(f);
    const plain = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    const line = (itemId: string, q: string, shown = '6') => order(f, b.customerId, [{ itemId, quantity: q, sellBy: 'pack', packSizeShown: shown, rate: '10' }]);
    expect((await failure(line(id, '4', '12'))).userMessage).toMatch(/^The pack of Drink .* changed\. Check the line and save again\.$/);
    expect((await failure(line(plain, '4'))).userMessage).toMatch(/changed\. Check the line and save again\./);
    expect((await failure(line(id, '1.5'))).userMessage).toMatch(/whole number of packs/);
    expect((await failure(line(id, '0'))).userMessage).toMatch(/quantity of 0/);
    expect(await orderCount(f)).toBe(0);
  }, 60_000);

  it('an own store and another company cannot be sold packs', async () => {
    const f = await fixture('who');
    const g = await fixture('other-co');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    await sql`insert into franchise_agreements (org_id, franchisor_org_id, franchisor_person_id, sales_visible_from) values (${g.orgId}, ${f.orgId}, ${g.boss.personId}, '2026-01-01')`;
    const own = await asOrg(f.orgId, (tx) => createCustomer(tx, f.boss, { name: uid('Own'), counterpartyStoreId: f.otherStoreId }));
    const company = await asOrg(f.orgId, (tx) => createCustomer(tx, f.boss, { name: uid('Co'), customerGroup: 'franchise', counterpartyOrgId: g.orgId }));
    for (const customerId of [own.id, company.id]) {
      const err = await failure(order(f, customerId, [{ itemId: id, quantity: '4', sellBy: 'pack', packSizeShown: '6', rate: '10' }]));
      expect(err.userMessage).toMatch(/Packs are only for sales to outside buyers/);
    }
    expect(await orderCount(f)).toBe(0);
  }, 60_000);

  it('the branch-order writers never reach a sale with packs', async () => {
    const f = await fixture('branch');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    const { orderId } = await order(f, b.customerId, [{ itemId: id, quantity: '1', sellBy: 'pack', packSizeShown: '6', rate: '10' }]);
    const [line] = await lineRows(orderId);
    const err = await failure(asOrg(f.orgId, (tx) => updateBranchOrderLine(tx, f.boss, { orderId, lineId: line!.id, quantity: '7' })));
    expect(err.userMessage).toMatch(/entered at the selling store/);
  }, 60_000);

  it('the database refuses a half-filled trio and a quantity that is not whole packs', async () => {
    const f = await fixture('check');
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    const { orderId } = await order(f, b.customerId, [{ itemId: id, quantity: '2', sellBy: 'pack', packSizeShown: '6', rate: '10' }]);
    await expect(sql`update trade_order_lines set pack_rate = null where order_id = ${orderId}`).rejects.toThrow(/trade_order_lines_pack_trio_check/);
    await expect(sql`update trade_order_lines set quantity = 13 where order_id = ${orderId}`).rejects.toThrow(/trade_order_lines_pack_multiple_check/);
    await expect(sql`update trade_order_lines set pack_unit = 'kg' where order_id = ${orderId}`).rejects.toThrow(/trade_order_lines_pack_unit_check/);
    await expect(sql`update trade_order_lines set pack_rate = -1 where order_id = ${orderId}`).rejects.toThrow(/trade_order_lines_pack_rate_check/);
  }, 60_000);
});

describe('T-795 returns of a pack line', () => {
  /** One pack at 325.00, plus `spare` pieces of the same item on a second line. */
  async function sold(hint: string, spare?: string) {
    const f = await fixture(hint);
    const id = await newItem(f);
    await setPack(f, id, 'pack', '6');
    const b = await buyer(f);
    await stock(f, id, '20');
    const { orderId } = await order(f, b.customerId, [
      { itemId: id, quantity: '1', sellBy: 'pack', packSizeShown: '6', rate: '325.00' },
      ...(spare ? [{ itemId: id, quantity: spare, rate: '1.00' }] : []),
    ]);
    await dispatch(f, orderId);
    const [line] = await lineRows(orderId);
    const give = async (...qty: string[]) => {
      const r = await asOrg(f.orgId, (tx) =>
        recordCustomerReturn(tx, { actor: f.boss, tradeOrderId: orderId, returnedOn: '2026-01-20', reason: 'unsold', lines: qty.map((q) => ({ tradeOrderLineId: line!.id, quantity: q })) }),
      );
      if (!r.ok) throw new Error(r.reason);
      return r.returnId;
    };
    const amounts = async () =>
      (await sql<{ amount: string }[]>`
        select rl.amount from customer_return_lines rl join customer_returns r on r.id = rl.return_id
        where rl.trade_order_line_id = ${line!.id} and r.status = 'posted' order by r.created_at, r.id, rl.line_no`).map((r) => r.amount);
    return { f, give, amounts };
  }
  const total = (a: string[]) => a.reduce((s, x) => s + Math.round(Number(x) * 100), 0);

  it('1 + 1 + 4 pieces refund exactly the billed 325.00', async () => {
    const s = await sold('ret-a');
    await s.give('1');
    await s.give('1');
    await s.give('4');
    expect(await s.amounts()).toEqual(['54.17', '54.17', '216.66']);
    expect(total(await s.amounts())).toBe(32_500);
  }, 60_000);

  it('5 voided and redone, then 1: the voided return does not count', async () => {
    // The spare pieces: a voided return does not give the dispatch's consumption back to be reversed again (existing behaviour).
    const s = await sold('ret-b', '5');
    const first = await s.give('5');
    const voided = await asOrg(s.f.orgId, (tx) => voidCustomerReturn(tx, s.f.boss, first, 'wrong count'));
    expect(voided.ok).toBe(true);
    await s.give('5');
    await s.give('1');
    expect(await s.amounts()).toEqual(['270.83', '54.17']);
  }, 60_000);
});
