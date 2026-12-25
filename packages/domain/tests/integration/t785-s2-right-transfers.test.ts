import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { can } from '@shareat/auth';
import { closeDb } from '@shareat/db';
import { CANONICAL_POSITION_DEFAULTS } from '../../src/people/position-defaults';
import { dispatch, saveDraft, transferNow } from '../../src/stock/transfers';
import { recordGoodsPurchase } from '../../src/deliveries/purchase';
import { actorOf, asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture, TODAY, type T785 } from './_fixtures/t785';

/** T-785 S2 (WO-23): the right Put goods in a room, its backfill (0364), and Receiving as a transfer source. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const FROM_RECEIVING = 'Goods leave Receiving only when they are counted into a room.';

const receive = (f: T785) =>
  asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
      proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
    }),
  );

describe('the right', () => {
  it('is on for Inventory Staff and manager and up, off for Cashier', () => {
    expect(CANONICAL_POSITION_DEFAULTS['Inventory Staff']).toContain('put_away_stock');
    expect(CANONICAL_POSITION_DEFAULTS.Cashier).not.toContain('put_away_stock');
  });

  it('a manager holds it at their store; staff with no grant do not', async () => {
    const f = await t785Fixture(sql, 'right');
    await expect(asOrg(f.orgId, (tx) => can(tx, f.manager, 'put_away_stock', { storeId: f.storeId }))).resolves.toBe(true);
    await expect(asOrg(f.orgId, (tx) => can(tx, f.otherStoreStaff, 'put_away_stock', { storeId: f.storeId }))).resolves.toBe(false);
  });

  it('migration 0364 gives it to existing Inventory Staff defaults and their open employees, once', async () => {
    const f = await t785Fixture(sql, 'backfill');
    // The backfill attributes to the one super_admin, as 0240 and 0311 do.
    await sql`update person_roles set role = 'super_admin' where person_id = ${f.adminId}`;
    const [pos] = await sql<{ id: string }[]>`
      insert into positions (org_id, name, is_canonical) values (${f.orgId}, 'Inventory Staff', true) on conflict do nothing returning id`;
    const positionId = pos?.id ?? (await sql<{ id: string }[]>`select id from positions where org_id = ${f.orgId} and name = 'Inventory Staff'`)[0]!.id;
    const [person] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Stocker')}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${person!.id}, ${f.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${person!.id}, ${f.storeId})`;
    const [emp] = await sql<{ id: string }[]>`
      insert into employments (org_id, person_id, store_id, staff_code, employment_status, started_on) values (${f.orgId}, ${person!.id}, ${f.storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}`}, 'regular', ${TODAY}) returning id`;
    await sql`insert into employment_positions (employment_id, position_id) values (${emp!.id}, ${positionId})`;

    const file = readFileSync(resolve(__dirname, '../../../db/migrations/0364_t785_s2_put_in_room.sql'), 'utf8');
    const block = file.slice(file.indexOf('-- B0364:begin'), file.indexOf('-- B0364:end'));
    const run = () =>
      sql.begin(async (tx) => {
        for (const statement of block.split('--> statement-breakpoint')) await tx.unsafe(statement);
      });
    await run();
    await run();
    const rows = await sql<{ store_id: string }[]>`
      select store_id from position_capability_defaults where position_id = ${positionId} and capability = 'put_away_stock' and revoked_at is null`;
    expect(rows.map((r) => r.store_id)).toContain(f.storeId);
    expect(new Set(rows.map((r) => r.store_id)).size).toBe(rows.length);
    const grants = await sql<{ n: number }[]>`
      select count(*)::int as n from person_grants where person_id = ${person!.id} and grant_name = 'put_away_stock' and store_id = ${f.storeId}`;
    expect(grants[0]!.n).toBe(1);
    await expect(asOrg(f.orgId, (tx) => can(tx, actorOf(f.orgId, person!.id), 'put_away_stock', { storeId: f.storeId }))).resolves.toBe(true);
  });
});

describe('Receiving is not a transfer source', () => {
  it('transferNow, a draft, and dispatching an old draft are all refused, a manager too', async () => {
    const f = await t785Fixture(sql, 'source');
    await receive(f);
    const input = { storeId: f.storeId, fromLocationId: f.receivingId, toLocationId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '1' }], actor: f.manager };
    await expect(asOrg(f.orgId, (tx) => transferNow(tx, input))).resolves.toEqual({ ok: false, reason: FROM_RECEIVING });
    await expect(asOrg(f.orgId, (tx) => saveDraft(tx, input))).resolves.toEqual({ ok: false, reason: FROM_RECEIVING });
    const draft = await asOrg(f.orgId, (tx) => saveDraft(tx, { ...input, fromLocationId: f.kitchenId, toLocationId: f.receivingId }));
    if (!draft.ok) throw new Error(draft.reason);
    await sql`update stock_transfers set from_location_id = ${f.receivingId}, to_location_id = ${f.kitchenId} where id = ${draft.transferId}`;
    await expect(asOrg(f.orgId, (tx) => dispatch(tx, f.manager, draft.transferId))).resolves.toEqual({ ok: false, reason: FROM_RECEIVING });
  });
});
