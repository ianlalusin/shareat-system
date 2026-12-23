import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { clearCountLine, countBlanks, openCountSession, recordCount, saveAllCount } from '@shareat/domain';
import { testItemCode } from './_fixtures/item-code';
import { grantEverydayPositionAccess } from './_fixtures/staff-everyday-access';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

/** T-783: clearing a box, and Save all (blanks the books show become 0, then commit, all or nothing). */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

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

const TODAY = '2026-08-20';

async function fixture() {
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${uid('o')}, ${uid('org')}) returning id`;
  const orgId = org!.id;
  const mkStore = async () =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name, stock_model) values (${orgId}, ${uid('st')}, ${uid('Store')}, 'multi_room') returning id`)[0]!.id;
  const storeId = await mkStore();
  const otherStoreId = await mkStore();
  const mkPerson = async (role: string, store: string): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${role}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store})`;
    return { personId: p!.id, orgId };
  };
  const manager = await mkPerson('manager', storeId);
  const otherManager = await mkPerson('manager', otherStoreId);
  const staff = await mkPerson('staff', storeId);
  const [emp] = await sql<{ id: string }[]>`
    insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
    values (${orgId}, ${storeId}, ${staff.personId}, ${`SE-${Date.now()}${++seq}`}, 'regular', '2025-01-01') returning id`;
  await grantEverydayPositionAccess(sql, { orgId, storeId, employmentId: emp!.id, personId: staff.personId, setBy: manager.personId });
  const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${orgId}, 'STK', 'Stockroom') returning id`;
  const [room] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${orgId}, ${storeId}, 'KIT', 'Kitchen', ${lt!.id}, 'operating', true, ${manager.personId}) returning id`;
  const mkItem = async (name: string) =>
    (await sql<{ id: string }[]>`insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${orgId}, ${testItemCode()}, ${name}, 'raw_material', 'kg', ${manager.personId}) returning id`)[0]!.id;
  const pork = await mkItem('Pork');
  const beef = await mkItem('Beef');
  const salt = await mkItem('Salt');
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-08-01', '2026-08-31', 'open')`;
  const { seedChartOfAccounts } = await import('../../../db/seed/chart-of-accounts');
  await seedChartOfAccounts(sql, orgId);
  const open = async () => {
    const o = await asOrg(orgId, (tx) => openCountSession(tx, manager, { storeId, locationIds: [room!.id], countedOn: TODAY }));
    if (!o.ok) throw new Error(o.reason);
    return o.sessionId;
  };
  return { orgId, storeId, manager, otherManager, staff, room: room!.id, pork, beef, salt, open };
}
type F = Awaited<ReturnType<typeof fixture>>;

/** Stock on the books: a movement and its layer, so a shortage has something to relieve. */
async function stock(f: F, itemId: string, qty: string): Promise<void> {
  const [m] = await sql<{ id: string }[]>`
    insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
    values (${f.orgId}, ${f.storeId}, ${f.room}, ${itemId}, '2026-08-01T00:00:00Z', ${qty}, 'opening', 'opening_count', uuidv7(), ${f.manager.personId}) returning id`;
  await sql`
    insert into stock_layers (org_id, store_id, item_id, received_at, quantity, remaining_quantity, unit_cost, source, source_id, movement_id)
    values (${f.orgId}, ${f.storeId}, ${itemId}, '2026-08-01T00:00:00Z', ${qty}, ${qty}, 10, 'opening', uuidv7(), ${m!.id})`;
}

const lines = async (sessionId: string) =>
  Object.fromEntries(
    (await sql<{ item_id: string; q: string }[]>`select item_id, counted_quantity::text as q from count_lines where session_id = ${sessionId}`).map((r) => [r.item_id, r.q]),
  );
const record = (f: F, sessionId: string, itemId: string, q: string, who = f.manager) =>
  asOrg(f.orgId, (tx) => recordCount(tx, who, { sessionId, itemId, locationId: f.room, countedQuantity: q }));
const clear = (f: F, sessionId: string, itemId: string, who = f.manager) =>
  asOrg(f.orgId, (tx) => clearCountLine(tx, who, { sessionId, itemId, locationId: f.room }));
const saveAll = (f: F, sessionId: string, confirmed: string[], who = f.manager) =>
  asOrg(f.orgId, (tx) => saveAllCount(tx, who, { sessionId, confirmed }));
const statusOf = async (sessionId: string) => (await sql<{ status: string }[]>`select status from count_sessions where id = ${sessionId}`)[0]!.status;
const key = (f: F, itemId: string) => `${itemId}:${f.room}`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('T-783 everyday count - the draft', () => {
  it('a typed 0 is a line; clearing the box deletes the line; the last number typed wins and counted_by says who', async () => {
    const f = await fixture();
    const id = await f.open();
    await record(f, id, f.pork, '0');
    expect((await lines(id))[f.pork]).toBe('0.000');
    await record(f, id, f.pork, '4', f.staff);
    const [row] = await sql<{ q: string; by: string }[]>`select counted_quantity::text as q, counted_by as by from count_lines where session_id = ${id}`;
    expect(row).toMatchObject({ q: '4.000', by: f.staff.personId });
    expect((await clear(f, id, f.pork)).ok).toBe(true);
    expect(await lines(id)).toEqual({});
  });

  it('✗ no right in this store, expired: nothing is written or cleared', async () => {
    const f = await fixture();
    const id = await f.open();
    await record(f, id, f.pork, '3');
    await expect(clear(f, id, f.pork, f.otherManager)).rejects.toThrow();
    await expect(record(f, id, f.pork, '9', f.otherManager)).rejects.toThrow();
    await expect(saveAll(f, id, [], f.otherManager)).rejects.toThrow();
    await expect(saveAll(f, id, [], f.staff)).rejects.toThrow();
    await sql`update count_sessions set opened_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' where id = ${id}`;
    const late = await clear(f, id, f.pork);
    expect(late.ok).toBe(false);
    expect((await lines(id))[f.pork]).toBe('3.000');
    expect(await statusOf(id)).toBe('cancelled');
  });

  it('a count in "reviewing" can still be typed in and locked', async () => {
    const f = await fixture();
    await stock(f, f.pork, '5');
    const id = await f.open();
    await record(f, id, f.pork, '5');
    await sql`update count_sessions set status = 'reviewing' where id = ${id}`;
    expect((await record(f, id, f.pork, '4')).ok).toBe(true);
    expect((await clear(f, id, f.pork)).ok).toBe(true);
    await record(f, id, f.pork, '5');
    expect((await saveAll(f, id, [])).ok).toBe(true);
    expect(await statusOf(id)).toBe('closed');
  });
});

describe('T-783 everyday count - Save all', () => {
  it('cleared then saved gives 0 for an item on the books; blank with nothing on the books gives no line; the zeros are audited', async () => {
    const f = await fixture();
    await stock(f, f.pork, '5');
    await stock(f, f.beef, '2');
    const id = await f.open();
    await record(f, id, f.pork, '5');
    await record(f, id, f.beef, '2');
    await clear(f, id, f.beef);
    const preview = await asOrg(f.orgId, (tx) => countBlanks(tx, f.manager, { sessionId: id }));
    expect(preview.ok && preview.blanks.map((b) => b.name)).toEqual(['Beef']);
    expect(preview.ok && preview.counted).toBe(1);
    const done = await saveAll(f, id, [key(f, f.beef)]);
    expect(done.ok).toBe(true);
    expect(await lines(id)).toEqual({ [f.pork]: '5.000', [f.beef]: '0.000' });
    expect(await statusOf(id)).toBe('closed');
    const audit = await sql<{ after: { count: number } }[]>`select after from audit_log where org_id = ${f.orgId} and action = 'stock.count_zeros_saved'`;
    expect(audit.map((a) => a.after.count)).toEqual([1]);
    const [{ n }] = (await sql<{ n: string }[]>`select sum(quantity)::text as n from stock_movements where item_id = ${f.beef}`) as unknown as [{ n: string }];
    expect(n).toBe('0.000');
  });

  it('nothing typed at all: every item on the books becomes 0 and the count closes', async () => {
    const f = await fixture();
    await stock(f, f.pork, '1');
    const id = await f.open();
    expect((await saveAll(f, id, [key(f, f.pork)])).ok).toBe(true);
    expect(await statusOf(id)).toBe('closed');
  });

  it('✗ the confirmed list changed: refused with the new list, and nothing is written', async () => {
    const f = await fixture();
    await stock(f, f.pork, '5');
    await stock(f, f.beef, '2');
    const id = await f.open();
    await record(f, id, f.pork, '5');
    const stale = await saveAll(f, id, []);
    expect(stale.ok).toBe(false);
    expect('blanks' in stale && stale.blanks.map((b) => b.key)).toEqual([key(f, f.beef)]);
    expect(await lines(id)).toEqual({ [f.pork]: '5.000' });
    expect(await statusOf(id)).toBe('counting');
    // A list naming something that is not blank is as wrong as a short one.
    expect((await saveAll(f, id, [key(f, f.beef), key(f, f.pork)])).ok).toBe(false);
  });

  it('✗ a refused commit leaves no zeros behind, and names every item with no cost history', async () => {
    const f = await fixture();
    await stock(f, f.pork, '5');
    const id = await f.open();
    await record(f, id, f.beef, '3');
    await record(f, id, f.salt, '1');
    await expect(saveAll(f, id, [key(f, f.pork)])).rejects.toThrow(/no cost basis: Beef, Salt\./);
    expect(await lines(id)).toEqual({ [f.beef]: '3.000', [f.salt]: '1.000' });
    expect(await statusOf(id)).toBe('counting');
    expect(await sql`select 1 from audit_log where org_id = ${f.orgId} and action = 'stock.count_zeros_saved'`).toHaveLength(0);
  });

  it('✗ nothing counted and nothing on the books: refused in words', async () => {
    const f = await fixture();
    const id = await f.open();
    const r = await saveAll(f, id, []);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/Nothing was counted/);
  });
});
