import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-715 - retire / reactivate a customer, and the register's one grouped stats query.
 * MUTANTS: the capability gate removed (staff test); a balance made to block the retire (balance test); the retired check dropped from createTradeOrder (order test);
 * collections refused for a retired customer (collect test); void orders counted (stats test); stats not limited to the viewer's stores (stats scope test).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { closeDb, customersRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { createCustomer, createTradeOrder, reactivateCustomer, recordCharge, recordCollection, retireCustomer } from '@shareat/domain';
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
  const code = uid(`t715-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  const mkStore = async (suffix: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(`${hint}${suffix}`)}, ${`Store ${hint}${suffix}`}) returning id`)[0]!.id;
  const storeId = await mkStore('');
  const otherStoreId = await mkStore('-other');
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2027-02-01', '2027-02-28', 'open')`;
  const mk = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    return p!.id;
  };
  const adminId = await mk('Admin', 'admin');
  const staffId = await mk('Staff', 'staff');
  const [drawer] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  return { orgId, storeId, otherStoreId, adminId, admin: actor(orgId, adminId), staff: actor(orgId, staffId), drawerId: drawer!.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const newCustomer = (f: Fixture, name = uid('Buyer')) => asOrg(f.orgId, (tx) => createCustomer(tx, f.admin, { name }));
const retire = (f: Fixture, id: string, who = f.admin) => asOrg(f.orgId, (tx) => retireCustomer(tx, who, { customerId: id }));
const reactivate = (f: Fixture, id: string, who = f.admin) => asOrg(f.orgId, (tx) => reactivateCustomer(tx, who, { customerId: id }));
const statusOf = async (id: string) => (await sql<{ status: string }[]>`select status from customers where id = ${id}`)[0]!.status;
const charge = (f: Fixture, customerId: string, amount = '1000.00') =>
  asOrg(f.orgId, (tx) => recordCharge(tx, f.admin, { storeId: f.storeId, customerId, chargeDate: '2027-02-03', dueDate: null, totalAmount: amount, revenueAccountCode: '4150' }));
const order = (f: Fixture, customerId: string, date: string, status = 'draft', storeId = f.storeId) =>
  status === 'void'
    ? sql`insert into trade_orders (org_id, store_id, customer_id, order_date, status, total_amount, created_by, voided_by, voided_at, void_reason)
          values (${f.orgId}, ${storeId}, ${customerId}, ${date}, 'void', '100.00', ${f.adminId}, ${f.adminId}, now(), 'test')`
    : sql`insert into trade_orders (org_id, store_id, customer_id, order_date, status, total_amount, created_by)
          values (${f.orgId}, ${storeId}, ${customerId}, ${date}, ${status}, '100.00', ${f.adminId})`;

async function sentence(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { userMessage?: string }).userMessage ?? (e as Error).message;
  }
  return '(did not refuse)';
}

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('retireCustomer / reactivateCustomer', () => {
  it('retires and reactivates, with one audit row per real change and none for a repeat', async () => {
    const f = await fixture('flip');
    const c = await newCustomer(f);
    await retire(f, c.id);
    await retire(f, c.id);
    expect(await statusOf(c.id)).toBe('inactive');
    await reactivate(f, c.id);
    await reactivate(f, c.id);
    expect(await statusOf(c.id)).toBe('active');
    const rows = await sql<{ action: string; before: { status: string }; after: { status: string }; actor_person_id: string }[]>`
      select action, before, after, actor_person_id from audit_log where org_id = ${f.orgId} and entity_id = ${c.id} and action like 'customer.%' order by id`;
    expect(rows.map((r) => r.action)).toEqual(['customer.retired', 'customer.reactivated']);
    expect(rows[0]).toMatchObject({ actor_person_id: f.adminId, before: { status: 'active' }, after: { status: 'inactive' } });
    expect(rows[1]).toMatchObject({ before: { status: 'inactive' }, after: { status: 'active' } });
  });

  it('a person without the gate is refused both ways and nothing changes', async () => {
    const f = await fixture('staff');
    const c = await newCustomer(f);
    await expect(retire(f, c.id, f.staff)).rejects.toThrow();
    expect(await statusOf(c.id)).toBe('active');
    await retire(f, c.id);
    await expect(reactivate(f, c.id, f.staff)).rejects.toThrow();
    expect(await statusOf(c.id)).toBe('inactive');
  });

  it('a customer that does not exist is refused', async () => {
    const f = await fixture('gone');
    await expect(retire(f, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/does not exist/);
  });

  it('a balance and open draft orders do not block retiring', async () => {
    const f = await fixture('balance');
    const c = await newCustomer(f);
    await charge(f, c.id);
    await order(f, c.id, '2027-02-04', 'draft');
    await retire(f, c.id);
    expect(await statusOf(c.id)).toBe('inactive');
    expect(await asOrg(f.orgId, (tx) => customersRepo.draftOrderCount(tx, f.orgId, c.id))).toBe(1);
  });

  it('createTradeOrder refuses a retired customer with a sentence, and accepts them again once reactivated', async () => {
    const f = await fixture('order');
    const c = await newCustomer(f);
    await retire(f, c.id);
    const attempt = () => asOrg(f.orgId, (tx) => createTradeOrder(tx, f.admin, { storeId: f.storeId, customerId: c.id, orderDate: '2027-02-05', lines: [] }));
    expect(await sentence(attempt())).toMatch(/is retired, so a new order cannot be started for them/);
    await reactivate(f, c.id);
    // Past the customer check, an order with no lines is the next refusal: the retired sentence is gone.
    expect(await sentence(attempt())).not.toMatch(/is retired/);
  });

  it('what a retired customer already owes is still collectable', async () => {
    const f = await fixture('collect');
    const c = await newCustomer(f);
    const ch = await charge(f, c.id);
    await retire(f, c.id);
    await asOrg(f.orgId, (tx) =>
      recordCollection(tx, f.admin, {
        storeId: f.storeId,
        customerId: c.id,
        collectionDate: '2027-02-04',
        amount: '1000.00',
        moneyAccountId: f.drawerId,
        allocations: [{ chargeId: ch.chargeId, amountApplied: '1000.00' }],
      }),
    );
    const stats = await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, [f.storeId]));
    expect(stats.get(c.id)?.balance).toBe('0.00');
    // ...a new charge is not allowed, except the one dispatch raises for an order that already exists (billsExistingOrder, set by dispatchTradeOrder only).
    await expect(charge(f, c.id)).rejects.toThrow(/not active/);
    const billed = await asOrg(f.orgId, (tx) =>
      recordCharge(tx, f.admin, { storeId: f.storeId, customerId: c.id, chargeDate: '2027-02-06', dueDate: null, totalAmount: '300.00', revenueAccountCode: '4150', billsExistingOrder: true }),
    );
    expect(billed.chargeId).toBeTruthy();
    expect((await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, [f.storeId]))).get(c.id)?.balance).toBe('300.00');
  });
});

describe('statsByCustomer: owed, orders and last order in one grouped query', () => {
  it('counts every non-void order, takes the latest order date, and sums what is owed', async () => {
    const f = await fixture('stats');
    const busy = await newCustomer(f, 'Busy');
    const quiet = await newCustomer(f, 'Quiet');
    const voidOnly = await newCustomer(f, 'VoidOnly');
    await charge(f, busy.id, '2500.50');
    await order(f, busy.id, '2027-01-10', 'draft');
    await order(f, busy.id, '2027-02-20', 'confirmed');
    await order(f, busy.id, '2027-03-01', 'void'); // void: not counted, and its date is not the last order date
    await order(f, voidOnly.id, '2027-02-01', 'void');
    const stats = await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, [f.storeId]));
    expect(stats.get(busy.id)).toEqual({ balance: '2500.50', orderCount: 2, lastOrderDate: '2027-02-20' });
    expect(stats.get(quiet.id)).toEqual({ balance: '0.00', orderCount: 0, lastOrderDate: null });
    expect(stats.get(voidOnly.id)).toEqual({ balance: '0.00', orderCount: 0, lastOrderDate: null });
  });

  it('counts only the viewer\'s own stores', async () => {
    const f = await fixture('scope');
    const c = await newCustomer(f);
    await order(f, c.id, '2027-01-10', 'draft', f.storeId);
    await order(f, c.id, '2027-02-10', 'draft', f.otherStoreId);
    const mine = await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, [f.storeId]));
    expect(mine.get(c.id)).toMatchObject({ orderCount: 1, lastOrderDate: '2027-01-10' });
    const both = await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, [f.storeId, f.otherStoreId]));
    expect(both.get(c.id)).toMatchObject({ orderCount: 2, lastOrderDate: '2027-02-10' });
    const none = await asOrg(f.orgId, (tx) => customersRepo.statsByCustomer(tx, f.orgId, []));
    expect(none.get(c.id)).toMatchObject({ orderCount: 0, lastOrderDate: null, balance: '0.00' });
  });
});
