import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * 22 Dec 2026 - a cashier may ADD a customer or a supplier (create_customer / create_supplier), and nothing more.
 * Every grant below is proved with the matching refusal (CAPABILITY-MATRIX rule: every tick needs a test that the cross fires), through the real authorize() on a real database.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { closeDb, transaction, APP_ROLE, dailyReviewRepo, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { acknowledgeAddedVendor, createCustomer, createSupplier, editSupplier, readAddedVendors } from '@shareat/domain';
import { addDays, toBusinessDate } from '@shareat/core/datetime';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/** An org with an admin, a manager, a cashier (staff + the two new words, as the 0356 backfill leaves them), a plain staff member with no grants, one store, a price list and a franchise partner org. */
async function world() {
  const code = uid('cv');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, 'Lipa') returning id`;
  const person = async (name: string, role: 'admin' | 'manager' | 'staff') => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return p!.id;
  };
  const adminId = await person('Admin', 'admin');
  const managerId = await person('Manager', 'manager');
  const cashierId = await person('Cashier', 'staff');
  const plainId = await person('Plain staff', 'staff');
  for (const cap of ['create_customer', 'create_supplier']) {
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${cashierId}, ${cap}, ${adminId}, 'grant')`;
  }
  const [list] = await sql<{ id: string }[]>`insert into price_lists (org_id, name, created_by) values (${orgId}, 'Wholesale', ${adminId}) returning id`;
  const [other] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Partner', ${uid('pt')}) returning id`;
  const a = (personId: string): Actor => ({ personId, orgId });
  return { orgId, storeId: store!.id, listId: list!.id, otherOrgId: other!.id, admin: a(adminId), manager: a(managerId), cashier: a(cashierId), plain: a(plainId) };
}
type World = Awaited<ReturnType<typeof world>>;

const refused = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as Error & { userMessage?: string }).userMessage ?? (e as Error).message; // the sentence a person reads
  }
  throw new Error('expected a refusal, but the call succeeded');
};
const count = async (table: 'customers' | 'suppliers', orgId: string) =>
  Number((await sql<{ n: string }[]>`select count(*)::text as n from ${sql(table)} where org_id = ${orgId}`)[0]!.n);

describe('createCustomer - a cashier adds an EXTERNAL buyer and nothing that touches credit or revenue', () => {
  it('a cashier creates a customer with a name, address and contact; it is active and attributed to her', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createCustomer(tx, w.cashier, { name: 'Resto Bulacan', address: 'Lipa', contactNo: '0917' }));
    expect(made.treatment).toBe('external');
    const [row] = await sql<{ status: string; created_by: string; price_list_id: string | null; credit_terms_days: number | null; customer_group: string }[]>`
      select status, created_by, price_list_id, credit_terms_days, customer_group from customers where id = ${made.id}`;
    expect(row).toMatchObject({ status: 'active', created_by: w.cashier.personId, price_list_id: null, credit_terms_days: null, customer_group: 'wholesale' });
  });

  it('a cashier is refused each manager-only field, with a plain sentence, and nothing is written', async () => {
    const w = await world();
    const attempts: Record<string, Parameters<typeof createCustomer>[2]> = {
      priceListId: { name: 'A', priceListId: w.listId },
      creditTermsDays: { name: 'B', creditTermsDays: 30 },
      customerGroup: { name: 'C', customerGroup: 'franchise' },
      counterpartyStoreId: { name: 'D', counterpartyStoreId: w.storeId },
      counterpartyOrgId: { name: 'E', counterpartyOrgId: w.otherOrgId },
    };
    for (const [field, input] of Object.entries(attempts)) {
      const msg = await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.cashier, input)));
      expect(msg, field).toBeTruthy();
    }
    // the three credit-side fields say so in a plain sentence naming nothing technical
    const plain = await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.cashier, { name: 'F', priceListId: w.listId })));
    expect(plain).toMatch(/administrator can set a price list/i);
    expect(await count('customers', w.orgId)).toBe(0);
  });

  it('a holder of neither word (plain staff) is refused outright', async () => {
    const w = await world();
    await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.plain, { name: 'Nope' })));
    expect(await count('customers', w.orgId)).toBe(0);
  });

  it('a manager creates a customer (Ian, 22 Dec: managers add too) but price list and terms stay administrator-only', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createCustomer(tx, w.manager, { name: 'By manager' }));
    expect(made.treatment).toBe('external');
    await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.manager, { name: 'M2', priceListId: w.listId })));
    await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.manager, { name: 'M3', creditTermsDays: 15 })));
    await refused(asOrg(w.orgId, (tx) => createCustomer(tx, w.manager, { name: 'M4', counterpartyStoreId: w.storeId })));
    expect(await count('customers', w.orgId)).toBe(1);
  });

  it('control: an administrator still sets price list, group, terms and a store link', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createCustomer(tx, w.admin, { name: 'Branch', counterpartyStoreId: w.storeId, priceListId: w.listId, creditTermsDays: 30, customerGroup: 'franchise' }));
    expect(made.treatment).toBe('internal');
  });
});

describe('createSupplier - a cashier adds the name and contact only', () => {
  it('a cashier creates a supplier with a name, contact and address; it is active', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createSupplier(tx, w.cashier, { name: 'ABC Meat', contactNo: '0917', address: 'Batangas' }));
    const [row] = await sql<{ status: string; created_by: string; tin: string | null }[]>`select status, created_by, tin from suppliers where id = ${made.id}`;
    expect(row).toMatchObject({ status: 'active', created_by: w.cashier.personId, tin: null });
  });

  it('a cashier is refused a TIN, a bank name, a bank account and payment terms; nothing is written', async () => {
    const w = await world();
    const attempts: Record<string, Parameters<typeof createSupplier>[2]> = {
      tin: { name: 'A', tin: '123-456-789-000' },
      bankName: { name: 'B', bankName: 'BDO' },
      bankAccountNumber: { name: 'C', bankAccountNumber: '0012345678' },
      bankAccountName: { name: 'D', bankAccountName: 'ABC Meat Inc' },
      creditTermsDays: { name: 'E', creditTermsDays: 30 },
    };
    for (const [field, input] of Object.entries(attempts)) {
      const msg = await refused(asOrg(w.orgId, (tx) => createSupplier(tx, w.cashier, input)));
      expect(msg, field).toMatch(/manager can set a TIN, bank details or payment terms/i);
    }
    expect(await count('suppliers', w.orgId)).toBe(0);
  });

  it('a cashier is refused editSupplier, and plain staff are refused createSupplier', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createSupplier(tx, w.manager, { name: 'Existing' }));
    await refused(asOrg(w.orgId, (tx) => editSupplier(tx, w.cashier, { supplierId: made.id, name: 'Renamed', bankAccountNumber: '999' })));
    const [row] = await sql<{ name: string; bank_account_number: string | null }[]>`select name, bank_account_number from suppliers where id = ${made.id}`;
    expect(row).toEqual({ name: 'Existing', bank_account_number: null });
    await refused(asOrg(w.orgId, (tx) => createSupplier(tx, w.plain, { name: 'Nope' })));
  });

  it('a manager creates a supplier with TIN, bank and terms', async () => {
    const w = await world();
    const made = await asOrg(w.orgId, (tx) => createSupplier(tx, w.manager, { name: 'Full', tin: '123-456-789-000', bankName: 'BDO', bankAccountName: 'Full Inc', bankAccountNumber: '0012345678', creditTermsDays: 30 }));
    const [row] = await sql<{ tin: string; credit_terms_days: number }[]>`select tin, credit_terms_days from suppliers where id = ${made.id}`;
    expect(row).toEqual({ tin: '123-456-789-000', credit_terms_days: 30 });
  });
});

describe('the added-vendors review - who may read and mark, and whose adds are listed', () => {
  const range = () => ({ fromDay: addDays(toBusinessDate(), -2), toDay: toBusinessDate() });

  async function seedAdds(w: World) {
    const byCashier = await asOrg(w.orgId, (tx) => createCustomer(tx, w.cashier, { name: 'Cashier customer' }));
    const supplierByCashier = await asOrg(w.orgId, (tx) => createSupplier(tx, w.cashier, { name: 'Cashier supplier' }));
    const byManager = await asOrg(w.orgId, (tx) => createCustomer(tx, w.manager, { name: 'Manager customer' }));
    const supplierByManager = await asOrg(w.orgId, (tx) => createSupplier(tx, w.manager, { name: 'Manager supplier' }));
    const byAdmin = await asOrg(w.orgId, (tx) => createCustomer(tx, w.admin, { name: 'Admin customer' }));
    const supplierByAdmin = await asOrg(w.orgId, (tx) => createSupplier(tx, w.admin, { name: 'Admin supplier' }));
    // a master-data / ETL load runs as an administrator (created_by is NOT NULL), so its rows are excluded like any admin's
    await sql`insert into customers (org_id, name, status, created_by) values (${w.orgId}, 'ETL customer', 'active', ${w.admin.personId})`;
    await sql`insert into suppliers (org_id, name, status, created_by) values (${w.orgId}, 'ETL supplier', 'active', ${w.admin.personId})`;
    return { byCashier, supplierByCashier, byManager, supplierByManager, byAdmin, supplierByAdmin };
  }

  it('lists only what staff added: a cashier\'s, and a manager\'s customer; never an admin\'s, a manager\'s supplier, or an ETL row', async () => {
    const w = await world();
    await seedAdds(w);
    const r = range();
    const rows = await asOrg(w.orgId, (tx) => readAddedVendors(tx, w.manager, r));
    expect(rows.map((x) => x.name).sort()).toEqual(['Cashier customer', 'Cashier supplier', 'Manager customer']);
    // the nightly hits use the same list
    const day = toBusinessDate();
    const hits = await asOrg(w.orgId, async (tx) => [...(await dailyReviewRepo.newCustomerHits(tx, w.orgId, day)), ...(await dailyReviewRepo.newSupplierHits(tx, w.orgId, day))]);
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.text).join(' ')).not.toMatch(/Admin|ETL/);
  });

  it('a cashier cannot read the list or mark a record reviewed; a manager can, and a second click writes nothing more', async () => {
    const w = await world();
    const adds = await seedAdds(w);
    const r = range();
    await refused(asOrg(w.orgId, (tx) => readAddedVendors(tx, w.cashier, r)));
    await refused(asOrg(w.orgId, (tx) => acknowledgeAddedVendor(tx, w.cashier, { type: 'customer', id: adds.byCashier.id })));
    expect(Number((await sql<{ n: string }[]>`select count(*)::text as n from finding_acknowledgements where org_id = ${w.orgId}`)[0]!.n)).toBe(0);

    await asOrg(w.orgId, (tx) => acknowledgeAddedVendor(tx, w.manager, { type: 'customer', id: adds.byCashier.id, note: 'ok' }));
    await asOrg(w.orgId, (tx) => acknowledgeAddedVendor(tx, w.manager, { type: 'customer', id: adds.byCashier.id, note: 'ok again' }));
    const acks = await sql<{ note: string }[]>`select note from finding_acknowledgements where org_id = ${w.orgId} and finding_key = ${`daily_new_customer:${adds.byCashier.id}`}`;
    expect(acks).toEqual([{ note: 'ok' }]);
    // the note is optional: a review with none is accepted
    await asOrg(w.orgId, (tx) => acknowledgeAddedVendor(tx, w.manager, { type: 'supplier', id: adds.supplierByCashier.id }));
    const rows = await asOrg(w.orgId, (tx) => readAddedVendors(tx, w.manager, r));
    expect(rows.find((x) => x.name === 'Cashier customer')?.reviewedAt).not.toBeNull();
    expect(rows.find((x) => x.name === 'Cashier supplier')?.reviewedAt).not.toBeNull();
    expect(rows.find((x) => x.name === 'Manager customer')?.reviewedAt).toBeNull();
  });
});
