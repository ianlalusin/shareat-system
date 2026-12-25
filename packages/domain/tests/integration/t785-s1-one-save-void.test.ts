import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { verifyInvoice, voidInvoice } from '../../src/ap';
import { addBillToDelivery, recordGoodsPurchase, type GoodsBillInput, type RecordGoodsPurchaseInput } from '../../src/deliveries/purchase';
import { voidDelivery } from '../../src/deliveries/void';
import { voidExpense } from '../../src/expenses/void';
import { recordReturn, voidReturn } from '../../src/stock/supplier-returns';
import { transferNow } from '../../src/stock/transfers';
import { moveNow } from '../../src/stock/transfer-mover';
import { quantity } from '../../src/stock/quantity';
import { asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S1: the one save (all or nothing, one request) and Void delivery. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ATTEST = { supplier: true, invoice: true, items: true, price: true };

const cashBill = (f: T785, amount: string, over: Partial<GoodsBillInput> = {}): GoodsBillInput => ({
  invoiceNo: uid('or'), invoiceDate: TODAY, payments: [{ method: 'cash', amount, moneyAccountId: f.cashId }], ...over,
});

const input = (f: T785, over: Partial<RecordGoodsPurchaseInput> = {}): RecordGoodsPurchaseInput => ({
  requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
  proofFileId: f.receiptId, bill: cashBill(f, '1000.00'),
  lines: [{ itemId: f.porkId, orderedQuantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
  ...over,
});

const save = (f: T785, i: RecordGoodsPurchaseInput) => asOrg(f.orgId, (tx) => recordGoodsPurchase(tx, f.admin, i));
const verify = (f: T785, invoiceId: string) => asOrg(f.orgId, (tx) => verifyInvoice(tx, f.verifier, invoiceId, ATTEST));
const voidIt = (f: T785, deliveryId: string) => asOrg(f.orgId, (tx) => voidDelivery(tx, f.manager, { deliveryId, reason: 'typed wrong' }));
const bal = async (f: T785, code: string) => Number((await f.balances())[code] ?? 0);
const onHand = async (f: T785) =>
  Number((await sql<{ t: string }[]>`select coalesce(sum(quantity), 0)::text as t from stock_movements where org_id = ${f.orgId}`)[0]!.t);
const written = async (f: T785) =>
  (await sql<{ n: string }[]>`
    select ((select count(*) from deliveries where org_id = ${f.orgId}) + (select count(*) from supplier_invoices where org_id = ${f.orgId})
      + (select count(*) from expenses where org_id = ${f.orgId}) + (select count(*) from stock_movements where org_id = ${f.orgId}))::text as n`)[0]!.n;
async function clean(f: T785) {
  const { book, layers } = await f.tieOut();
  expect(book).toBe(layers);
  expect(Number(await f.trialBalance())).toBe(0);
}

describe('one save', () => {
  it('writes the delivery into Receiving, the linked pending bill and a draft expense; verifying posts it', async () => {
    const f = await t785Fixture(sql, 'save');
    const res = await save(f, input(f));
    const [row] = await sql<{ status: string; location: string; bill: string; inv: string; exp: string }[]>`
      select d.status, (select location_id from stock_movements where source_id = d.id) as location, d.supplier_invoice_id as bill,
             i.status as inv, (select status from expenses where supplier_invoice_id = i.id) as exp
      from deliveries d join supplier_invoices i on i.id = d.supplier_invoice_id where d.id = ${res.deliveryId}`;
    expect(row).toEqual({ status: 'received', location: f.receivingId, bill: res.invoiceId, inv: 'pending', exp: 'draft' });
    await verify(f, res.invoiceId!);
    expect(await bal(f, '2120')).toBe(0);
    await f.use(f.porkId, '10');
    expect(Number(await f.costTotal())).toBe(1000);
    await clean(f);
  });

  it('pay later with fees and two categories', async () => {
    const f = await t785Fixture(sql, 'later');
    const fee = (await sql<{ id: string; account_code: string }[]>`
      select id, account_code from expense_categories where org_id = ${f.orgId} and "group" = 'OPEX' and account_code like '6%' order by category limit 1`)[0]!;
    const res = await save(
      f,
      input(f, {
        bill: { ...cashBill(f, '0'), payments: 'pay_later', deliveryFee: '150', feesCategoryId: fee.id },
        lines: [
          { itemId: f.porkId, orderedQuantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null },
          { itemId: f.sidesId, orderedQuantity: '5', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '40', locationId: null },
        ],
      }),
    );
    await verify(f, res.invoiceId!);
    expect(await bal(f, '2110')).toBe(-1350);
    expect(await bal(f, fee.account_code)).toBe(150);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('a double tap is one purchase; the same request with other figures is refused', async () => {
    const f = await t785Fixture(sql, 'tap');
    const i = input(f);
    const [a, b] = await Promise.all([save(f, i), save(f, i)]);
    expect(b.deliveryId).toBe(a.deliveryId);
    expect([a.replay, b.replay].sort()).toEqual([false, true]);
    expect(await onHand(f)).toBe(10);
    await expect(save(f, { ...i, lines: [{ ...i.lines[0]!, orderedQuantity: '11' }] })).rejects.toMatchObject({
      userMessage: expect.stringMatching(/different figures/),
    });
  });

  it.each([
    ['payments that do not add up', (f: T785) => ({ bill: cashBill(f, '999.00') })],
    ['no fees category', (f: T785) => ({ bill: cashBill(f, '1050.00', { deliveryFee: '50' }) })],
    ['more cash than the drawer holds', (f: T785) => ({ bill: cashBill(f, '1000.00', { payments: [{ method: 'cash', amount: '1000.00', moneyAccountId: crypto.randomUUID() }] }) })],
  ])('one failing part saves nothing: %s', async (_name, over) => {
    const f = await t785Fixture(sql, 'fail');
    await expect(save(f, input(f, over(f)))).rejects.toThrow();
    expect(await written(f)).toBe('0');
  });

  it('a thing that is not stocked, and a store with no Receiving room, are refused in words', async () => {
    const f = await t785Fixture(sql, 'words');
    const service = await f.item('Gas refill', null, 'service');
    await expect(save(f, input(f, { lines: [{ ...input(f).lines[0]!, itemId: service }] }))).rejects.toMatchObject({
      userMessage: expect.stringMatching(/not a stocked item.*Other expense/),
    });
    await sql`update stock_locations set status = 'inactive' where id = ${f.receivingId}`;
    await expect(save(f, input(f))).rejects.toMatchObject({ userMessage: expect.stringMatching(/no Receiving room/) });
    expect(await written(f)).toBe('0');
  });

  it('a person with no rights, or from another store or company, saves nothing', async () => {
    const f = await t785Fixture(sql, 'rights');
    await expect(asOrg(f.orgId, (tx) => recordGoodsPurchase(tx, f.otherStoreStaff, input(f)))).rejects.toThrow();
    await expect(asOrg(f.other.orgId, (tx) => recordGoodsPurchase(tx, { orgId: f.other.orgId, personId: f.adminId }, input(f)))).rejects.toThrow();
    expect(await written(f)).toBe('0');
  });

  it('no bill yet, then Add bill at another price', async () => {
    const f = await t785Fixture(sql, 'addbill');
    const { deliveryId, invoiceId } = await save(f, input(f, { bill: null }));
    expect(invoiceId).toBeNull();
    await f.use(f.porkId, '4');
    const added = await asOrg(f.orgId, (tx) =>
      addBillToDelivery(tx, f.admin, { deliveryId, prices: { [f.porkId]: '110' }, supplierId: null, bill: cashBill(f, '1100.00') }),
    );
    await verify(f, added.invoiceId);
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, '1310')).toBe(660);
    expect(await bal(f, '5450')).toBe(40);
    await clean(f);
  });
});

describe('Void delivery', () => {
  it('before any use it undoes the stock, the layers and the entry, and then the bill can be voided', async () => {
    const f = await t785Fixture(sql, 'void');
    const res = await save(f, input(f));
    await verify(f, res.invoiceId!);
    const voidBill = () => asOrg(f.orgId, (tx) => voidInvoice(tx, f.manager, { invoiceId: res.invoiceId!, reason: 'typed wrong' }));
    await expect(voidBill()).rejects.toMatchObject({ userMessage: expect.stringMatching(/Void the delivery first/) });
    await voidIt(f, res.deliveryId);
    expect(await onHand(f)).toBe(0);
    expect(await bal(f, '1310')).toBe(0);
    await clean(f);
    await voidBill();
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
    await expect(voidIt(f, res.deliveryId)).rejects.toMatchObject({ userMessage: expect.stringMatching(/already voided/) });
  });

  it('leaves a pending bill that can only be voided, never recorded as a cost', async () => {
    const f = await t785Fixture(sql, 'voidpending');
    const res = await save(f, input(f));
    await voidIt(f, res.deliveryId);
    await expect(verify(f, res.invoiceId!)).rejects.toMatchObject({ userMessage: expect.stringMatching(/delivery for this bill was voided/) });
    await asOrg(f.orgId, (tx) => voidInvoice(tx, f.manager, { invoiceId: res.invoiceId!, reason: 'typed wrong' }));
    expect(Number(await f.costTotal())).toBe(0);
    await clean(f);
  });

  it('is refused after some of it was used, and to someone below manager', async () => {
    const f = await t785Fixture(sql, 'voidused');
    const res = await save(f, input(f, { bill: null }));
    await expect(asOrg(f.orgId, (tx) => voidDelivery(tx, f.staff, { deliveryId: res.deliveryId, reason: 'x' }))).rejects.toThrow();
    await f.use(f.porkId, '1');
    await expect(voidIt(f, res.deliveryId)).rejects.toMatchObject({ userMessage: expect.stringMatching(/already used or sold/) });
    await clean(f);
  });

  it('is refused while the goods are in another room, and after a re-costing bill until its expense is voided', async () => {
    const f = await t785Fixture(sql, 'voidmoved');
    const res = await save(f, input(f, { bill: null }));
    const move = (from: string, to: string) =>
      asOrg(f.orgId, (tx) => transferNow(tx, { storeId: f.storeId, fromLocationId: from, toLocationId: to, lines: [{ itemId: f.porkId, quantity: '10' }], actor: f.admin }));
    // Goods leave Receiving only through the count, so the move out is the mover itself.
    await asOrg(f.orgId, (tx) => moveNow(tx, { orgId: f.orgId, storeId: f.storeId, fromLocationId: f.receivingId, toLocationId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: quantity('10') }], actor: { personId: f.adminId }, now: new Date() }));
    await expect(voidIt(f, res.deliveryId)).rejects.toMatchObject({ userMessage: expect.stringMatching(/Move it back first/) });
    await move(f.kitchenId, f.receivingId);
    const added = await asOrg(f.orgId, (tx) =>
      addBillToDelivery(tx, f.admin, { deliveryId: res.deliveryId, prices: { [f.porkId]: '110' }, supplierId: null, bill: cashBill(f, '1100.00') }),
    );
    await verify(f, added.invoiceId);
    await expect(voidIt(f, res.deliveryId)).rejects.toMatchObject({ userMessage: expect.stringMatching(/Void the expense/) });
    const [expense] = await sql<{ id: string }[]>`select id from expenses where supplier_invoice_id = ${added.invoiceId}`;
    await asOrg(f.orgId, (tx) => voidExpense(tx, f.manager, expense!.id, 'wrong price'));
    await voidIt(f, res.deliveryId);
    expect(await onHand(f)).toBe(0);
    await clean(f);
  });
});

describe('the same item twice', () => {
  it.each([
    ['with a bill', true],
    ['with no bill yet', false],
  ])('is refused in words %s, and nothing is saved', async (_name, billed) => {
    const f = await t785Fixture(sql, `twice${billed ? 'b' : 'n'}`);
    const line = { itemId: f.porkId, orderedQuantity: '5', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null };
    await expect(save(f, input(f, { lines: [line, line], ...(billed ? {} : { bill: null }) }))).rejects.toMatchObject({
      userMessage: expect.stringMatching(/Pork.* is on this record twice/),
    });
    expect(await written(f)).toBe('0');
  });
});

describe('two people at once', () => {
  type Tx = Parameters<Parameters<typeof asOrg>[1]>[0];

  /** Runs `first` and keeps its transaction open until `second` is waiting on a lock (or has finished), then commits it. */
  async function race<A, B>(f: T785, first: (tx: Tx) => Promise<A>, second: (tx: Tx) => Promise<B>) {
    let commit!: () => void;
    const gate = new Promise<void>((r) => (commit = r));
    let done!: () => void;
    const ran = new Promise<void>((r) => (done = r));
    const one = asOrg(f.orgId, async (tx) => {
      const value = await first(tx);
      done();
      await gate;
      return value;
    });
    await Promise.race([ran, one]);
    let settled = false;
    const two = asOrg(f.orgId, second).finally(() => (settled = true));
    two.catch(() => {});
    for (let i = 0; i < 100 && !settled; i++) {
      const [row] = await sql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      if (row!.n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    commit();
    return Promise.allSettled([one, two]);
  }

  async function unbilled(hint: string) {
    const f = await t785Fixture(sql, hint);
    const { deliveryId } = await save(f, input(f, { bill: null }));
    const [line] = await sql<{ id: string }[]>`select id from delivery_lines where delivery_id = ${deliveryId}`;
    const addBill = (tx: Tx) =>
      addBillToDelivery(tx, f.admin, {
        deliveryId, prices: { [f.porkId]: '100' }, supplierId: null, bill: { invoiceNo: uid('or'), invoiceDate: TODAY, payments: 'pay_later' },
      });
    const giveBack = (tx: Tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId, returnedOn: TODAY, reason: 'spoiled', actor: f.admin,
        lines: [{ itemId: f.porkId, itemKind: 'raw_material', locationId: f.receivingId, quantity: '3', deliveryLineId: line!.id }],
      });
    return { f, deliveryId, addBill, giveBack };
  }

  /** The bill is verified: 2120 must be zero, the stock `kept` and the books tied. */
  async function settles(f: T785, kept: number) {
    const [invoice] = await sql<{ id: string }[]>`select id from supplier_invoices where org_id = ${f.orgId}`;
    await verify(f, invoice!.id);
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, '1310')).toBe(kept);
    await clean(f);
  }

  it('a return started while a bill is being added is told to reload', async () => {
    const { f, addBill, giveBack } = await unbilled('racebill');
    const [bill, back] = await race(f, addBill, giveBack);
    expect(bill.status).toBe('fulfilled');
    expect(back).toMatchObject({ status: 'fulfilled', value: { ok: false, reason: expect.stringMatching(/Reload the page/) } });
    await settles(f, 1000);
  });

  it('a bill added while a return is being saved is for what was kept', async () => {
    const { f, addBill, giveBack } = await unbilled('raceret');
    const [back, bill] = await race(f, giveBack, addBill);
    expect(back).toMatchObject({ status: 'fulfilled', value: { ok: true } });
    expect(bill.status).toBe('fulfilled');
    await settles(f, 700);
  });

  it('voiding a return while a bill is being added is refused', async () => {
    const { f, addBill, giveBack } = await unbilled('racevoidb');
    const res = await asOrg(f.orgId, giveBack);
    const returnId = res.ok ? res.returnId : '';
    const [bill, voided] = await race(f, addBill, (tx) => voidReturn(tx, f.admin, returnId, 'x'));
    expect(bill.status).toBe('fulfilled');
    expect(voided).toMatchObject({ status: 'fulfilled', value: { ok: false, reason: expect.stringMatching(/bill was added/) } });
    await settles(f, 700);
  });

  it('a bill added while a return is being voided is for the whole delivery', async () => {
    const { f, addBill, giveBack } = await unbilled('racevoidr');
    const res = await asOrg(f.orgId, giveBack);
    const returnId = res.ok ? res.returnId : '';
    const [voided, bill] = await race(f, (tx) => voidReturn(tx, f.admin, returnId, 'x'), addBill);
    expect(voided).toMatchObject({ status: 'fulfilled', value: { ok: true } });
    expect(bill.status).toBe('fulfilled');
    await settles(f, 1000);
  });
});
