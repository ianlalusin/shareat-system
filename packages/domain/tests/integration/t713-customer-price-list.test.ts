import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-713 - `setCustomerPriceList`: set a list, clear to "use the default list", refuse a retired / foreign / missing list and a person without the gate;
 * and the rate the trade order form shows (the quote) follows the customer's own list, then the default list.
 * MUTANTS: retired refusal removed (retired test); the default-list fallback removed from the quote (clear -> default test); audit row dropped (audit test).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { createCustomer, createPriceList, quoteForCustomer, setCustomerPriceList, setDefaultPriceList, setPrice } from '@shareat/domain';
import { testItemCode } from './_fixtures/item-code';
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
  const code = uid(`t649-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const mkPerson = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin');
  const staffId = await mkPerson('Staff', 'staff');
  return { orgId, storeId: store!.id, adminId, admin: actor(orgId, adminId), staff: actor(orgId, staffId) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function wholesaleItem(f: Fixture, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, sellable_wholesale)
    values (${f.orgId}, ${testItemCode()}, ${`${name} ${uid('n')}`}, 'raw_material', 'kg', ${f.adminId}, true) returning id`;
  return row!.id;
}

/** A delivery cost: one supplier bill for the item at `price` a kg (no fees), which is what `costBasisFor` reads. */
async function landCost(f: Fixture, itemId: string, price: string, on = '2026-01-20'): Promise<void> {
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${f.orgId}, ${uid('sup')}, ${f.adminId}) returning id`;
  const [inv] = await sql<{ id: string }[]>`
    insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
    values (${f.orgId}, ${f.storeId}, ${sup!.id}, ${on}, ${price}, ${f.adminId}) returning id`;
  await sql`
    insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
    values (${inv!.id}, 1, ${itemId}, '1', 'kg', '1', ${price}, ${price})`;
}

const newList = (f: Fixture, name = 'List') => asOrg(f.orgId, (tx) => createPriceList(tx, f.admin, { name: uid(name) }));
const newCustomer = (f: Fixture, priceListId: string | null = null) =>
  asOrg(f.orgId, (tx) => createCustomer(tx, f.admin, { name: uid('Buyer'), priceListId }));
const quote = (f: Fixture, customerId: string, itemId: string) => asOrg(f.orgId, (tx) => quoteForCustomer(tx, f.orgId, customerId, itemId));

/** The sentence a person is shown: `userMessage` when the refusal carries one, else the plain message. */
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


const setList = (f: Fixture, customerId: string, priceListId: string | null, who = f.admin) =>
  asOrg(f.orgId, (tx) => setCustomerPriceList(tx, who, { customerId, priceListId }));
const listOf = async (customerId: string) => (await sql<{ price_list_id: string | null }[]>`select price_list_id from customers where id = ${customerId}`)[0]!.price_list_id;
const rateOf = async (f: Fixture, customerId: string, itemId: string) => Number((await quote(f, customerId, itemId))?.rate ?? NaN);

describe('setCustomerPriceList', () => {
  it('sets a list, then clears to the default list, and the quote follows each step', async () => {
    const f = await fixture('set');
    const own = await newList(f, 'Own');
    const dflt = await newList(f, 'Default');
    const item = await wholesaleItem(f, 'Sauce');
    await asOrg(f.orgId, (tx) => setPrice(tx, f.admin, { priceListId: own.id, itemId: item, mode: 'fixed', rate: '120' }));
    await asOrg(f.orgId, (tx) => setPrice(tx, f.admin, { priceListId: dflt.id, itemId: item, mode: 'fixed', rate: '100' }));
    await asOrg(f.orgId, (tx) => setDefaultPriceList(tx, f.admin, { priceListId: dflt.id }));
    const c = await newCustomer(f);
    expect(await rateOf(f, c.id, item)).toBe(100); // no list of their own: the default list
    await setList(f, c.id, own.id);
    expect(await listOf(c.id)).toBe(own.id);
    expect(await rateOf(f, c.id, item)).toBe(120); // their own list wins
    await setList(f, c.id, null);
    expect(await listOf(c.id)).toBeNull();
    expect(await rateOf(f, c.id, item)).toBe(100); // back to the default list
  });

  it('writes one audit row per real change and none for a repeat', async () => {
    const f = await fixture('audit');
    const a = await newList(f);
    const c = await newCustomer(f);
    await setList(f, c.id, a.id);
    await setList(f, c.id, a.id);
    await setList(f, c.id, null);
    const rows = await sql<{ before: { priceListId: string | null }; after: { priceListId: string | null }; actor_person_id: string }[]>`
      select before, after, actor_person_id from audit_log where org_id = ${f.orgId} and action = 'customer.price_list_set' order by id`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_person_id: f.adminId, before: { priceListId: null }, after: { priceListId: a.id } });
    expect(rows[1]).toMatchObject({ before: { priceListId: a.id }, after: { priceListId: null } });
  });

  it('a retired list is refused with a sentence and nothing changes', async () => {
    const f = await fixture('retired');
    const a = await newList(f);
    const c = await newCustomer(f);
    await sql`update price_lists set retired_at = now() where id = ${a.id}`;
    expect(await sentence(setList(f, c.id, a.id))).toMatch(/is retired, so it cannot price a customer/);
    expect(await listOf(c.id)).toBeNull();
  });

  it('a missing list, a missing customer and a person without the gate are refused', async () => {
    const f = await fixture('refusals');
    const a = await newList(f);
    const c = await newCustomer(f);
    const nobody = '00000000-0000-4000-8000-000000000000';
    await expect(setList(f, c.id, nobody)).rejects.toThrow(/does not exist/);
    await expect(setList(f, nobody, a.id)).rejects.toThrow(/does not exist/);
    await expect(setList(f, c.id, a.id, f.staff)).rejects.toThrow();
    expect(await listOf(c.id)).toBeNull();
  });
});
