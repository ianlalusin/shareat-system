import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { pgMessageOf } from '@shareat/db/pg-error';
import { recordGoodsPurchase } from '../../src/deliveries/purchase';
import { createProductionDraft, postProduction } from '../../src/production';
import { consume } from '../../src/stock/consume';
import { quantity } from '../../src/stock/quantity';
import { createLocation, setDefaultLocation } from '../../src/stock-locations/service';
import { asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S2 (WO-23, bible row 621): nothing in Receiving can be used, whether the item is only there or also in a room. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const SENTENCE = 'These goods are still in Receiving. Put them in a room first.';

const receive = (f: T785, itemId: string, qty: string) =>
  asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
      proofFileId: f.receiptId, bill: null,
      lines: [{ itemId, orderedQuantity: qty, purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
    }),
  );

const take = (f: T785, locationId: string, kind: 'usage' | 'wastage' | 'production_out' | 'transfer_out' | 'return_out' | 'count_adjustment', itemId = f.porkId) =>
  asOrg(f.orgId, (tx) =>
    consume(tx, {
      orgId: f.orgId, storeId: f.storeId, locationId, itemId, quantity: quantity('1'), movedAt: new Date(), kind,
      sourceType: 'test', sourceId: crypto.randomUUID(), createdBy: f.adminId,
    }),
  );

const onHand = async (locationId: string, itemId: string) =>
  Number((await sql<{ t: string }[]>`select coalesce(sum(quantity), 0)::text as t from stock_movements where location_id = ${locationId} and item_id = ${itemId}`)[0]!.t);

describe.each([
  ['goods in Receiving only', false],
  ['goods in Receiving and in a room', true],
])('%s', (_name, both) => {
  const setup = async (hint: string) => {
    const f = await t785Fixture(sql, hint);
    await receive(f, f.porkId, '10');
    if (both) {
      await sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
        values (${f.orgId}, ${f.storeId}, ${f.kitchenId}, ${f.porkId}, now(), 5, 'transfer_in', 'test', ${crypto.randomUUID()}, ${f.adminId})`;
    }
    return f;
  };

  it.each(['usage', 'wastage', 'production_out', 'transfer_out'] as const)('consume %s from Receiving is refused', async (kind) => {
    const f = await setup('consume');
    await expect(take(f, f.receivingId, kind)).resolves.toEqual({ ok: false, reason: SENTENCE });
    expect(await onHand(f.receivingId, f.porkId)).toBe(10);
  });

  it('a supplier return and a count adjustment may still take from Receiving', async () => {
    const f = await setup('allowed');
    await expect(take(f, f.receivingId, 'return_out')).resolves.toMatchObject({ ok: true });
    await expect(take(f, f.receivingId, 'count_adjustment')).resolves.toMatchObject({ ok: true });
  });

  it('a usage record on Receiving is refused by the database', async () => {
    const f = await setup('usagerow');
    const err = await sql`insert into stock_usage_records (org_id, store_id, location_id, kind, used_on, created_by)
      values (${f.orgId}, ${f.storeId}, ${f.receivingId}, 'usage', ${TODAY}, ${f.adminId})`.then(() => null, (e: unknown) => e);
    expect(pgMessageOf(err)).toMatch(/parking spot/);
  });

  it('production refuses Receiving on save and on post', async () => {
    const f = await setup('cook');
    const input = {
      orgId: f.orgId, storeId: f.storeId, locationId: f.receivingId, kind: 'convert' as const, producedOn: TODAY, createdBy: f.adminId,
      inputs: [{ itemId: f.porkId, quantity: '1', unit: 'kg' }], outputs: [{ itemId: f.sidesId, quantity: '1', unit: 'kg' }],
    };
    await expect(asOrg(f.orgId, (tx) => createProductionDraft(tx, f.admin, input))).resolves.toEqual({ ok: false, reason: SENTENCE });
    const draft = await asOrg(f.orgId, (tx) => createProductionDraft(tx, f.admin, { ...input, locationId: f.kitchenId }));
    if (!draft.ok) throw new Error(draft.reason);
    await sql`update production_records set location_id = ${f.receivingId} where id = ${draft.recordId}`;
    await expect(asOrg(f.orgId, (tx) => postProduction(tx, f.admin, { recordId: draft.recordId }))).resolves.toEqual({ ok: false, reason: SENTENCE });
    expect(await onHand(f.receivingId, f.porkId)).toBe(10);
  });
});

describe('Receiving is never the default room', () => {
  it('setDefaultLocation and a new default Receiving room are refused in words, and the database refuses the row', async () => {
    const f = await t785Fixture(sql, 'default');
    await expect(asOrg(f.orgId, (tx) => setDefaultLocation(tx, f.admin, { id: f.receivingId }))).rejects.toMatchObject({
      userMessage: 'The Receiving room cannot be the default room.',
    });
    await sql`update stock_locations set status = 'inactive' where id = ${f.receivingId}`;
    const [type] = await sql<{ id: string }[]>`select id from location_types where org_id = ${f.orgId} limit 1`;
    await expect(
      asOrg(f.orgId, (tx) =>
        createLocation(tx, f.admin, { storeId: f.storeId, code: uid('RCV'), name: 'Dock', typeId: type!.id, role: 'storage', purpose: 'receiving', isDefault: true }),
      ),
    ).rejects.toMatchObject({ userMessage: 'The Receiving room cannot be the default room.' });
    await sql`update stock_locations set is_default = false where store_id = ${f.storeId}`;
    await expect(sql`update stock_locations set is_default = true where id = ${f.receivingId}`).rejects.toMatchObject({
      constraint_name: 'stock_locations_receiving_not_default_check',
    });
  });
});
