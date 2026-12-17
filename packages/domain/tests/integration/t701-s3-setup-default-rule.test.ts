import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-701 S3 - a price setup (price list) is a name + a default rule; per-item rows are exceptions. docs/tasks/701-one-prices-page.md R3-R6, R9.
 *
 * MUTANTS (each goes red): the default ignored in `quoteWithReason` (the "no row -> default" tests); the item row ignored (the "row beats default" test);
 * the all-or-none CHECK dropped (the migration cases); the audit row dropped from `setPriceListDefaultRule` (the audit test); the gate removed (the staff refusal);
 * the cost-less guard removed (a cost rule quoting "0 + 5").
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, transaction, APP_ROLE, customersRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { createCustomer, createPriceList, noQuoteSentence, quoteWithReason, setDefaultPriceList, setPrice, setPriceListDefaultRule } from '@shareat/domain';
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
  const code = uid(`t701s3-${hint}`);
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
  const managerId = await mkPerson('Manager', 'manager');
  return { orgId, storeId: store!.id, adminId, admin: actor(orgId, adminId), staff: actor(orgId, staffId), manager: actor(orgId, managerId) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function wholesaleItem(f: Fixture, name: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, sellable_wholesale)
    values (${f.orgId}, ${testItemCode()}, ${`${name} ${uid('n')}`}, 'raw_material', 'kg', ${f.adminId}, true) returning id`;
  return row!.id;
}
async function landCost(f: Fixture, itemId: string, price: string, on = '2026-01-20'): Promise<void> {
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${f.orgId}, ${uid('sup')}, ${f.adminId}) returning id`;
  const [inv] = await sql<{ id: string }[]>`
    insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
    values (${f.orgId}, ${f.storeId}, ${sup!.id}, ${on}, ${price}, ${f.adminId}) returning id`;
  await sql`
    insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
    values (${inv!.id}, 1, ${itemId}, '1', 'kg', '1', ${price}, ${price})`;
}
const newList = (f: Fixture, rule?: { mode: string; figure: string }) =>
  asOrg(f.orgId, (tx) => createPriceList(tx, f.admin, { name: uid('List'), ...(rule ? { defaultRule: rule } : {}) }));
const newCustomer = (f: Fixture, priceListId: string | null) => asOrg(f.orgId, (tx) => createCustomer(tx, f.admin, { name: uid('Buyer'), priceListId }));
const why = (f: Fixture, customerId: string, itemId: string) => asOrg(f.orgId, (tx) => quoteWithReason(tx, f.orgId, customerId, itemId));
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

describe('0348 the database shape: the default rule is all-or-none', () => {
  const set = (f: Fixture, id: string, setClause: string) => sql.unsafe(`update price_lists set ${setClause} where id = '${id}' and org_id = '${f.orgId}'`);

  it('refuses a mode with no figure, a figure with no mode, a bad mode, a negative fixed price, a peso figure with 3 decimals', async () => {
    const f = await fixture('shape');
    const list = await newList(f);
    await expect(set(f, list.id, `default_mode = 'fixed'`)).rejects.toThrow(/price_lists_default_rule_all_or_none_check/);
    await expect(set(f, list.id, `default_rate = 5`)).rejects.toThrow(/price_lists_default_rule_all_or_none_check/);
    await expect(set(f, list.id, `default_mode = 'nonsense', default_rate = 5`)).rejects.toThrow(/price_lists_default_rule_shape_check/);
    await expect(set(f, list.id, `default_mode = 'fixed', default_rate = -1`)).rejects.toThrow(/price_lists_default_rule_shape_check/);
    await expect(set(f, list.id, `default_mode = 'fixed_markup', default_rate = 1.005`)).rejects.toThrow(/price_lists_default_rule_shape_check/);
  });

  it('accepts all three modes, a discount on a markup, and both null', async () => {
    const f = await fixture('shapeok');
    const list = await newList(f);
    await set(f, list.id, `default_mode = 'fixed', default_rate = 12.50`);
    await set(f, list.id, `default_mode = 'fixed_markup', default_rate = -2.00`);
    await set(f, list.id, `default_mode = 'percent_markup', default_rate = -7.5`);
    await set(f, list.id, `default_mode = null, default_rate = null`);
  });
});

describe('quote resolution: item row, else the list default, else refuse', () => {
  it('no row: the default applies (fixed, cost + %, cost + ₱); the quote carries the list and no unit', async () => {
    const f = await fixture('dflt');
    const item = await wholesaleItem(f, 'Beef');
    await landCost(f, item, '100.00');
    for (const [rule, expected, basis] of [
      [{ mode: 'fixed', figure: '55' }, '55.00', 'fixed'],
      [{ mode: 'percent_markup', figure: '10' }, '110.00', 'cost_plus'],
      [{ mode: 'fixed_markup', figure: '7.50' }, '107.50', 'cost_plus'],
      [{ mode: 'percent_markup', figure: '-10' }, '90.00', 'cost_plus'], // a discount on cost (R4)
    ] as const) {
      const list = await newList(f, rule);
      const c = await newCustomer(f, list.id);
      expect((await why(f, c.id, item)).quote).toMatchObject({ rate: expected, basis, listId: list.id });
    }
  });

  it("the item's own row beats the default, even when the default is cheaper", async () => {
    const f = await fixture('row');
    const item = await wholesaleItem(f, 'Beef');
    const list = await newList(f, { mode: 'fixed', figure: '10' });
    await asOrg(f.orgId, (tx) => setPrice(tx, f.admin, { priceListId: list.id, itemId: item, rate: '99.00', unit: 'kg' }));
    const c = await newCustomer(f, list.id);
    expect((await why(f, c.id, item)).quote).toMatchObject({ rate: '99.00', unit: 'kg' });
    const other = await wholesaleItem(f, 'Other');
    expect((await why(f, c.id, other)).quote).toMatchObject({ rate: '10.00' });
  });

  it('no row and no default refuses, in words; an old list with no rule keeps working from its rows', async () => {
    const f = await fixture('none');
    const item = await wholesaleItem(f, 'Beef');
    const list = await newList(f); // no rule yet
    const c = await newCustomer(f, list.id);
    const r = await why(f, c.id, item);
    expect(r).toMatchObject({ quote: null, reason: 'not_on_list' });
    expect(noQuoteSentence('not_on_list', 'Beef', 'Wholesale')).toBe("Beef has no price on Wholesale. Add it to the list or set the list's default rule.");
    await asOrg(f.orgId, (tx) => setPrice(tx, f.admin, { priceListId: list.id, itemId: item, rate: '20.00' }));
    expect((await why(f, c.id, item)).quote?.rate).toBe('20.00');
  });

  it('a cost rule on an item with no cost yet refuses; a fixed rule on it still prices; a rule that goes below zero refuses', async () => {
    const f = await fixture('nocost');
    const fresh = await wholesaleItem(f, 'Fresh');
    const cost = await newList(f, { mode: 'percent_markup', figure: '10' });
    const fixed = await newList(f, { mode: 'fixed', figure: '30' });
    const deep = await newList(f, { mode: 'fixed_markup', figure: '-500' });
    expect((await why(f, (await newCustomer(f, cost.id)).id, fresh)).reason).toBe('no_delivery_cost');
    expect(noQuoteSentence('no_delivery_cost', 'Fresh', 'X')).toBe('Fresh has no cost yet. Type a price, or produce or buy it first.');
    expect((await why(f, (await newCustomer(f, fixed.id)).id, fresh)).quote?.rate).toBe('30.00');
    await landCost(f, fresh, '100.00');
    expect((await why(f, (await newCustomer(f, deep.id)).id, fresh)).reason).toBe('rule_below_zero');
  });

  it('a cost change moves NEW quotes (the default holds a rule, not a number)', async () => {
    const f = await fixture('move');
    const item = await wholesaleItem(f, 'Beef');
    await landCost(f, item, '100.00');
    const c = await newCustomer(f, (await newList(f, { mode: 'percent_markup', figure: '10' })).id);
    expect((await why(f, c.id, item)).quote?.rate).toBe('110.00');
    await landCost(f, item, '200.00', '2026-02-10');
    expect((await why(f, c.id, item)).quote?.rate).toBe('220.00');
  });

  it("the org's default list with a rule prices a customer who has no list", async () => {
    const f = await fixture('orgdefault');
    const item = await wholesaleItem(f, 'Beef');
    const list = await newList(f, { mode: 'fixed', figure: '44' });
    await asOrg(f.orgId, (tx) => setDefaultPriceList(tx, f.admin, { priceListId: list.id }));
    const c = await newCustomer(f, null);
    expect((await why(f, c.id, item)).quote).toMatchObject({ rate: '44.00', listId: list.id });
  });
});

describe('setPriceListDefaultRule: gate, refusals, audit', () => {
  const audits = (f: Fixture, id: string) =>
    sql<{ before: unknown; after: unknown }[]>`select before, after from audit_log where org_id = ${f.orgId} and action = 'price_list.default_rule_set' and entity_id = ${id} order by recorded_at`;

  it('sets, changes and clears the rule, and audits each change with before and after (a repeat writes nothing)', async () => {
    const f = await fixture('audit');
    const list = await newList(f);
    const run = (rule: { mode: string; figure: string } | null) => asOrg(f.orgId, (tx) => setPriceListDefaultRule(tx, f.admin, { priceListId: list.id, rule }));
    await run({ mode: 'percent_markup', figure: '8' });
    await run({ mode: 'percent_markup', figure: '8.0' }); // same rule typed another way: nothing changes
    await run({ mode: 'fixed', figure: '60' });
    await run(null);
    const rows = await audits(f, list.id);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ before: { defaultMode: null, defaultRate: null }, after: { defaultMode: 'percent_markup' } });
    expect(rows[1]).toMatchObject({ before: { defaultMode: 'percent_markup' }, after: { defaultMode: 'fixed' } });
    expect(rows[2]).toMatchObject({ after: { defaultMode: null, defaultRate: null } });
    const stored = await asOrg(f.orgId, (tx) => customersRepo.getPriceList(tx, f.orgId, list.id));
    expect(stored).toMatchObject({ defaultMode: null, defaultRate: null });
  });

  it('creating a setup with a rule audits it too; a person without manage_price_lists is refused before any figure is read', async () => {
    const f = await fixture('gate');
    const list = await newList(f, { mode: 'fixed', figure: '9' });
    expect(await audits(f, list.id)).toHaveLength(1);
    for (const who of [f.staff, f.manager]) {
      const said = await sentence(asOrg(f.orgId, (tx) => setPriceListDefaultRule(tx, who, { priceListId: list.id, rule: { mode: 'fixed', figure: 'garbage' } })));
      expect(said, 'refused by the gate, not by the figure').not.toMatch(/garbage|number|figure/i);
    }
    expect(await audits(f, list.id)).toHaveLength(1);
  });

  it('refuses in words: no rule given, a bad mode, a non-number, a negative fixed price; and a retired list', async () => {
    const f = await fixture('bad');
    const list = await newList(f);
    const set = (rule: { mode: string; figure: string }) => sentence(asOrg(f.orgId, (tx) => setPriceListDefaultRule(tx, f.admin, { priceListId: list.id, rule })));
    expect(await set({ mode: '', figure: '5' })).toMatch(/Choose how the list prices/);
    expect(await set({ mode: 'fixed', figure: 'abc' })).not.toBe('(did not refuse)');
    expect(await set({ mode: 'fixed', figure: '-5' })).toMatch(/cannot be negative/);
    await expect(asOrg(f.orgId, (tx) => createPriceList(tx, f.admin, { name: uid('X'), defaultRule: null }))).rejects.toThrow();
    await sql`update price_lists set retired_at = now() where id = ${list.id}`;
    expect(await set({ mode: 'fixed', figure: '5' })).toMatch(/retired/);
  });
});
