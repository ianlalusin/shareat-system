import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { recordGoodsPurchase } from '../../src/deliveries/purchase';
import { putAway, waitingForCount, type PutAwayInput } from '../../src/stock/put-away';
import { actorOf, asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S2 (WO-23): the count itself. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const RECORDED = 'You recorded this delivery. Another person must count it in.';
const MISMATCH = 'This does not match what was recorded.';

async function setup(hint: string) {
  const f = await t785Fixture(sql, hint);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const stockroomId = await f.room(f.storeId, 'Stockroom', 'normal', 'storage', false);
  const counter = await counterAt(f);
  return { ...f, stockroomId, counter };
}

/** A floor person given only Put goods in a room. */
async function counterAt(f: T785) {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Counter')}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
  await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, 'put_away_stock', ${f.adminId}, 'grant')`;
  return actorOf(f.orgId, p!.id);
}

type S = Awaited<ReturnType<typeof setup>>;

const receive = (f: T785, qty: string, over: { purchaseUnit?: string; conversionFactor?: string; itemId?: string; by?: typeof f.admin } = {}) =>
  asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, over.by ?? f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
      proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: over.itemId ?? f.porkId, orderedQuantity: qty, purchaseUnit: over.purchaseUnit ?? 'kg', conversionFactor: over.conversionFactor ?? '1', unitCost: '100', locationId: null }],
    }),
  );

const count = (f: S, qty: string, over: Partial<PutAwayInput> & { actor?: typeof f.admin; itemId?: string } = {}) =>
  asOrg(f.orgId, (tx) =>
    putAway(tx, over.actor ?? f.counter, {
      requestId: over.requestId ?? crypto.randomUUID(), storeId: over.storeId ?? f.storeId, roomId: over.roomId ?? f.kitchenId,
      lines: over.lines ?? [{ itemId: over.itemId ?? f.porkId, quantity: qty }], answer: over.answer ?? null,
    }),
  ).then((r) => r.lines[0]!);

const onHand = async (f: S, locationId: string, itemId: string = f.porkId) =>
  Number((await sql<{ t: string }[]>`select coalesce(sum(quantity), 0)::text as t from stock_movements where location_id = ${locationId} and item_id = ${itemId}`)[0]!.t);

const tries = (f: S) =>
  sql<{ result: string; try_no: number; counted: string; waiting: string; transfer_id: string | null }[]>`
    select result, try_no, counted::text, waiting::text, transfer_id from stock_putaway_counts where org_id = ${f.orgId} order by counted_at, id`;

async function clean(f: S) {
  const { book, layers } = await f.tieOut();
  expect(book).toBe(layers);
  expect(Number(await f.trialBalance())).toBe(0);
}

describe('the count table', () => {
  it('equal moves into the room', async () => {
    const f = await setup('equal');
    await receive(f, '10');
    await expect(count(f, '10')).resolves.toEqual({ itemId: f.porkId, outcome: 'moved', message: 'Moved.', unit: 'kg' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([0, 10]);
    expect(await tries(f)).toMatchObject([{ result: 'moved', try_no: 1, counted: '10.000', waiting: '10.000' }]);
    expect((await tries(f))[0]!.transfer_id).not.toBeNull();
    await clean(f);
  });

  it('fewer: nothing moves; the same number again moves it and leaves the rest for the manager', async () => {
    const f = await setup('fewer');
    await receive(f, '10');
    await expect(count(f, '7')).resolves.toMatchObject({ outcome: 'fewer', message: MISMATCH });
    expect(await onHand(f, f.receivingId)).toBe(10);
    await expect(count(f, '7')).resolves.toMatchObject({ outcome: 'short_moved', message: 'Moved. A manager will check the rest.' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([3, 7]);
    expect(await tries(f)).toMatchObject([{ result: 'fewer', try_no: 1 }, { result: 'short_moved', try_no: 2 }]);
    await clean(f);
  });

  it('fewer then More to come: moves the number and the rest keeps waiting, with nothing for the manager', async () => {
    const f = await setup('more2come');
    await receive(f, '10');
    await count(f, '7');
    await expect(count(f, '7', { answer: 'more_to_come' })).resolves.toMatchObject({ outcome: 'more_to_come', message: 'Moved. The rest keeps waiting.' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([3, 7]);
    await expect(count(f, '3')).resolves.toMatchObject({ outcome: 'moved' });
  });

  it('More to come on a first try moves nothing', async () => {
    const f = await setup('m2cfirst');
    await receive(f, '10');
    await expect(count(f, '7', { answer: 'more_to_come' })).resolves.toMatchObject({ outcome: 'fewer' });
    expect(await onHand(f, f.receivingId)).toBe(10);
  });

  it('more: nothing moves; the same number again moves only the recorded amount, never the extra', async () => {
    const f = await setup('more');
    await receive(f, '10');
    await expect(count(f, '12')).resolves.toMatchObject({ outcome: 'more', message: MISMATCH });
    expect(await onHand(f, f.kitchenId)).toBe(0);
    await expect(count(f, '12')).resolves.toMatchObject({ outcome: 'extra_moved', message: 'Moved. A manager will check the extra.' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([0, 10]);
    await clean(f);
  });

  it('a different wrong number is a first try again', async () => {
    const f = await setup('different');
    await receive(f, '10');
    await count(f, '7');
    await expect(count(f, '8')).resolves.toMatchObject({ outcome: 'fewer' });
    expect(await onHand(f, f.receivingId)).toBe(10);
  });

  it('the same number after more goods arrived is a first try again', async () => {
    const f = await setup('arrived');
    await receive(f, '10');
    await count(f, '7');
    await receive(f, '5');
    await expect(count(f, '7')).resolves.toMatchObject({ outcome: 'fewer' });
  });

  it('an item not waiting moves nothing and is kept for the manager', async () => {
    const f = await setup('notwaiting');
    await expect(count(f, '2')).resolves.toMatchObject({ outcome: 'not_waiting', message: 'Not on any delivery. Saved for a manager.', unit: 'kg' });
    expect(await tries(f)).toMatchObject([{ result: 'not_waiting', waiting: '0.000', transfer_id: null }]);
    expect(await onHand(f, f.kitchenId)).toBe(0);
  });
});

describe('the third try is final (T-785 S3)', () => {
  it('two different wrong numbers, then the third low one moves and leaves the rest for the manager', async () => {
    const f = await setup('third-low');
    await receive(f, '10');
    await expect(count(f, '7')).resolves.toEqual({ itemId: f.porkId, outcome: 'fewer', message: MISMATCH, unit: 'kg' });
    await expect(count(f, '8')).resolves.toEqual({ itemId: f.porkId, outcome: 'fewer', message: MISMATCH, unit: 'kg', lastTry: true });
    await expect(count(f, '6')).resolves.toMatchObject({ outcome: 'short_moved' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([4, 6]);
    expect(await tries(f)).toMatchObject([{ try_no: 1 }, { try_no: 2 }, { try_no: 3, result: 'short_moved' }]);
    await clean(f);
  });

  it('More to come on a third low number keeps the rest waiting', async () => {
    const f = await setup('third-more');
    await receive(f, '10');
    await count(f, '7');
    await count(f, '8');
    await expect(count(f, '6', { answer: 'more_to_come' })).resolves.toMatchObject({ outcome: 'more_to_come' });
    expect(await onHand(f, f.receivingId)).toBe(4);
  });

  it('a third high number moves only what was recorded and leaves the extra for the manager', async () => {
    const f = await setup('third-high');
    await receive(f, '10');
    await count(f, '7');
    await count(f, '8');
    await expect(count(f, '15')).resolves.toMatchObject({ outcome: 'extra_moved' });
    expect([await onHand(f, f.receivingId), await onHand(f, f.kitchenId)]).toEqual([0, 10]);
    await clean(f);
  });

  it('a right number on the third try is simply moved', async () => {
    const f = await setup('third-right');
    await receive(f, '10');
    await count(f, '7');
    await count(f, '8');
    await expect(count(f, '10')).resolves.toMatchObject({ outcome: 'moved' });
  });

  it('a changed waiting amount starts again at try 1', async () => {
    const f = await setup('third-reset');
    await receive(f, '10');
    await count(f, '7');
    await count(f, '8');
    await receive(f, '5');
    await expect(count(f, '6')).resolves.toEqual({ itemId: f.porkId, outcome: 'fewer', message: MISMATCH, unit: 'kg' });
    expect((await tries(f)).map((t) => t.try_no)).toEqual([1, 2, 1]);
  });

  it('a lost reply on the second try keeps saying the next one is last', async () => {
    const f = await setup('third-replay');
    await receive(f, '10');
    await count(f, '7');
    const requestId = crypto.randomUUID();
    const first = await count(f, '8', { requestId });
    await expect(count(f, '8', { requestId })).resolves.toEqual(first);
    expect(first).toMatchObject({ lastTry: true });
  });
});

describe('units', () => {
  it('counts in the purchase unit when every waiting delivery uses it, else the base unit', async () => {
    const f = await setup('units');
    await receive(f, '2', { purchaseUnit: 'sack', conversionFactor: '25' });
    await expect(asOrg(f.orgId, (tx) => waitingForCount(tx, f.counter, { storeId: f.storeId }))).resolves.toEqual([
      { itemId: f.porkId, name: expect.any(String), code: expect.any(String), unit: 'sack' },
    ]);
    await expect(count(f, '2')).resolves.toMatchObject({ outcome: 'moved', unit: 'sack' });
    expect(await onHand(f, f.kitchenId)).toBe(50);
    await receive(f, '1', { purchaseUnit: 'sack', conversionFactor: '25' });
    await receive(f, '3');
    await expect(count(f, '28')).resolves.toMatchObject({ outcome: 'moved', unit: 'kg' });
  });
});

describe('who', () => {
  it('the person who recorded the goods is refused, a manager too, and nothing is kept', async () => {
    const f = await setup('recorder');
    await receive(f, '10', { by: f.manager });
    await expect(count(f, '10', { actor: f.manager })).rejects.toMatchObject({ userMessage: RECORDED });
    expect(await onHand(f, f.receivingId)).toBe(10);
    expect(await tries(f)).toEqual([]);
  });

  it('recording one of two waiting deliveries of the item is enough to refuse', async () => {
    const f = await setup('onetwo');
    await receive(f, '10');
    await receive(f, '5', { by: f.manager });
    await expect(count(f, '15', { actor: f.manager })).rejects.toMatchObject({ userMessage: RECORDED });
    await expect(count(f, '15')).resolves.toMatchObject({ outcome: 'moved' });
  });

  it('a person without the right is refused', async () => {
    const f = await setup('noright');
    await receive(f, '10');
    await expect(count(f, '10', { actor: f.floor })).rejects.toThrow();
    expect(await onHand(f, f.receivingId)).toBe(10);
  });

  it('another store’s person, another company, a room of another store and the Receiving room itself are refused', async () => {
    const f = await setup('elsewhere');
    await receive(f, '10');
    await expect(count(f, '10', { actor: f.otherStoreStaff })).rejects.toThrow();
    await expect(asOrg(f.other.orgId, (tx) => putAway(tx, { orgId: f.other.orgId, personId: f.adminId }, { requestId: crypto.randomUUID(), storeId: f.storeId, roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '10' }] }))).rejects.toThrow();
    const elsewhere = await f.room(f.store2Id, 'Malvar kitchen', 'normal', 'operating', true);
    await expect(count(f, '10', { roomId: elsewhere })).rejects.toMatchObject({ userMessage: 'Pick a room to put them in.' });
    await expect(count(f, '10', { roomId: f.receivingId })).rejects.toMatchObject({ userMessage: 'Pick a room to put them in.' });
    expect(await onHand(f, f.receivingId)).toBe(10);
  });
});

describe('rooms, deliveries, retries and two phones', () => {
  it('one item goes over two rooms', async () => {
    const f = await setup('tworooms');
    await receive(f, '10');
    await count(f, '6');
    await count(f, '6', { answer: 'more_to_come' });
    await expect(count(f, '4', { roomId: f.stockroomId })).resolves.toMatchObject({ outcome: 'moved' });
    expect([await onHand(f, f.kitchenId), await onHand(f, f.stockroomId), await onHand(f, f.receivingId)]).toEqual([6, 4, 0]);
    await clean(f);
  });

  it('two deliveries of one item are one waiting amount', async () => {
    const f = await setup('twodel');
    await receive(f, '10');
    await receive(f, '5');
    await expect(count(f, '15')).resolves.toMatchObject({ outcome: 'moved' });
  });

  it('a repeated request id returns the first answer and moves once; other figures are refused', async () => {
    const f = await setup('retry');
    await receive(f, '10');
    const requestId = crypto.randomUUID();
    const first = await count(f, '7', { requestId });
    await expect(count(f, '7', { requestId })).resolves.toEqual(first);
    expect((await tries(f)).length).toBe(1);
    await expect(count(f, '8', { requestId })).rejects.toMatchObject({ userMessage: expect.stringMatching(/different figures/) });
    const moveId = crypto.randomUUID();
    await count(f, '10', { requestId: moveId });
    await expect(count(f, '10', { requestId: moveId })).resolves.toMatchObject({ outcome: 'moved' });
    expect(await onHand(f, f.kitchenId)).toBe(10);
  });

  it('two phones at once cannot both move the same goods', async () => {
    const f = await setup('twophones');
    await receive(f, '10');
    const other = await counterAt(f);
    const results = await Promise.all([count(f, '10'), count(f, '10', { actor: other })]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['moved', 'not_waiting']);
    expect([await onHand(f, f.kitchenId), await onHand(f, f.receivingId)]).toEqual([10, 0]);
  });
});

describe('the recorded number is never told', () => {
  it('no reply, error, list or audit row for the counting person carries it', async () => {
    const f = await setup('secret');
    await receive(f, '8765.432');
    const said: unknown[] = [];
    const keep = (p: Promise<unknown>) => p.then((r) => said.push(r), (e: unknown) => said.push((e as { userMessage?: string; message: string }).userMessage ?? (e as Error).message));
    await keep(asOrg(f.orgId, (tx) => waitingForCount(tx, f.counter, { storeId: f.storeId })));
    await keep(count(f, '1'));
    await keep(count(f, '1'));
    await keep(count(f, '99999'));
    await keep(count(f, '99999'));
    await keep(count(f, '5'));
    const audit = await sql<{ after: unknown }[]>`select after from audit_log where org_id = ${f.orgId} and action = 'stock.put_away'`;
    expect(audit.length).toBeGreaterThan(0);
    // The number standing alone: the clock and random ids in made-up names can hold the same four digits.
    expect(JSON.stringify([said, audit])).not.toMatch(/(?<![0-9a-f])8,?76[45](?![0-9a-f-])/);
  });
});
