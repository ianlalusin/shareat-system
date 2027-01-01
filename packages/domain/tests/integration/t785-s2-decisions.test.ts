import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { recordGoodsPurchase } from '../../src/deliveries/purchase';
import { addBillToDelivery } from '../../src/deliveries/purchase';
import { verifyInvoice } from '../../src/ap';
import { setReceivingAlertHours } from '../../src/stores/service';
import { putAway } from '../../src/stock/put-away';
import { ignoreDifference, markExtraEntered, resolveMissing, resolveSupplierOwes, resolveWrongEntry, waitingList } from '../../src/stock/put-away-decisions';
import { recordReturn } from '../../src/stock/supplier-returns';
import { quantity } from '../../src/stock/quantity';
import { waitingTooLong, waitingView } from '../../src/stock/waiting';
import { listFindings } from '../../src/findings';
import { actorOf, asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S2 (WO-23): the manager's list and choices. No choice posts anything new. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ATTEST = { supplier: true, invoice: true, items: true, price: true };

async function setup(hint: string) {
  const f = await t785Fixture(sql, hint);
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Counter')}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
  for (const g of ['put_away_stock', 'record_supplier_return', 'receive_delivery', 'record_supplier_invoice']) {
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, ${g}, ${f.adminId}, 'grant')`;
  }
  return { ...f, counter: actorOf(f.orgId, p!.id) };
}
type S = Awaited<ReturnType<typeof setup>>;

const receive = (f: S, qty: string, unit = 'kg', factor = '1') =>
  asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
      proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: qty, purchaseUnit: unit, conversionFactor: factor, unitCost: '100', locationId: null }],
    }),
  );

const count = (f: S, qty: string) =>
  asOrg(f.orgId, (tx) => putAway(tx, f.counter, { requestId: crypto.randomUUID(), storeId: f.storeId, roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: qty }] }));

const list = (f: S) => asOrg(f.orgId, (tx) => waitingList(tx, f.manager, f.storeId));
const difference = async (f: S) => (await list(f)).find((r) => r.countId)!;
const bal = async (f: S, code: string) => Number((await f.balances())[code] ?? 0);
const onHand = async (f: S, locationId: string) =>
  Number((await sql<{ t: string }[]>`select coalesce(sum(quantity), 0)::text as t from stock_movements where location_id = ${locationId}`)[0]!.t);
const state = async (f: S) => ({ receiving: await onHand(f, f.receivingId), kitchen: await onHand(f, f.kitchenId), stock: await bal(f, '1310'), grni: await bal(f, '2120') });

async function clean(f: T785) {
  const { book, layers } = await f.tieOut();
  expect(book).toBe(layers);
  expect(Number(await f.trialBalance())).toBe(0);
}

/** 10 received, 7 counted twice: 3 are short. */
async function short(hint: string, unit = 'kg', factor = '1', qty = '10', typed = '7') {
  const f = await setup(hint);
  const saved = await receive(f, qty, unit, factor);
  await count(f, typed);
  await count(f, typed);
  return { f, deliveryId: saved.deliveryId };
}

describe('the list', () => {
  it('shows a difference with who recorded it, and goods nobody has counted', async () => {
    const { f } = await short('list');
    const [row, ...rest] = await list(f);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ itemId: f.porkId, recorded: '10.000', counted: '7.000', difference: '-3.000', recordedBy: 'Admin Logger', choices: ['supplier_owes', 'missing', 'wrong_entry'] });
    expect(row!.since).toBeInstanceOf(Date);
  });

  it('is for managers only', async () => {
    const { f } = await short('listperm');
    await expect(asOrg(f.orgId, (tx) => waitingList(tx, f.counter, f.storeId))).rejects.toThrow();
    await expect(asOrg(f.other.orgId, (tx) => waitingList(tx, { orgId: f.other.orgId, personId: f.managerId }, f.storeId))).rejects.toThrow();
  });
});

describe('Supplier owes', () => {
  it('is a supplier return from Receiving: 2120 and stock go down by the short goods', async () => {
    const { f } = await short('owes');
    const { countId } = await difference(f);
    await asOrg(f.orgId, (tx) => resolveSupplierOwes(tx, f.manager, { countId: countId!, reason: 'short delivery' }));
    expect(await state(f)).toEqual({ receiving: 0, kitchen: 7, stock: 700, grni: -700 });
    expect(await list(f)).toEqual([]);
    await clean(f);
  });

  it('counted in sacks: the return is the short base quantity (DEF-1093)', async () => {
    const { f } = await short('owessack', 'sack', '25', '2', '1');
    const { countId } = await difference(f);
    await asOrg(f.orgId, (tx) => resolveSupplierOwes(tx, f.manager, { countId: countId!, reason: 'one sack short' }));
    expect(await onHand(f, f.receivingId)).toBe(0);
    expect(await onHand(f, f.kitchenId)).toBe(25);
    await clean(f);
  });

  it('after the bill was verified the credit is owed to us (1240)', async () => {
    const f = await setup('owesbilled');
    const saved = await receive(f, '10');
    const added = await asOrg(f.orgId, (tx) =>
      addBillToDelivery(tx, f.admin, {
        deliveryId: saved.deliveryId, prices: { [f.porkId]: '100' }, supplierId: null,
        bill: { invoiceNo: uid('or'), invoiceDate: TODAY, payments: 'pay_later' },
      }),
    );
    await asOrg(f.orgId, (tx) => verifyInvoice(tx, f.verifier, added.invoiceId, ATTEST));
    await count(f, '7');
    await count(f, '7');
    const { countId } = await difference(f);
    await asOrg(f.orgId, (tx) => resolveSupplierOwes(tx, f.manager, { countId: countId!, reason: 'short' }));
    expect([await bal(f, '1240'), await bal(f, '2120'), await bal(f, '1310')]).toEqual([300, 0, 700]);
    await clean(f);
  });
});

describe('Missing', () => {
  it('is the count adjustment on Receiving: stock goes down, 2120 stays', async () => {
    const { f } = await short('missing');
    const { countId } = await difference(f);
    await asOrg(f.orgId, (tx) => resolveMissing(tx, f.manager, { countId: countId! }));
    expect(await state(f)).toEqual({ receiving: 0, kitchen: 7, stock: 700, grni: -1000 });
    expect(await bal(f, '5400')).toBe(300);
    await expect(asOrg(f.orgId, (tx) => resolveMissing(tx, f.manager, { countId: countId! }))).rejects.toMatchObject({ userMessage: 'This difference was already dealt with.' });
    await clean(f);
  });

  it('once the goods turned up there is nothing to write off: only Ignore', async () => {
    const { f } = await short('turnedup');
    await count(f, '3');
    const row = await difference(f);
    expect(row.choices).toEqual(['ignore']);
    await expect(asOrg(f.orgId, (tx) => resolveMissing(tx, f.manager, { countId: row.countId! }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/Nothing of this is waiting/) });
    await asOrg(f.orgId, (tx) => ignoreDifference(tx, f.manager, { countId: row.countId!, reason: 'found on the truck' }));
    expect(await list(f)).toEqual([]);
  });
});

describe('Wrong entry', () => {
  it('undoes the moves and voids the delivery: Receiving, stock and 2120 are back to nothing', async () => {
    const { f, deliveryId } = await short('wrong');
    const { countId } = await difference(f);
    await asOrg(f.orgId, (tx) => resolveWrongEntry(tx, f.manager, { countId: countId!, reason: 'typed 10 for 7' }));
    expect(await state(f)).toEqual({ receiving: 0, kitchen: 0, stock: 0, grni: 0 });
    expect((await sql<{ status: string }[]>`select status from deliveries where id = ${deliveryId}`)[0]!.status).toBe('void');
    expect(await list(f)).toEqual([]);
    await clean(f);
  });

  it('is refused, and nothing changes, once some was used', async () => {
    const { f } = await short('wrongused');
    await f.use(f.porkId, '2', f.kitchenId);
    const { countId } = await difference(f);
    await expect(asOrg(f.orgId, (tx) => resolveWrongEntry(tx, f.manager, { countId: countId!, reason: 'typed wrong' }))).rejects.toThrow();
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([3, 5]);
    await clean(f);
  });
});

describe('Extra and not on any delivery', () => {
  it('a new goods entry closes it; Ignore needs a reason', async () => {
    const f = await setup('extra');
    await receive(f, '10');
    await count(f, '12');
    await count(f, '12');
    const extra = await difference(f);
    expect(extra).toMatchObject({ recorded: '10.000', counted: '12.000', difference: '2.000', choices: ['add_goods', 'wrong_entry', 'ignore'] });
    await expect(asOrg(f.orgId, (tx) => ignoreDifference(tx, f.manager, { countId: extra.countId!, reason: ' ' }))).rejects.toMatchObject({ userMessage: 'Say why this can be ignored.' });
    await asOrg(f.orgId, (tx) => markExtraEntered(tx, f.manager, { countId: extra.countId! }));
    expect(await list(f)).toEqual([]);
    await count(f, '1');
    const loose = await difference(f);
    expect(loose).toMatchObject({ recorded: '0.000', counted: '1.000', choices: ['add_goods', 'ignore'] });
    await expect(asOrg(f.orgId, (tx) => ignoreDifference(tx, f.counter, { countId: loose.countId!, reason: 'no' }))).rejects.toThrow();
    await asOrg(f.orgId, (tx) => ignoreDifference(tx, f.manager, { countId: loose.countId!, reason: 'sample' }));
    expect(await list(f)).toEqual([]);
  });

  it('another company cannot decide', async () => {
    const { f } = await short('othercompany');
    const { countId } = await difference(f);
    await expect(asOrg(f.other.orgId, (tx) => resolveMissing(tx, { orgId: f.other.orgId, personId: f.managerId }, { countId: countId! }))).rejects.toThrow();
    expect(await onHand(f, f.receivingId)).toBe(3);
  });
});

describe('a counting person cannot learn the number by another road', () => {
  it('sees the delivery and item as hidden, cannot return waiting goods or add their bill', async () => {
    const f = await setup('hidden');
    const saved = await receive(f, '10');
    const view = await asOrg(f.orgId, (tx) => waitingView(tx, f.counter, f.storeId));
    expect([...view.hiddenItems]).toEqual([f.porkId]);
    expect([...view.hiddenDeliveries]).toEqual([saved.deliveryId]);
    expect([...(await asOrg(f.orgId, (tx) => waitingView(tx, f.manager, f.storeId))).hiddenItems]).toEqual([]);
    expect([...(await asOrg(f.orgId, (tx) => waitingView(tx, f.admin, f.storeId))).hiddenItems]).toEqual([]);

    const [line] = await sql<{ id: string }[]>`select id from delivery_lines where delivery_id = ${saved.deliveryId}`;
    const attempt = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: saved.deliveryId, returnedOn: TODAY, reason: 'probe',
        lines: [{ itemId: f.porkId, itemKind: 'raw_material', locationId: f.receivingId, quantity: quantity('99'), deliveryLineId: line!.id }], actor: f.counter,
      }),
    );
    expect(attempt).toEqual({ ok: false, reason: 'These goods are still in Receiving. Put them in a room first.' });
    await expect(
      asOrg(f.orgId, (tx) =>
        addBillToDelivery(tx, f.counter, { deliveryId: saved.deliveryId, prices: { [f.porkId]: '100' }, supplierId: null, bill: { invoiceNo: uid('or'), invoiceDate: TODAY, payments: 'pay_later' } }),
      ),
    ).rejects.toMatchObject({ userMessage: expect.stringMatching(/still in Receiving/) });
  });
});

describe('the alert hours', () => {
  it('a store setting, 1 to 72, for those who manage the store’s settings', async () => {
    const f = await setup('hours');
    await asOrg(f.orgId, (tx) => setReceivingAlertHours(tx, f.admin, { storeId: f.storeId, hours: '5' }));
    expect((await sql<{ h: number }[]>`select receiving_alert_hours as h from stores where id = ${f.storeId}`)[0]!.h).toBe(5);
    for (const bad of ['0', '73', '1.5', 'x']) {
      await expect(asOrg(f.orgId, (tx) => setReceivingAlertHours(tx, f.admin, { storeId: f.storeId, hours: bad }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/1 to 72/) });
    }
    await expect(asOrg(f.orgId, (tx) => setReceivingAlertHours(tx, f.counter, { storeId: f.storeId, hours: '3' }))).rejects.toThrow();
  });
});

describe('waiting too long', () => {
  it('is a finding and a count once older than the store’s hours, with no quantity in it', async () => {
    const f = await setup('late');
    await receive(f, '8765.432');
    const late = () => asOrg(f.orgId, (tx) => waitingTooLong(tx, f.orgId));
    const age = (hours: number) => sql`update deliveries set received_at = now() - make_interval(hours => ${hours}) where org_id = ${f.orgId}`;
    expect(await late()).toEqual([]);
    await age(3);
    expect(await late()).toMatchObject([{ storeId: f.storeId, items: 1, hours: 2 }]);
    await asOrg(f.orgId, (tx) => setReceivingAlertHours(tx, f.admin, { storeId: f.storeId, hours: '5' }));
    expect(await late()).toEqual([]);
    await age(6);
    const feed = await asOrg(f.orgId, (tx) => listFindings(tx, f.orgId, { period: TODAY.slice(0, 7) }));
    const found = feed.findings.find((x) => x.kind === 'goodsWaitingTooLong');
    expect(found).toMatchObject({ storeId: f.storeId, key: `goodsWaitingTooLong:${f.storeId}` });
    expect(found!.detail).not.toMatch(/(?<![0-9a-f])8,?765(?![0-9a-f-])/);
  });
});

describe('3 tries (T-785 S3)', () => {
  it('a difference that took three tries says so; one settled in two does not', async () => {
    const f = await setup('tries');
    await receive(f, '10');
    await count(f, '7');
    await count(f, '7');
    expect((await difference(f)).tries).toBeUndefined();
    const g = await setup('tries3');
    await receive(g, '10');
    await count(g, '7');
    await count(g, '8');
    await count(g, '6');
    expect(await difference(g)).toMatchObject({ counted: '6.000', tries: 3 });
  });
});
