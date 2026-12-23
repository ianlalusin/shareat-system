import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-390 S1 (audit round) - the count screen's read side with one item counted in two rooms.
 * `loadOtherRooms` gives each room the other rooms' figures, never its own; `countsWithoutCost` lists an item ONCE.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, cutoverRepo, type Tx } from '@shareat/db';
import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
import { loadOtherRooms } from '../../src/app/opening-balances/lib';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';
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

async function fixture(hint: string) {
  const code = uid(`t390s1sheet-${hint}`);
  const [org] = await sql<{ id: string }[]>`
    insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name, stock_model) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}, 'multi_room') returning id`;
  const [admin] = await sql<{ id: string }[]>`
    insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  const [lt] = await sql<{ id: string }[]>`
    insert into location_types (org_id, code, name) values (${orgId}, 'STK', 'Stockroom') returning id`;
  const mkRoom = async (c: string, isDefault: boolean) => {
    const [r] = await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
      values (${orgId}, ${store!.id}, ${c}, ${c}, ${lt!.id}, 'operating', ${isDefault}, ${admin!.id}) returning id`;
    return r!.id;
  };
  const kitchen = await mkRoom('KIT', true);
  const freezer = await mkRoom('FRZ', false);
  const [item] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by)
    values (${orgId}, ${testItemCode()}, ${`Pork ${uid('n')}`}, 'raw_material', 'kg', ${admin!.id}) returning id`;
  return { orgId, storeId: store!.id, kitchen, freezer, itemId: item!.id, adminId: admin!.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const insertCount = (f: Fixture, room: string, qty: number) => sql`
  insert into opening_counts (org_id, store_id, location_id, item_id, quantity, counted_by)
  values (${f.orgId}, ${f.storeId}, ${room}, ${f.itemId}, ${qty}, ${f.adminId})`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('an item counted in two rooms', () => {
  it('loadOtherRooms: the Kitchen sees the Freezer 7 and the Freezer sees the Kitchen 5, never their own', async () => {
    const f = await fixture('sheet');
    await insertCount(f, f.kitchen, 5);
    await insertCount(f, f.freezer, 7);
    expect((await loadOtherRooms(f.orgId, f.storeId, f.kitchen)).get(f.itemId)).toEqual([{ room: 'FRZ', quantity: '7.000' }]);
    expect((await loadOtherRooms(f.orgId, f.storeId, f.freezer)).get(f.itemId)).toEqual([{ room: 'KIT', quantity: '5.000' }]);
  });

  it('countsWithoutCost lists the uncosted item ONCE, not once per room', async () => {
    const f = await fixture('nocost');
    await insertCount(f, f.kitchen, 5);
    await insertCount(f, f.freezer, 7);
    const gaps = await asOrg(f.orgId, (tx) => cutoverRepo.countsWithoutCost(tx, f.orgId));
    expect(gaps.filter((g) => g.itemId === f.itemId && g.storeId === f.storeId)).toHaveLength(1);
  });
});
