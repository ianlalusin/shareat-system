/**
 * T-784 - New delivery: which items are "usual" for a supplier, and the server's refusal of a half-filled line.
 * Spec: docs/tasks/784-wo-21-delivery-item-search.md.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { closeDb } from '@shareat/db';
import { inMemoryDriver, setStorageDriver } from '@shareat/domain';
import { fixture, freezeClock, thawClock, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t433-b2b';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url || !isTestDatabaseUrl(url)) throw new Error('A test PostgreSQL database is required.');
const sql = postgres(url, { max: 5 });
const current = vi.hoisted(() => ({ actor: null as Actor | null }));
class Outcome extends Error {
  constructor(public messageData: Record<string, string>) { super('action outcome'); }
}
vi.mock('../../src/lib/session', () => ({ requireActor: async () => current.actor! }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/flash', () => ({
  redirectWithFlash: async (_path: string, _params: unknown, message: Record<string, string>) => { throw new Outcome(message); },
}));
import { createDeliveryAction } from '../../src/app/inventory/deliveries/actions';
import { deliveryFormData } from '../../src/app/inventory/deliveries/lib';

beforeEach(() => { freezeClock(); setStorageDriver(inMemoryDriver()); });
afterEach(() => { thawClock(); setStorageDriver(null); });
afterAll(async () => { await closeDb(); await sql.end({ timeout: 5 }); });

async function world(hint: string) {
  const f = await fixture(sql, hint);
  const me = f.superAdmin.personId;
  // T-785: one save parks the goods in the store's Receiving room.
  await sql`insert into stock_locations (org_id, store_id, code, name, type_id, purpose, created_by)
            select org_id, store_id, 'RCV', 'Receiving', type_id, 'receiving', created_by from stock_locations where id = ${f.locationId}`;
  const store = async (code: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name, stock_model) values (${f.orgId}, ${code + testItemCode()}, ${code}, 'multi_room') returning id`)[0]!.id;
  const supplier = async (name: string) =>
    (await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${f.orgId}, ${name}, ${me}) returning id`)[0]!.id;
  const item = async (name: string, over: { status?: string; purchasable?: boolean } = {}) =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, status, is_purchasable, created_by)
      values (${f.orgId}, ${testItemCode()}, ${name}, 'raw_material', 'kg', ${over.status ?? 'active'}, ${over.purchasable ?? true}, ${me}) returning id`)[0]!.id;
  const delivery = async (storeId: string, supplierId: string, day: number, items: string[], status: 'draft' | 'void' = 'draft') => {
    const [d] = await sql<{ id: string }[]>`
      insert into deliveries (org_id, store_id, kind, supplier_id, delivered_on, status, proof_file_id, created_by, voided_at, voided_by, void_reason)
      values (${f.orgId}, ${storeId}, 'supplier', ${supplierId}, (now() at time zone 'Asia/Manila')::date - ${day}::int, ${status}, ${f.fileId}, ${me},
              ${status === 'void' ? sql`now()` : null}, ${status === 'void' ? me : null}, ${status === 'void' ? 'wrong' : null}) returning id`;
    for (const [i, itemId] of items.entries()) {
      await sql`insert into delivery_lines (delivery_id, line_no, item_id, ordered_quantity, purchase_unit, conversion_factor, unit_cost)
                values (${d!.id}, ${i + 1}, ${itemId}, 1, 'kg', 1, 10)`;
    }
  };
  const onFile = (supplierId: string, itemId: string) =>
    sql`insert into supplier_items (org_id, supplier_id, item_id, created_by) values (${f.orgId}, ${supplierId}, ${itemId}, ${me})`;
  const usualFor = async (supplierId: string) => (await deliveryFormData(f.orgId, f.storeId)).usual[supplierId];
  return { f, store, supplier, item, delivery, onFile, usualFor };
}

describe('T-784 - usual items of a supplier', () => {
  it('ranks by the number of deliveries here, the latest delivery breaking a tie, at most 3', async () => {
    const w = await world('784-rank');
    const s = await w.supplier('Meat');
    const [a, b, c, d] = [await w.item('A'), await w.item('B'), await w.item('C'), await w.item('D')];
    await w.delivery(w.f.storeId, s, 30, [a, b, c, d]);
    await w.delivery(w.f.storeId, s, 20, [c, b]);
    await w.delivery(w.f.storeId, s, 10, [c, d, d]);
    expect(await w.usualFor(s)).toEqual([c, d, b]);
  });

  it("fills from the org's other stores only after this store's items", async () => {
    const w = await world('784-other');
    const s = await w.supplier('Meat');
    const other = await w.store('Other');
    const [here, far, farTwice] = [await w.item('Here'), await w.item('Far'), await w.item('FarTwice')];
    await w.delivery(other, s, 5, [far, farTwice]);
    await w.delivery(other, s, 6, [farTwice]);
    await w.delivery(w.f.storeId, s, 90, [here]);
    expect(await w.usualFor(s)).toEqual([here, farTwice, far]);
  });

  it('ignores cancelled and old deliveries, and inactive or unpurchasable items', async () => {
    const w = await world('784-ignore');
    const s = await w.supplier('Meat');
    const [good, voided, old, retired, notBought] = [
      await w.item('Good'),
      await w.item('Voided'),
      await w.item('Old'),
      await w.item('Retired', { status: 'inactive' }),
      await w.item('NotBought', { purchasable: false }),
    ];
    await w.delivery(w.f.storeId, s, 3, [voided], 'void');
    await w.delivery(w.f.storeId, s, 181, [old]);
    await w.delivery(w.f.storeId, s, 180, [good, retired, notBought]);
    expect(await w.usualFor(s)).toEqual([good]);
  });

  it('under 3, fills from the list on file; nothing at all means no entry', async () => {
    const w = await world('784-file');
    const s = await w.supplier('Meat');
    const none = await w.supplier('Nobody');
    const [used, listed] = [await w.item('Used'), await w.item('Listed')];
    await w.delivery(w.f.storeId, s, 3, [used]);
    await w.onFile(s, listed);
    await w.onFile(s, used);
    expect(await w.usualFor(s)).toEqual([used, listed]);
    expect(await w.usualFor(none)).toBeUndefined();
  });

  it('never shows another company', async () => {
    const theirs = await world('784-theirs');
    const s = await theirs.supplier('Theirs');
    const it1 = await theirs.item('Secret');
    await theirs.delivery(theirs.f.storeId, s, 3, [it1]);
    const mine = await world('784-mine');
    expect(await deliveryFormData(mine.f.orgId, mine.f.storeId).then((d) => d.usual)).toEqual({});
    expect(await deliveryFormData(mine.f.orgId, theirs.f.storeId).then((d) => d.usual)).toEqual({});
  });
});

type Row = { itemId: string; orderedQuantity: string; unitCost: string };
async function submit(f: Fx, rows: Row[]) {
  const fd = new FormData();
  fd.set('storeId', f.storeId);
  fd.set('kind', 'purchase');
  fd.set('deliveredOn', toBusinessDate());
  fd.set('requestId', crypto.randomUUID());
  fd.set('payment', 'none');
  fd.set('proofPhoto', new File([new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 255, 217])], 'r.jpg', { type: 'image/jpeg' }));
  for (const r of rows) {
    fd.append('itemId', r.itemId);
    fd.append('orderedQuantity', r.orderedQuantity);
    fd.append('purchaseUnit', 'kg');
    fd.append('conversionFactor', '1');
    fd.append('unitCost', r.unitCost);
    fd.append('locationId', '');
  }
  try {
    await createDeliveryAction(fd);
  } catch (error) {
    if (error instanceof Outcome) return error.messageData;
    throw error;
  }
  throw new Error('Expected redirect outcome');
}
const counts = async (orgId: string) => {
  const [r] = await sql<{ d: number; l: number; f: number }[]>`
    select (select count(*)::int from deliveries where org_id = ${orgId}) as d,
           (select count(*)::int from delivery_lines l join deliveries d on d.id = l.delivery_id where d.org_id = ${orgId}) as l,
           (select count(*)::int from stored_files where org_id = ${orgId}) as f`;
  return r!;
};

describe('T-784 - a half-filled line', () => {
  const empty: Row = { itemId: '', orderedQuantity: '', unitCost: '' };

  it.each([
    ['a quantity', { itemId: '', orderedQuantity: '2', unitCost: '' }],
    ['a cost', { itemId: '', orderedQuantity: '', unitCost: '10' }],
  ])('with %s and no item is refused by its own line number, and nothing is saved', async (_what, half) => {
    const w = await world('784-half');
    current.actor = w.f.manager;
    const item = await w.item('A');
    const before = await counts(w.f.orgId);
    expect(await submit(w.f, [{ itemId: item, orderedQuantity: '1', unitCost: '10' }, empty, half])).toEqual({
      error: 'Line 3: choose an item from the list.',
    });
    expect(await counts(w.f.orgId)).toEqual(before);
  });

  it('a completely empty extra line is ignored', async () => {
    const w = await world('784-empty');
    current.actor = w.f.manager;
    const item = await w.item('A');
    const before = await counts(w.f.orgId);
    expect(await submit(w.f, [empty, { itemId: item, orderedQuantity: '1', unitCost: '10' }])).toHaveProperty('ok');
    const after = await counts(w.f.orgId);
    expect([after.d - before.d, after.l - before.l]).toEqual([1, 1]);
  });
});
