import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { recordInvoice, setInvoiceLines, verifyInvoice, voidInvoice } from '../../src/ap';
import { linkBillToDelivery } from '../../src/deliveries/billed-goods';
import { createDeliveryDocument, receiveDeliveryDocument } from '../../src/deliveries/documents';
import { recordInvoiceExpensesBatch } from '../../src/expenses/batch';
import type { CreateExpensePaymentInput } from '../../src/expenses/create';
import { voidExpense } from '../../src/expenses/void';
import { postEntry } from '../../src/ledger/post-entry';
import { recordReturn, voidReturn } from '../../src/stock/supplier-returns';
import { voidUsageRecord } from '../../src/stock/usage';
import { quantity } from '../../src/stock/quantity';
import { asOrg, actorOf, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S1 / DEF-1089, DEF-124: goods typed once are cost once, and 2120 goes back to zero. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ATTEST = { supplier: true, invoice: true, items: true, price: true };

interface Line {
  itemId: string;
  qty: string;
  price: string;
}
const pesos = (n: number) => n.toFixed(2);

const cash = (f: T785, amount: string): CreateExpensePaymentInput => ({ method: 'cash', amount, moneyAccountId: f.cashId });

async function received(f: T785, lines: Line[]): Promise<string> {
  const { deliveryId } = await asOrg(f.orgId, (tx) =>
    createDeliveryDocument(tx, f.admin, {
      storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: uid('dr'), deliveredOn: TODAY, proofFileId: f.receiptId,
      lines: lines.map((l) => ({ itemId: l.itemId, orderedQuantity: l.qty, purchaseUnit: 'kg', conversionFactor: '1', unitCost: l.price, locationId: null })),
    }),
  );
  const rows = await sql<{ id: string; ordered_quantity: string }[]>`select id, ordered_quantity from delivery_lines where delivery_id = ${deliveryId}`;
  await asOrg(f.orgId, (tx) =>
    receiveDeliveryDocument(tx, f.admin, { deliveryId, lines: rows.map((r) => ({ lineId: r.id, receivedQuantity: r.ordered_quantity })) }),
  );
  return deliveryId;
}

async function bill(f: T785, lines: Line[], fees = '0.00'): Promise<string> {
  const goods = lines.reduce((t, l) => t + Number(l.qty) * Number(l.price), 0);
  const { id } = await asOrg(f.orgId, (tx) =>
    recordInvoice(tx, f.admin, {
      storeId: f.storeId, supplierId: f.supplierId, invoiceDate: TODAY, totalAmount: pesos(goods + Number(fees)), deliveryFee: fees, receiptFileId: f.receiptId,
      lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.qty, purchaseUnit: 'kg', conversionFactor: '1', unitPrice: l.price, lineTotal: pesos(Number(l.qty) * Number(l.price)) })),
    }),
  );
  return id;
}

const opexCategory = async (f: T785) =>
  (await sql<{ id: string; account_code: string }[]>`
    select id, account_code from expense_categories where org_id = ${f.orgId} and "group" = 'OPEX' and account_code like '6%' order by category limit 1`)[0]!;

/** One draft expense per part of the bill, as the one save writes them. */
async function drafts(f: T785, invoiceId: string, payments: CreateExpensePaymentInput[], groups: { meat?: boolean; sides?: boolean; fees?: boolean }): Promise<string[]> {
  const meat = await f.category('Meat');
  const sides = await f.category('Sides');
  const fee = (await opexCategory(f)).id;
  const res = await asOrg(f.orgId, (tx) =>
    recordInvoiceExpensesBatch(tx, f.admin, {
      storeId: f.storeId, supplierInvoiceId: invoiceId, supplierId: f.supplierId, payments,
      groups: [
        ...(groups.meat ? [{ categoryId: meat }] : []),
        ...(groups.sides ? [{ categoryId: sides }] : []),
        ...(groups.fees ? [{ categoryId: null, fees: true, pickedCategoryId: fee }] : []),
      ],
    }),
  );
  return res.expenseIds;
}

const verify = (f: T785, invoiceId: string) => asOrg(f.orgId, (tx) => verifyInvoice(tx, f.verifier, invoiceId, ATTEST));
const link = (f: T785, deliveryId: string, invoiceId: string) => asOrg(f.orgId, (tx) => linkBillToDelivery(tx, f.admin, { deliveryId, invoiceId }));

const PORK = (f: T785, price = '100', qty = '10'): Line => ({ itemId: f.porkId, qty, price });

/** Delivery at `deliveredAt`, then its bill at `billedAt`, verified. */
async function purchase(f: T785, deliveredAt: string, billedAt: string, between?: () => Promise<unknown>) {
  const deliveryId = await received(f, [PORK(f, deliveredAt)]);
  await between?.();
  const invoiceId = await bill(f, [PORK(f, billedAt)]);
  await link(f, deliveryId, invoiceId);
  const [expenseId] = await drafts(f, invoiceId, [cash(f, pesos(10 * Number(billedAt)))], { meat: true });
  await verify(f, invoiceId);
  return { deliveryId, invoiceId, expenseId: expenseId! };
}

async function clean(f: T785) {
  const { book, layers } = await f.tieOut();
  expect(book).toBe(layers);
  expect(Number(await f.trialBalance())).toBe(0);
}
const bal = async (f: T785, code: string) => Number((await f.balances())[code] ?? 0);

describe('a linked bill', () => {
  it('using all of it costs the bill once, fees apart under their own category', async () => {
    const f = await t785Fixture(sql, 'once');
    const lines = [PORK(f), { itemId: f.sidesId, qty: '5', price: '40' }];
    const deliveryId = await received(f, lines);
    const invoiceId = await bill(f, lines, '150.00');
    await link(f, deliveryId, invoiceId);
    await drafts(f, invoiceId, [cash(f, '1350.00')], { meat: true, sides: true, fees: true });
    await verify(f, invoiceId);
    const fee = (await opexCategory(f)).account_code;
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, fee)).toBe(150);
    expect(await bal(f, '5110')).toBe(0);
    expect(await bal(f, '5120')).toBe(0);
    await f.use(f.porkId, '10');
    await f.use(f.sidesId, '5');
    expect(Number(await f.costTotal())).toBe(1200);
    expect(await bal(f, fee)).toBe(150);
    await clean(f);
  });

  it('one expense over goods and fees splits between 2120 and its category', async () => {
    const f = await t785Fixture(sql, 'mixed');
    const deliveryId = await received(f, [PORK(f)]);
    const invoiceId = await bill(f, [PORK(f)], '50.00');
    await link(f, deliveryId, invoiceId);
    const meat = await f.category('Meat');
    await asOrg(f.orgId, async (tx) => {
      const { createExpense } = await import('../../src/expenses/create');
      await createExpense(tx, f.admin, {
        storeId: f.storeId, businessDate: TODAY, categoryId: meat, supplierId: f.supplierId, supplierInvoiceId: invoiceId, particulars: 'Pork and freight',
        payments: [cash(f, '1050.00')],
      });
    });
    await verify(f, invoiceId);
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, '5110')).toBe(50);
    await clean(f);
  });

  it('bill first, goods later: 2120 ends at zero', async () => {
    const f = await t785Fixture(sql, 'billfirst');
    const invoiceId = await bill(f, [PORK(f)]);
    await drafts(f, invoiceId, [cash(f, '1000.00')], { meat: true });
    await link(f, await received(f, [PORK(f)]), invoiceId);
    await verify(f, invoiceId);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('bank, pay later and split payments credit where the money went and leave 2120 at zero', async () => {
    const f = await t785Fixture(sql, 'pay');
    const [bank] = await sql<{ id: string }[]>`
      insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian)
      values (${f.orgId}, ${f.storeId}, 'Wallet', 'bank', '1140', 'office') returning id`;
    await asOrg(f.orgId, (tx) =>
      postEntry(tx, {
        orgId: f.orgId, entryDate: TODAY, sourceType: 'manual_journal', sourceId: uid('fund'), idempotencyKey: uid('fund'), memo: 'fund wallet', postedBy: f.adminId,
        lines: [
          { accountCode: '1140', storeId: f.storeId, debit: '5000.00', partyType: 'money_account', partyId: bank!.id },
          { accountCode: '3900', storeId: f.storeId, credit: '5000.00' },
        ],
      }),
    );
    const online = (amount: string): CreateExpensePaymentInput => ({ method: 'online', amount, moneyAccountId: bank!.id });
    const run = async (payments: CreateExpensePaymentInput[]) => {
      const lines = [PORK(f)];
      const deliveryId = await received(f, lines);
      const invoiceId = await bill(f, lines);
      await link(f, deliveryId, invoiceId);
      await drafts(f, invoiceId, payments, { meat: true });
      await verify(f, invoiceId);
    };
    const cashBefore = await bal(f, '1110');
    await run([online('1000.00')]);
    await run([{ method: 'credit', amount: '1000.00' }]);
    await run([cash(f, '600.00'), { method: 'credit', amount: '400.00' }]);
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, '2110')).toBe(-1400);
    expect(await bal(f, '1140')).toBe(4000);
    expect(await bal(f, '1110')).toBe(cashBefore - 600);
    expect(await bal(f, '5110')).toBe(0);
    await clean(f);
  });

  it.each([
    ['110', 1100],
    ['90', 900],
  ])('a bill at %s with nothing used re-costs the stock', async (billedAt, value) => {
    const f = await t785Fixture(sql, `unused${billedAt}`);
    await purchase(f, '100', billedAt);
    expect(await bal(f, '1310')).toBe(value);
    expect(await bal(f, '5450')).toBe(0);
    expect(await bal(f, '2120')).toBe(0);
    await f.use(f.porkId, '10');
    expect(Number(await f.costTotal())).toBe(value);
    await clean(f);
  });

  it.each([
    ['110', 660, 40],
    ['90', 540, -40],
  ])('a bill at %s after 4 of 10 were used puts the used share in 5450', async (billedAt, stock, variance) => {
    const f = await t785Fixture(sql, `used${billedAt}`);
    await purchase(f, '100', billedAt, () => f.use(f.porkId, '4'));
    expect(await bal(f, '1310')).toBe(stock);
    expect(await bal(f, '5450')).toBe(variance);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('a price difference that does not divide evenly still ties', async () => {
    const f = await t785Fixture(sql, 'thirds');
    const line = { itemId: f.porkId, qty: '3', price: '10' };
    const deliveryId = await received(f, [line]);
    const invoiceId = await bill(f, [{ ...line, price: '10.3333' }]);
    await link(f, deliveryId, invoiceId);
    await drafts(f, invoiceId, [cash(f, '31.00')], { meat: true });
    await verify(f, invoiceId);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('a usage voided after the re-cost comes back at what it left at, and stock still ties', async () => {
    const f = await t785Fixture(sql, 'unuse');
    let used: Awaited<ReturnType<T785['use']>> | undefined;
    let recordId = '';
    await purchase(f, '100', '110', async () => {
      used = await f.use(f.porkId, '4');
      recordId = (await sql<{ source_id: string }[]>`select source_id from stock_movements where id = ${used.movementIds[0]!}`)[0]!.source_id;
    });
    const res = await asOrg(f.orgId, (tx) =>
      voidUsageRecord(tx, {
        orgId: f.orgId, storeId: f.storeId, locationId: f.receivingId, recordId, kind: 'usage', voidedOn: TODAY, voidedBy: f.adminId,
        lines: [{ itemId: f.porkId, movementId: used!.movementIds[0]!, quantity: quantity('4') }],
      }),
    );
    expect(res.ok).toBe(true);
    expect(await bal(f, '1310')).toBe(1060);
    await clean(f);
  });

  it('voiding the re-costing expense puts the cost back; recording it again re-costs once', async () => {
    const f = await t785Fixture(sql, 'voidexp');
    const { expenseId, invoiceId } = await purchase(f, '100', '110');
    await asOrg(f.orgId, (tx) => voidExpense(tx, f.admin, expenseId, 'wrong money account'));
    expect(await bal(f, '1310')).toBe(1000);
    expect(await bal(f, '2120')).toBe(-1000);
    await clean(f);
    const meat = await f.category('Meat');
    await asOrg(f.orgId, async (tx) => {
      const { recordExpenseForInvoice } = await import('../../src/ap');
      await recordExpenseForInvoice(tx, f.admin, {
        storeId: f.storeId, supplierInvoiceId: invoiceId, supplierId: f.supplierId, categoryId: meat, particulars: 'Pork again', payments: [cash(f, '1100.00')],
      });
    });
    expect(await bal(f, '1310')).toBe(1100);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('the re-costing expense cannot be voided once some of the goods are used', async () => {
    const f = await t785Fixture(sql, 'voidused');
    const { expenseId } = await purchase(f, '100', '110');
    await f.use(f.porkId, '1');
    await expect(asOrg(f.orgId, (tx) => voidExpense(tx, f.admin, expenseId, 'wrong'))).rejects.toMatchObject({ userMessage: expect.stringMatching(/used since/) });
    await clean(f);
  });

  it('the bill cannot be voided, or its lines changed, while its goods are in stock', async () => {
    const f = await t785Fixture(sql, 'guard');
    const deliveryId = await received(f, [PORK(f)]);
    const invoiceId = await bill(f, [PORK(f)]);
    await link(f, deliveryId, invoiceId);
    await expect(asOrg(f.orgId, (tx) => voidInvoice(tx, f.admin, { invoiceId, reason: 'x' }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/Void the delivery first/) });
    await expect(asOrg(f.orgId, (tx) => setInvoiceLines(tx, f.admin, invoiceId, []))).rejects.toMatchObject({ userMessage: expect.stringMatching(/already received/) });
  });

  it('a bill that does not match, is already costed, or belongs to another store or company cannot be linked', async () => {
    const f = await t785Fixture(sql, 'refuse');
    const deliveryId = await received(f, [PORK(f)]);
    const short = await bill(f, [PORK(f, '100', '9')]);
    await expect(link(f, deliveryId, short)).rejects.toMatchObject({ userMessage: expect.stringMatching(/Only the prices may differ/) });

    const costed = await bill(f, [PORK(f)]);
    await drafts(f, costed, [cash(f, '1000.00')], { meat: true });
    await verify(f, costed);
    await expect(link(f, deliveryId, costed)).rejects.toMatchObject({ userMessage: expect.stringMatching(/already recorded as a cost/) });

    const good = await bill(f, [PORK(f)]);
    await expect(asOrg(f.orgId, (tx) => linkBillToDelivery(tx, f.otherStoreStaff, { deliveryId, invoiceId: good }))).rejects.toThrow();
    await expect(
      asOrg(f.other.orgId, (tx) => linkBillToDelivery(tx, actorOf(f.other.orgId, f.adminId), { deliveryId, invoiceId: good })),
    ).rejects.toThrow();
    await link(f, deliveryId, good);
    await expect(link(f, await received(f, [PORK(f)]), good)).rejects.toMatchObject({ userMessage: expect.stringMatching(/already has a delivery/) });
  });
});

describe('supplier returns (DEF-124)', () => {
  const giveBack = async (f: T785, deliveryId: string, qty: string) => {
    const [line] = await sql<{ id: string }[]>`select id from delivery_lines where delivery_id = ${deliveryId}`;
    return asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId, returnedOn: TODAY, reason: 'spoiled', actor: f.admin,
        lines: [{ itemId: f.porkId, itemKind: 'raw_material', locationId: f.receivingId, quantity: qty, deliveryLineId: line!.id }],
      }),
    );
  };

  it('billed goods give 1240', async () => {
    const f = await t785Fixture(sql, 'ret1240');
    const { deliveryId } = await purchase(f, '100', '100');
    expect((await giveBack(f, deliveryId, '3')).ok).toBe(true);
    expect(await bal(f, '1240')).toBe(300);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('unbilled goods give 2120, and the bill added later is for what was kept', async () => {
    const f = await t785Fixture(sql, 'ret2120');
    const deliveryId = await received(f, [PORK(f)]);
    const res = await giveBack(f, deliveryId, '3');
    expect(res.ok).toBe(true);
    expect(await bal(f, '2120')).toBe(-700);
    expect(await bal(f, '1240')).toBe(0);
    await expect(link(f, deliveryId, await bill(f, [PORK(f)]))).rejects.toMatchObject({ userMessage: expect.stringMatching(/Only the prices may differ/) });
    const invoiceId = await bill(f, [PORK(f, '110', '7')]);
    await link(f, deliveryId, invoiceId);
    await drafts(f, invoiceId, [cash(f, '770.00')], { meat: true });
    await verify(f, invoiceId);
    expect(await bal(f, '2120')).toBe(0);
    expect(await bal(f, '1310')).toBe(770);
    await clean(f);
    const voided = await asOrg(f.orgId, (tx) => voidReturn(tx, f.admin, res.ok ? res.returnId : '', 'x'));
    expect(voided).toMatchObject({ ok: false, reason: expect.stringMatching(/bill was added/) });
  });

  it('a bill still waiting for its check refuses the return in words', async () => {
    const f = await t785Fixture(sql, 'retwait');
    const deliveryId = await received(f, [PORK(f)]);
    await link(f, deliveryId, await bill(f, [PORK(f)]));
    await expect(giveBack(f, deliveryId, '1')).rejects.toMatchObject({ userMessage: expect.stringMatching(/Verify it first/) });
  });
});

describe('price differences that cancel out', () => {
  const unitCosts = async (f: T785) =>
    Object.fromEntries(
      (await sql<{ item_id: string; unit_cost: string }[]>`select item_id, unit_cost::text from stock_layers where org_id = ${f.orgId}`).map((r) => [r.item_id, Number(r.unit_cost)]),
    );
  const recosting = async (f: T785) =>
    sql<{ id: string }[]>`
      select e.id from expenses e where e.org_id = ${f.orgId} and e.status = 'posted' and exists (
        select 1 from journal_lines l join accounts a on a.id = l.account_id where l.entry_id = e.journal_entry_id and a.code in ('1310','1320','1330'))`;

  /** Pork +10 and kimchi -10 (both 1310); `third` adds a supply +5 (1320). */
  async function cancelling(f: T785, third: boolean, usedPork: string | null) {
    const soapId = third ? await f.item('Soap', 'Sides', 'supply') : null;
    const was: Line[] = [PORK(f), { itemId: f.sidesId, qty: '5', price: '40' }, ...(soapId ? [{ itemId: soapId, qty: '5', price: '20' }] : [])];
    const billedAt: Line[] = [PORK(f, '101'), { itemId: f.sidesId, qty: '5', price: '38' }, ...(soapId ? [{ itemId: soapId, qty: '5', price: '21' }] : [])];
    const deliveryId = await received(f, was);
    if (usedPork) await f.use(f.porkId, usedPork);
    const invoiceId = await bill(f, billedAt);
    await link(f, deliveryId, invoiceId);
    const total = pesos(billedAt.reduce((t, l) => t + Number(l.qty) * Number(l.price), 0));
    await drafts(f, invoiceId, [cash(f, total)], { meat: true, sides: true });
    await verify(f, invoiceId);
    return { invoiceId, soapId };
  }

  it.each([
    ['nothing used', null, 101, 0],
    ['4 of 10 pork used', '4', 101, 4],
  ])('on one account with a third item on another, %s', async (_name, used, porkCost, variance) => {
    const f = await t785Fixture(sql, `cancel3${used ?? '0'}`);
    const { soapId } = await cancelling(f, true, used);
    expect(await unitCosts(f)).toEqual({ [f.porkId]: porkCost, [f.sidesId]: 38, [soapId!]: 21 });
    expect(await bal(f, '5450')).toBe(variance);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it.each([
    ['nothing used', null, 0],
    ['4 of 10 pork used', '4', 4],
  ])('to exactly zero over two items, %s, still re-costs the layers', async (_name, used, variance) => {
    const f = await t785Fixture(sql, `cancel2${used ?? '0'}`);
    await cancelling(f, false, used);
    expect(await unitCosts(f)).toEqual({ [f.porkId]: 101, [f.sidesId]: 38 });
    expect(await bal(f, '5450')).toBe(variance);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });

  it('two expenses on one bill re-cost once, and voiding the re-costing one restores the layers', async () => {
    const f = await t785Fixture(sql, 'cancelvoid');
    const { invoiceId } = await cancelling(f, false, null);
    const rows = await recosting(f);
    expect(rows).toHaveLength(1);
    await asOrg(f.orgId, (tx) => voidExpense(tx, f.admin, rows[0]!.id, 'wrong money account'));
    expect(await unitCosts(f)).toEqual({ [f.porkId]: 100, [f.sidesId]: 40 });
    await clean(f);
    const [voided] = await sql<{ category_id: string; total_amount: string }[]>`select category_id, total_amount::text from expenses where id = ${rows[0]!.id}`;
    await asOrg(f.orgId, async (tx) => {
      const { recordExpenseForInvoice } = await import('../../src/ap');
      await recordExpenseForInvoice(tx, f.admin, {
        storeId: f.storeId, supplierInvoiceId: invoiceId, supplierId: f.supplierId, categoryId: voided!.category_id, particulars: 'again',
        payments: [cash(f, voided!.total_amount)],
      });
    });
    expect(await unitCosts(f)).toEqual({ [f.porkId]: 101, [f.sidesId]: 38 });
    expect(await recosting(f)).toHaveLength(1);
    expect(await bal(f, '2120')).toBe(0);
    await clean(f);
  });
});
