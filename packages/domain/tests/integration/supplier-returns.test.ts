import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { advisoryLocksRepo, closeDb, transaction, systemTransaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import {
  quantity,
  recordExpenseForInvoice,
  recordInvoice,
  recordPayment,
  recordReturn,
  refundSupplierCredit,
  returnableQuantity,
  setInvoiceLines,
  supplierCreditBalance,
  verifyInvoice,
  voidReturn,
} from '@shareat/domain';
import { receiveDelivery } from '../../src/deliveries/receive';
import type { LocationLike } from '../../src/stock-locations/rules';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { seedExpenseCategories } from '../../../db/seed/expense-categories';
import { grantEverydayPositionAccess } from './_fixtures/staff-everyday-access';
import { testItemCode } from './_fixtures/item-code';
import { heldRace } from './_fixtures/held-race';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

/**
 * T-170 — supplier returns: the goods go back, and we hold a credit. Bible row 166.
 *
 * ⭐ Test 1 asserts the case most likely to be implemented as a credit by mistake (§9.1 of the
 * task spec): an UNINVOICED return posts `Dr 2120 / Cr inventory` and creates NO `1240` balance.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(
    `Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`,
  );
}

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

interface Fixture {
  orgId: string;
  storeId: string;
  otherStoreId: string;
  staff: Actor;
  manager: Actor;
  /** A SECOND manager — `verifyInvoice` enforces segregation of duties (the creator of an
   *  invoice cannot also verify it), so any fixture that records then verifies needs two. */
  manager2: Actor;
  locationId: string;
  otherStoreLocationId: string;
  itemId: string;
  supplierId: string;
  otherSupplierId: string;
  fileId: string;
  moneyAccountId: string;
  categoryId: string;
}

function locations(f: Fixture): LocationLike[] {
  return [{ id: f.locationId, role: 'operating', purpose: 'normal', isDefault: true, status: 'active' }];
}

async function fixture(): Promise<Fixture> {
  const [org] = await sql<{ id: string }[]>`
    insert into organizations (name, code) values (${'Org ' + uid('o')}, ${uid('org')}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name, stock_model) values (${orgId}, ${uid('st')}, 'Store A', 'multi_room') returning id`;
  const storeId = store!.id;
  const [otherStore] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name, stock_model) values (${orgId}, ${uid('st2')}, 'Store B', 'multi_room') returning id`;
  const otherStoreId = otherStore!.id;

  const [manager] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Manager') returning id`;
  const [manager2] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Manager Two') returning id`;
  const [staff] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${manager!.id}, ${orgId}, 'manager')`;
  await sql`insert into person_roles (person_id, org_id, role) values (${manager2!.id}, ${orgId}, 'manager')`;
  await sql`insert into person_roles (person_id, org_id, role) values (${staff!.id}, ${orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${manager!.id}, ${storeId})`;
  await sql`insert into person_store_scope (person_id, store_id) values (${manager2!.id}, ${storeId})`;
  await sql`insert into person_store_scope (person_id, store_id) values (${staff!.id}, ${storeId})`;

  const [type] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${orgId}, 'STK', 'Stockroom') returning id`;
  const [loc] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${orgId}, ${storeId}, 'A', 'Room A', ${type!.id}, 'operating', true, ${staff!.id}) returning id`;
  const [otherLoc] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${orgId}, ${otherStoreId}, 'B', 'Room B', ${type!.id}, 'operating', true, ${staff!.id}) returning id`;

  const [item] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by)
    values (${orgId}, ${testItemCode()}, 'Pork Belly', 'raw_material', 'kg', ${staff!.id}) returning id`;

  // T-361: credit needs terms now the domain enforces it (DEF-492) — Acme Meats is the credit
  // payer above; Beta Foods stays cash-on-delivery, no credit expense ever names it.
  const [supplier] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by, credit_terms_days) values (${orgId}, 'Acme Meats', ${staff!.id}, 30) returning id`;
  const [otherSupplier] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${orgId}, 'Beta Foods', ${staff!.id}) returning id`;

  const [file] = await sql<{ id: string }[]>`
    insert into stored_files (org_id, storage_path, content_type, byte_size, checksum, purpose, uploaded_by)
    values (${orgId}, ${'orgs/' + orgId + '/p.jpg'}, 'image/jpeg', 10, 'x', 'receipt_photo', ${staff!.id}) returning id`;

  await seedChartOfAccounts(sql, orgId);
  await seedExpenseCategories(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) select ${orgId}::uuid, d::date, (d + interval '1 month' - interval '1 day')::date, 'open' from generate_series('2025-01-01'::date, greatest('2026-12-01'::date, date_trunc('month', now() at time zone 'Asia/Manila')::date), '1 month') d`;

  const [money] = await sql<{ id: string }[]>`
    select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation limit 1`;
  const [category] = await sql<{ id: string }[]>`
    select id from expense_categories where org_id = ${orgId} and category = 'Cost of Goods Sold — General'`;

  const [staffEmployment] = await sql<{ id: string }[]>`
    insert into employments (org_id, store_id, person_id, staff_code, employment_status, started_on)
    values (${orgId}, ${storeId}, ${staff!.id}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e6)}${Math.floor(Math.random() * 1e6)}`}, 'regular', '2025-01-01')
    returning id
  `;
  await grantEverydayPositionAccess(sql, {
    orgId, storeId, employmentId: staffEmployment!.id, personId: staff!.id, setBy: manager!.id,
  });

  return {
    orgId,
    storeId,
    otherStoreId,
    staff: { personId: staff!.id, orgId },
    manager: { personId: manager!.id, orgId },
    manager2: { personId: manager2!.id, orgId },
    locationId: loc!.id,
    otherStoreLocationId: otherLoc!.id,
    itemId: item!.id,
    supplierId: supplier!.id,
    otherSupplierId: otherSupplier!.id,
    fileId: file!.id,
    moneyAccountId: money!.id,
    categoryId: category!.id,
  };
}

/** Receive one line, kind='supplier', proof supplied — returns the delivery + line + layer ids. */
async function receiveOne(
  f: Fixture,
  qty: string,
  unitCost: string,
  deliveredOn: string,
  supplierId = f.supplierId,
): Promise<{ deliveryId: string; deliveryLineId: string; layerId: string; movementId: string }> {
  const [d] = await sql<{ id: string }[]>`
    insert into deliveries (org_id, store_id, kind, supplier_id, delivered_on, proof_file_id, created_by)
    values (${f.orgId}, ${f.storeId}, 'supplier', ${supplierId}, ${deliveredOn}, ${f.fileId}, ${f.staff.personId}) returning id`;
  const deliveryId = d!.id;

  // ⭐ `receiveDelivery` (T-166) never touches `delivery_lines` at all — it writes only
  // stock_movements, stock_layers and the journal entry. There is no domain function anywhere
  // that creates a delivery_lines row either (grep-verified); the ordered/received document line
  // is drafted separately, at the UI layer, which does not exist yet for this route. Written
  // directly here for that reason.
  const [dl] = await sql<{ id: string }[]>`
    insert into delivery_lines (delivery_id, line_no, item_id, ordered_quantity, received_quantity, purchase_unit, conversion_factor, unit_cost, location_id)
    values (${deliveryId}, '1', ${f.itemId}, ${qty}, ${qty}, 'kg', '1', ${unitCost}, ${f.locationId}) returning id`;

  const result = await asOrg(f.orgId, (tx) =>
    receiveDelivery(tx, {
      orgId: f.orgId,
      storeId: f.storeId,
      deliveryId,
      deliveredOn,
      locations: locations(f),
      receivedBy: f.staff.personId,
      lines: [
        {
          lineId: '1',
          itemId: f.itemId,
          itemKind: 'raw_material',
          receivedQuantity: quantity(qty),
          conversionFactor: '1',
          unitCost,
          locationId: f.locationId,
        },
      ],
    }),
  );
  if (!result.ok) throw new Error(`receiveOne setup failed: ${result.reason}`);

  return {
    deliveryId,
    deliveryLineId: dl!.id,
    layerId: result.layers[0]!.layerId,
    movementId: result.movements[0]!.movementId,
  };
}

/** Marks a layer as invoiced — the real domain path (`linkInvoiceToReceipt`) never touches
 *  `stock_layers` (DEF-124, found while building this test), so this fixture updates the layer
 *  directly, after creating a REAL invoice + line so the FK is genuine. */
async function markInvoiced(f: Fixture, layerId: string, itemId = f.itemId): Promise<void> {
  const inv = await asOrg(f.orgId, (tx) =>
    recordInvoice(tx, f.manager, {
      storeId: f.storeId,
      supplierId: f.supplierId,
      invoiceDate: '2026-01-01',
      totalAmount: '1000.00',
    }),
  );
  await asOrg(f.orgId, (tx) =>
    setInvoiceLines(tx, f.manager, inv.id, [
      { itemId, quantity: '10.000', purchaseUnit: 'kg', conversionFactor: '1', unitPrice: '100.00', lineTotal: '1000.00' },
    ]),
  );
  const [line] = await sql<{ id: string }[]>`select id from supplier_invoice_lines where supplier_invoice_id = ${inv.id}`;
  await sql`update stock_layers set is_provisional = false, invoice_line_id = ${line!.id} where id = ${layerId}`;
}

async function onHand(itemId: string, locationId: string): Promise<string> {
  const [r] = await sql<{ t: string }[]>`
    select coalesce(sum(quantity),0)::text as t from stock_movements where item_id = ${itemId} and location_id = ${locationId}`;
  return r!.t;
}

async function balances(orgId: string): Promise<Record<string, string>> {
  const rows = await sql<{ code: string; net: string }[]>`
    select a.code, (sum(l.debit) - sum(l.credit))::text as net
    from journal_lines l join accounts a on a.id = l.account_id
    where a.org_id = ${orgId} group by a.code`;
  return Object.fromEntries(rows.map((r) => [r.code, r.net]));
}

beforeEach(async () => {
  await sql`
    truncate table supplier_return_lines, supplier_returns, ap_payment_allocations, ap_payments,
      supplier_invoice_lines, supplier_invoices, stock_layer_consumptions, stock_layers,
      stock_movements, delivery_lines, deliveries, stock_locations, location_types,
      journal_lines, journal_entries, fiscal_periods, stored_files, suppliers, accounts,
      person_store_scope, person_roles, person_identities, persons, items, stores, organizations
      restart identity cascade`;
});

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** T-369 S4: the refusal is the SENTENCE now (the domain asks the ledger before the first write); the trigger (migration 0145) stays the backstop (I3). */
const closedSentenceRe = (month: string, doing: string) =>
  new RegExp(`^${month} is closed\\. Stock can't be ${doing} on .+ — a closed month's stock stays as it was, and the closed-month override doesn't change that\\. Use a date in an open month\\.$`);

describe('T-170 — the uninvoiced case: no credit arises', () => {
  it('returning 10 of 30 posts Dr 2120 / Cr 1310 at the relieved FIFO cost, and creates NO 1240 balance', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'damaged',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(res.ok).toBe(true);

    const b = await balances(f.orgId);
    // 2120 is a liability: receipt credited 3000, the return's own Dr 1000 nets it to Cr 2000 —
    // i.e. debit-credit = 1000 - 3000 = -2000.
    expect(b['2120']).toBe('-2000.00');
    expect(b['1310']).toBe('2000.00'); // 30 - 10 = 20 kg remaining at 100 = 2000
    const balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('0.00');
  });
});

describe('T-170 — the invoiced case: a real credit', () => {
  it('returning against an invoiced receipt posts Dr 1240 / Cr 1310 with the supplier as party', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId, layerId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await markInvoiced(f, layerId);

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'wrong item',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(res.ok).toBe(true);

    const balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('1000.00');

    const [line] = await sql<{ party_id: string }[]>`
      select party_id from journal_lines l join accounts a on a.id = l.account_id
      where a.code = '1240' and l.debit = '1000.00'`;
    expect(line!.party_id).toBe(f.supplierId);
  });

  it('⭐ a return spanning BOTH cases (one delivery, two items) posts both legs in ONE entry, and it balances', async () => {
    const f = await fixture();
    const [item2] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, 'Chicken Breast', 'raw_material', 'kg', ${f.staff.personId}) returning id`;

    // ONE delivery, two lines — item A stays uninvoiced, item B's layer is marked invoiced.
    const [d] = await sql<{ id: string }[]>`
      insert into deliveries (org_id, store_id, kind, supplier_id, delivered_on, proof_file_id, created_by)
      values (${f.orgId}, ${f.storeId}, 'supplier', ${f.supplierId}, '2026-01-05', ${f.fileId}, ${f.staff.personId}) returning id`;
    await sql`
      insert into delivery_lines (delivery_id, line_no, item_id, ordered_quantity, received_quantity, purchase_unit, conversion_factor, unit_cost, location_id)
      values (${d!.id}, '1', ${f.itemId}, '10.000', '10.000', 'kg', '1', '100.0000', ${f.locationId}),
             (${d!.id}, '2', ${item2!.id}, '10.000', '10.000', 'kg', '1', '80.0000', ${f.locationId})`;
    const result = await asOrg(f.orgId, (tx) =>
      receiveDelivery(tx, {
        orgId: f.orgId, storeId: f.storeId, deliveryId: d!.id, deliveredOn: '2026-01-05',
        locations: locations(f), receivedBy: f.staff.personId,
        lines: [
          { lineId: '1', itemId: f.itemId, itemKind: 'raw_material', receivedQuantity: quantity('10.000'), conversionFactor: '1', unitCost: '100.0000', locationId: f.locationId },
          { lineId: '2', itemId: item2!.id, itemKind: 'raw_material', receivedQuantity: quantity('10.000'), conversionFactor: '1', unitCost: '80.0000', locationId: f.locationId },
        ],
      }),
    );
    if (!result.ok) throw new Error('setup failed');
    const layerByLine = new Map(result.layers.map((l) => [l.lineId, l.layerId]));
    await markInvoiced(f, layerByLine.get('2')!, item2!.id);
    const [dl1, dl2] = await sql<{ id: string; item_id: string }[]>`
      select id, item_id from delivery_lines where delivery_id = ${d!.id} order by line_no`;

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: d!.id,
        returnedOn: '2026-01-06', reason: 'mixed batch',
        lines: [
          { itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('5.000'), deliveryLineId: dl1!.id },
          { itemId: item2!.id, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('4.000'), deliveryLineId: dl2!.id },
        ],
        actor: f.staff,
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 5kg @ 100 = 500 uninvoiced (Dr 2120), 4kg @ 80 = 320 invoiced (Dr 1240) — ONE entry, both legs.
    const [entry] = await sql<{ n: string }[]>`
      select count(distinct l.entry_id)::text as n from journal_lines l join accounts a on a.id = l.account_id
      where a.code in ('2120','1240') and l.debit in ('500.00', '320.00')`;
    expect(entry!.n).toBe('1');

    const [ret] = await sql<{ credit_basis: string }[]>`select credit_basis from supplier_returns where id = ${res.returnId}`;
    expect(ret!.credit_basis).toBe('mixed');

    const [tb] = await sql<{ net: string }[]>`
      select (sum(debit) - sum(credit))::text as net from journal_lines l join accounts a on a.id = l.account_id where a.org_id = ${f.orgId}`;
    expect(tb!.net).toBe('0.00');
  });
});

describe('T-170 — the caps and the no-override guard', () => {
  it('returning 31 of 30 is refused', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'over-return',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('31.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(res.ok).toBe(false);
  });

  it('⭐ returning more than ON-HAND is refused for a MANAGER too — the no-override rule is the point', async () => {
    const f = await fixture();
    // Untraceable (no delivery link) so invariant 2's cap does not apply at all — this isolates
    // invariant 3's on-hand check from invariant 2's received-quantity cap, which a traceable
    // return could not do cleanly (a delivery's cap and its own on-hand move together).
    await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    expect(await onHand(f.itemId, f.locationId)).toBe('10.000');

    // T-597 DEF-888: a shortfall is THROWN now (it used to be returned, and a multi-line caller committed the earlier lines).
    await expect(
      asOrg(f.orgId, (tx) =>
        recordReturn(tx, {
          storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
          returnedOn: '2026-01-06', reason: 'more than is on the shelf',
          lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('11.000'), deliveryLineId: null }],
          actor: f.manager,
        }),
      ),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^recordReturn: /), userMessage: expect.any(String) });
    expect(await onHand(f.itemId, f.locationId)).toBe('10.000');
  });
});

describe('T-597 DEF-888 - a multi-line return that fails on a later line writes nothing', () => {
  it('line 1 has stock, line 2 has none: the call throws, line 1 on-hand is unchanged, no supplier_returns row', async () => {
    const f = await fixture();
    await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const [item2] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, 'Chicken Breast', 'raw_material', 'kg', ${f.staff.personId}) returning id`;
    await expect(
      asOrg(f.orgId, (tx) =>
        recordReturn(tx, {
          storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
          returnedOn: '2026-01-06', reason: 'two lines',
          lines: [
            { itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('3.000'), deliveryLineId: null },
            { itemId: item2!.id, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('1.000'), deliveryLineId: null },
          ],
          actor: f.manager,
        }),
      ),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^recordReturn: /) });
    expect(await onHand(f.itemId, f.locationId)).toBe('10.000');
    const [n] = await sql<{ n: string }[]>`select count(*)::text n from supplier_returns where org_id = ${f.orgId}`;
    expect(n!.n).toBe('0');
  });
});

describe('T-170 — the relieved cost, not the delivery cost', () => {
  it('⭐ returning after part of the lot was consumed relieves the REMAINING layers at their cost', async () => {
    const f = await fixture();
    // Two receipts at different costs so FIFO has something to choose between.
    const first = await receiveOne(f, '10.000', '100.0000', '2026-01-01');
    await receiveOne(f, '10.000', '120.0000', '2026-01-05');

    // Consume 8 of the cheap layer via a usage-shaped raw movement isn't available here without
    // T-168's module; instead return against the SECOND (₱120) delivery after the first is
    // exhausted by a large earlier return, proving the return takes what is ACTUALLY there.
    const drain = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: first.deliveryId,
        returnedOn: '2026-01-02', reason: 'drain the cheap layer',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId: first.deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(drain.ok).toBe(true);

    // Now on-hand is entirely the ₱120 layer. A further return (untraceable, so it just takes
    // whatever FIFO gives it) must cost ₱120/kg, not the ₱100 the FIRST delivery would suggest.
    const second = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
        returnedOn: '2026-01-06', reason: 'from the remaining lot',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('5.000'), deliveryLineId: null }],
        actor: f.staff,
      }),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const [line] = await sql<{ unit_cost: string }[]>`
      select unit_cost from supplier_return_lines where return_id = ${second.returnId}`;
    expect(line!.unit_cost).toBe('120.0000');
  });
});

describe('T-170 — the credit is spendable', () => {
  async function invoicedReturnCredit(f: Fixture, amount: string): Promise<void> {
    const { deliveryId, deliveryLineId, layerId } = await receiveOne(f, '30.000', amount, '2026-01-05');
    await markInvoiced(f, layerId);
    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'credit setup',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    if (!res.ok) throw new Error(`invoicedReturnCredit setup failed: ${res.reason}`);
  }

  it('⭐ allocating the credit against a later invoice posts Dr 2110 / Cr 1240, and the balance is zero after', async () => {
    const f = await fixture();
    await invoicedReturnCredit(f, '100.0000'); // 10kg * 100 = 1000.00 credit

    const inv = await asOrg(f.orgId, (tx) =>
      recordInvoice(tx, f.manager, { storeId: f.storeId, supplierId: f.supplierId, invoiceDate: '2026-02-01', totalAmount: '1000.00', receiptFileId: f.fileId }),
    );
    await asOrg(f.orgId, (tx) =>
      setInvoiceLines(tx, f.manager, inv.id, [
        { itemId: f.itemId, quantity: '10.000', purchaseUnit: 'kg', conversionFactor: '1', unitPrice: '100.00', lineTotal: '1000.00' },
      ]),
    );
    await asOrg(f.orgId, (tx) => verifyInvoice(tx, f.manager2, inv.id, { supplier: true, invoice: true, items: true, price: true }));
    const expense = await asOrg(f.orgId, (tx) =>
      recordExpenseForInvoice(tx, f.manager, { requireItemised: false /* legacy fixture: lineless invoice */,
        storeId: f.storeId, supplierId: f.supplierId, supplierInvoiceId: inv.id,
        categoryId: f.categoryId, particulars: 'Stock purchase',
        payments: [{ method: 'credit', amount: '1000.00' }],
      }),
    );
    const expenseRow = { id: expense.expenseId };

    const paid = await asOrg(f.orgId, (tx) =>
      recordPayment(tx, f.manager, { requestId: crypto.randomUUID(),
        storeId: f.storeId, supplierId: f.supplierId, businessDate: '2026-02-02',
        amount: '1000.00', moneyAccountId: f.moneyAccountId, creditApplied: '1000.00',
        allocations: [{ expenseId: expenseRow!.id, amountApplied: '1000.00' }],
      }),
    );
    expect(paid.entryId).toBeTruthy();

    const balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('0.00');

    const b = await balances(f.orgId);
    expect(b['1240']).toBe('0.00');
  });

  it('allocating more credit than the balance is refused', async () => {
    const f = await fixture();
    await invoicedReturnCredit(f, '50.0000'); // 500.00 credit

    const inv = await asOrg(f.orgId, (tx) =>
      recordInvoice(tx, f.manager, { storeId: f.storeId, supplierId: f.supplierId, invoiceDate: '2026-02-01', totalAmount: '1000.00', receiptFileId: f.fileId }),
    );
    await asOrg(f.orgId, (tx) =>
      setInvoiceLines(tx, f.manager, inv.id, [
        { itemId: f.itemId, quantity: '10.000', purchaseUnit: 'kg', conversionFactor: '1', unitPrice: '100.00', lineTotal: '1000.00' },
      ]),
    );
    await asOrg(f.orgId, (tx) => verifyInvoice(tx, f.manager2, inv.id, { supplier: true, invoice: true, items: true, price: true }));
    const expense = await asOrg(f.orgId, (tx) =>
      recordExpenseForInvoice(tx, f.manager, { requireItemised: false /* legacy fixture: lineless invoice */,
        storeId: f.storeId, supplierId: f.supplierId, supplierInvoiceId: inv.id,
        categoryId: f.categoryId, particulars: 'Stock purchase',
        payments: [{ method: 'credit', amount: '1000.00' }],
      }),
    );
    const expenseRow = { id: expense.expenseId };

    await expect(
      asOrg(f.orgId, (tx) =>
        recordPayment(tx, f.manager, { requestId: crypto.randomUUID(),
          storeId: f.storeId, supplierId: f.supplierId, businessDate: '2026-02-02',
          amount: '1000.00', moneyAccountId: f.moneyAccountId, creditApplied: '600.00',
          allocations: [{ expenseId: expenseRow!.id, amountApplied: '1000.00' }],
        }),
      ),
    ).rejects.toThrow(/does not fit/);
  });

  it('T-597 DEF-888: a refund into the other store account or a retired account is refused; 1240 is unchanged', async () => {
    const f = await fixture();
    await invoicedReturnCredit(f, '100.0000'); // 1000.00 credit
    const [other] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${f.otherStoreId} and instrument = 'cash' limit 1`;
    const refund = (moneyAccountId: string) =>
      asOrg(f.orgId, (tx) =>
        refundSupplierCredit(tx, { requestId: crypto.randomUUID(), storeId: f.storeId, supplierId: f.supplierId, moneyAccountId, amount: '1000.00', businessDate: '2026-02-02', actor: f.manager }),
      );

    const cross = await refund(other!.id);
    expect(cross).toEqual({ ok: false, reason: "That money account belongs to another store. Choose one of this store's accounts for the refund." });

    await sql`update money_accounts set is_active = false where id = ${f.moneyAccountId}`;
    const retired = await refund(f.moneyAccountId);
    expect(retired.ok).toBe(false);
    if (!retired.ok) expect(retired.reason).toMatch(/^".+" is retired and cannot receive the refund\. Choose another account\.$/);
    expect(await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId))).toBe('1000.00');
  });

  it('T-613 DEF-933: a refund into a staff cash float is refused by the domain itself; 1240 is unchanged', async () => {
    const f = await fixture();
    await invoicedReturnCredit(f, '100.0000'); // 1000.00 credit
    const [float] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${f.storeId} and gl_account_code = '1120' limit 1`;
    expect(float).toBeDefined();
    const res = await asOrg(f.orgId, (tx) =>
      refundSupplierCredit(tx, { requestId: crypto.randomUUID(), storeId: f.storeId, supplierId: f.supplierId, moneyAccountId: float!.id, amount: '1000.00', businessDate: '2026-02-02', actor: f.manager }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/staff cash float/);
    expect(await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId))).toBe('1000.00');
  });

  it('a cash refund draws 1240 to zero', async () => {
    const f = await fixture();
    await invoicedReturnCredit(f, '100.0000'); // 1000.00 credit

    const res = await asOrg(f.orgId, (tx) =>
      refundSupplierCredit(tx, { requestId: crypto.randomUUID(),
        storeId: f.storeId, supplierId: f.supplierId,
        moneyAccountId: f.moneyAccountId, amount: '1000.00', businessDate: '2026-02-02', actor: f.manager,
      }),
    );
    expect(res.ok).toBe(true);

    const balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('0.00');
  });
});

describe('T-170 — void reverses everything, together', () => {
  it('void reverses stock, the credit, and the entry; the trial balance ties', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId, layerId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await markInvoiced(f, layerId);

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'to void',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    if (!res.ok) throw new Error('setup failed');

    expect(await onHand(f.itemId, f.locationId)).toBe('20.000');
    let balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('1000.00');

    const voided = await asOrg(f.orgId, (tx) => voidReturn(tx, f.manager, res.returnId, 'wrong call'));
    expect(voided.ok).toBe(true);

    expect(await onHand(f.itemId, f.locationId)).toBe('30.000');
    balance = await asOrg(f.orgId, (tx) => supplierCreditBalance(tx, f.orgId, f.supplierId));
    expect(balance).toBe('0.00');

    const [tb] = await sql<{ net: string }[]>`
      select (sum(debit) - sum(credit))::text as net from journal_lines l join accounts a on a.id = l.account_id where a.org_id = ${f.orgId}`;
    expect(tb!.net).toBe('0.00');
  });

  it('⭐ void after the credit was allocated is refused, naming the allocation', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId, layerId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await markInvoiced(f, layerId);

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'to spend then void',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    if (!res.ok) throw new Error('setup failed');

    // Spend HALF the credit via a refund, leaving less than this return contributed.
    await asOrg(f.orgId, (tx) =>
      refundSupplierCredit(tx, { requestId: crypto.randomUUID(),
        storeId: f.storeId, supplierId: f.supplierId,
        moneyAccountId: f.moneyAccountId, amount: '600.00', businessDate: '2026-01-07', actor: f.manager,
      }),
    );

    const voided = await asOrg(f.orgId, (tx) => voidReturn(tx, f.manager, res.returnId, 'too late'));
    expect(voided.ok).toBe(false);
    if (voided.ok) return;
    expect(voided.reason).toContain('spent');
  });
});

describe('T-170 — the period lock and the exit gate', () => {
  it('a return into a closed period is refused', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await sql`update fiscal_periods set status = 'closed' where org_id = ${f.orgId}`;

    const counts = async () => {
      const [m] = await sql<{ c: string }[]>`select count(*)::text as c from stock_movements where org_id = ${f.orgId}`;
      const [e] = await sql<{ c: string }[]>`select count(*)::text as c from journal_entries where org_id = ${f.orgId}`;
      return { movements: m!.c, entries: e!.c };
    };
    const before = await counts();
    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'closed period',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('5.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(res.ok, 'a return into a closed month was recorded').toBe(false);
    if (!res.ok) expect(res.reason).toMatch(closedSentenceRe('January 2026', 'returned'));
    expect(await counts(), 'a refused return left movements or entries behind').toEqual(before);

    // I3 (the backstop): a RAW movement dated in the closed period is still refused by the database trigger.
    await expect(
      sql`insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
          values (${f.orgId}, ${f.storeId}, ${f.locationId}, ${f.itemId}, '2026-01-06T04:00:00Z', -1, 'return_out', 'supplier_return', ${crypto.randomUUID()}, ${f.staff.personId})`,
    ).rejects.toThrow(/closed period/i);
  });

  it('a return naming a different supplier than the linked delivery is refused', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.otherSupplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'wrong supplier',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('5.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(res.ok).toBe(false);
  });

  it('⭐ after every path, Σ 1310+1320+1330 = Σ open-layer value — the Phase 3 exit gate', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'gate check',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );

    const [gate] = await sql<{ book: string; layers: string }[]>`
      select
        (select coalesce(sum(l.debit) - sum(l.credit), 0)::text from journal_lines l join accounts a on a.id = l.account_id
          where a.org_id = ${f.orgId} and a.code in ('1310','1320','1330')) as book,
        (select coalesce(round(sum(remaining_quantity * unit_cost), 2), 0)::text from stock_layers where remaining_quantity > 0) as layers`;
    expect(gate!.book).toBe(gate!.layers);
  });

  it('a return naming a location from another store is refused', async () => {
    const f = await fixture();
    const { deliveryId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'cross-store',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.otherStoreLocationId, quantity: quantity('5.000'), deliveryLineId: null }],
        actor: f.manager,
      }),
    );
    expect(res.ok).toBe(false);
  });
});

describe('T-170 — returnableQuantity', () => {
  it('reflects received minus already-returned', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    expect(await asOrg(f.orgId, (tx) => returnableQuantity(tx, deliveryLineId))).toBe('30.000');

    await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'partial',
        lines: [{ itemId: f.itemId, itemKind: 'raw_material', locationId: f.locationId, quantity: quantity('10.000'), deliveryLineId }],
        actor: f.staff,
      }),
    );
    expect(await asOrg(f.orgId, (tx) => returnableQuantity(tx, deliveryLineId))).toBe('20.000');
  });
});

/**
 * T-231 slice 1 / DEF-210 — the organisation is the ACTOR's, never the caller's.
 *
 * ⭐ **These run under `systemTransaction()`, deliberately re-arming an explicit bypass, not
 * `asOrg`.** Production (`apps/erp/src/app/inventory/returns/actions.ts:32`) DOES call these
 * through `withOrgPrincipal(actor.orgId, …)` today — RLS is a real backstop here, not bypassed.
 * These tests deliberately remove that backstop anyway, to prove the APPLICATION layer alone
 * (never trusting a caller-supplied orgId) refuses the cross-org write on its own — bible §15.11,
 * no layer may be the only one for a given risk.
 *
 * ⚠️ **This comment used to say the opposite** — that production opened these with no principal at
 * all, so a plain `transaction()` merely matched what the app already did. That was true once;
 * `withOrgPrincipal` was added since (DEF-175's shape: a comment describing a prior state as if it
 * were current — caught 2026-09-11 while measuring DEF-218). The claim below survived that change
 * of premise; it was not written under it.
 *
 * ⚠️ **The victim org is seeded with real books**, because that is the live case: Padre Garcia is
 * a going concern with a chart of accounts and an open period. An unseeded victim makes the attack
 * fail with *"no fiscal period covers…"*, which looks like a guard and is only a missing fixture.
 */
describe('T-231 / DEF-210 — a supplier return is stamped with the actor’s org', () => {
  /** A second organisation with books of its own — the franchise next door. */
  async function victimOrg(): Promise<string> {
    const [org] = await sql<{ id: string }[]>`
      insert into organizations (name, code) values (${'Victim ' + uid('v')}, ${uid('vic')}) returning id`;
    await seedChartOfAccounts(sql, org!.id);
    await seedExpenseCategories(sql, org!.id);
    await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status)
              select ${org!.id}::uuid, d::date, (d + interval '1 month' - interval '1 day')::date, 'open' from generate_series('2025-01-01'::date, greatest('2026-12-01'::date, date_trunc('month', now() at time zone 'Asia/Manila')::date), '1 month') d`;
    return org!.id;
  }

  it('recordReturn ignores a caller-supplied organisation', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.00', '2026-01-05');
    const victimOrgId = await victimOrg();

    const res = await systemTransaction((tx) =>
      recordReturn(tx, {
        // @ts-expect-error T-231/DEF-210 — the field is GONE. Supplying another org's id
        // must not compile; if someone re-adds it this directive goes unused and the build fails.
        orgId: victimOrgId,
        storeId: f.storeId, // the actor's OWN store, so authorize() axis 2 passes
        supplierId: f.supplierId,
        deliveryId,
        returnedOn: '2026-01-06',
        reason: 'damaged',
        lines: [
          {
            itemId: f.itemId,
            itemKind: 'raw_material',
            locationId: f.locationId,
            quantity: quantity('10.000'),
            deliveryLineId,
          },
        ],
        actor: f.staff,
      }),
    );
    expect(res.ok, res.ok ? '' : `recordReturn refused: ${res.reason}`).toBe(true);
    if (!res.ok) return;

    const [row] = await sql<{ org_id: string }[]>`
      select org_id from supplier_returns where id = ${res.returnId}`;
    expect(row!.org_id, 'the return landed in the org the CALLER named, not the actor’s').toBe(f.orgId);

    const [entry] = await sql<{ org_id: string }[]>`
      select e.org_id from journal_entries e
      join supplier_returns r on r.journal_entry_id = e.id where r.id = ${res.returnId}`;
    expect(entry?.org_id, 'the posting landed in another organisation’s books').toBe(f.orgId);
  });

  it('refundSupplierCredit reads the credit from the actor’s books, not a supplied org’s', async () => {
    const f = await fixture();
    // A real 1000.00 supplier credit in the ACTOR's books. `invoicedReturnCredit` is scoped to
    // another describe, so the three steps are inlined: an UNINVOICED return posts no credit at
    // all (Dr 2120 / Cr inventory), and a refund with nothing to draw down proves nothing.
    const { deliveryId, deliveryLineId, layerId } = await receiveOne(f, '30.000', '100.0000', '2026-01-05');
    await markInvoiced(f, layerId);
    await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId,
        supplierId: f.supplierId,
        deliveryId,
        returnedOn: '2026-01-06',
        reason: 'wrong item',
        lines: [
          {
            itemId: f.itemId,
            itemKind: 'raw_material',
            locationId: f.locationId,
            quantity: quantity('10.000'),
            deliveryLineId,
          },
        ],
        actor: f.staff,
      }),
    );
    const victimOrgId = await victimOrg();

    // ⭐ Pre-fix this was refused — `advancesPositionOf(tx, input.orgId, …)` looked in the VICTIM's
    // books, found nothing, and reported "only 0.00 of credit is available". That refusal was the
    // cross-org READ made visible: the function was asking the wrong organisation's ledger.
    const res = await systemTransaction((tx) =>
      refundSupplierCredit(tx, { requestId: crypto.randomUUID(),
        // @ts-expect-error T-231/DEF-210 — the field is GONE. Supplying another org's id
        // must not compile; if someone re-adds it this directive goes unused and the build fails.
        orgId: victimOrgId,
        storeId: f.storeId,
        supplierId: f.supplierId,
        moneyAccountId: f.moneyAccountId,
        amount: '250.00',
        businessDate: '2026-02-02',
        actor: f.manager, // `apply_supplier_credit` is manager-and-up
      }),
    );
    expect(res.ok, res.ok ? '' : `refund refused — it read the wrong org’s ledger: ${res.reason}`).toBe(true);
    if (!res.ok) return;

    const [entry] = await sql<{ org_id: string }[]>`
      select org_id from journal_entries where id = ${res.entryId}`;
    expect(entry!.org_id, 'the refund posted into another organisation’s books').toBe(f.orgId);
  });
});

// ---------------------------------------------------------------------------------------------
// T-574 (DEF-838, DEF-857) — the cap is serialised per delivery line, and a return stays at the delivery's own store.
// ---------------------------------------------------------------------------------------------
describe('T-574 — the returnable cap holds under concurrency and across stores', () => {
  const line = (f: Fixture, deliveryLineId: string, qty: string) => ({
    itemId: f.itemId, itemKind: 'raw_material' as const, locationId: f.locationId, quantity: quantity(qty), deliveryLineId,
  });

  it('⭐ two returns of 8 against one line that received 10 → exactly one succeeds, stock moves once', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    // Plenty of OTHER stock of the same item in the same room, so on-hand never refuses: only the line cap can.
    await receiveOne(f, '30.000', '100.0000', '2026-01-04');
    const ret = (tx: Tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'damaged', lines: [line(f, deliveryLineId, '8.000')], actor: f.staff,
      });

    // A does its whole return and HOLDS its transaction open; B starts meanwhile. Unlocked, B reads the still-committed
    // "0 returned" and passes the cap. Locked, B queues behind A, then reads A's committed 8 and is refused.
    const results = await heldRace(asOrg, f.orgId, ret, ret);
    expect(results.filter((r) => r.ok), JSON.stringify(results)).toHaveLength(1);
    const refused = results.find((r) => !r.ok);
    expect(refused && !refused.ok && refused.reason).toMatch(/only 2\.000 is still returnable/);
    const [cnt] = await sql<{ n: string }[]>`select count(*)::text as n from supplier_return_lines`;
    expect(cnt!.n).toBe('1');
    expect(await onHand(f.itemId, f.locationId)).toBe('32.000');
  });

  it('⭐ a return at store B citing store A\'s delivery line is refused in words, and nothing is posted', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05'); // received at Store A
    await sql`insert into person_store_scope (person_id, store_id) values (${f.manager.personId}, ${f.otherStoreId})`;
    await receiveOne({ ...f, storeId: f.otherStoreId, locationId: f.otherStoreLocationId }, '10.000', '100.0000', '2026-01-04'); // stock at B so on-hand cannot be the refusal

    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.otherStoreId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'wrong store',
        lines: [{ ...line(f, deliveryLineId, '5.000'), locationId: f.otherStoreLocationId }],
        actor: f.manager,
      }),
    );
    expect(res).toEqual({ ok: false, reason: 'That delivery was received at Store A, not Store B.' });

    // Same hole through the line alone (no delivery named on the return).
    const viaLine = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.otherStoreId, supplierId: f.supplierId, deliveryId: null,
        returnedOn: '2026-01-06', reason: 'wrong store',
        lines: [{ ...line(f, deliveryLineId, '5.000'), locationId: f.otherStoreLocationId }],
        actor: f.manager,
      }),
    );
    expect(viaLine).toEqual({ ok: false, reason: 'That delivery was received at Store A, not Store B.' });

    const [cnt] = await sql<{ n: string }[]>`select count(*)::text as n from supplier_returns`;
    expect(cnt!.n).toBe('0');
    expect(await onHand(f.itemId, f.otherStoreLocationId)).toBe('10.000');
  });

  it('two multi-line returns naming the same two lines in OPPOSITE order all complete, cap respected', async () => {
    const f = await fixture();
    const [item2] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, 'Chicken', 'raw_material', 'kg', ${f.staff.personId}) returning id`;
    const f2 = { ...f, itemId: item2!.id };
    const d1 = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const d2 = await receiveOne(f2, '10.000', '100.0000', '2026-01-05');
    const both = (first: 1 | 2) => (tx: Tx) => {
      const l1 = line(f, d1.deliveryLineId, '2.000');
      const l2 = line(f2, d2.deliveryLineId, '2.000');
      return recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
        returnedOn: '2026-01-06', reason: 'damaged', lines: first === 1 ? [l1, l2] : [l2, l1], actor: f.staff,
      });
    };
    const results = await Promise.all([both(1), both(2), both(1), both(2)].map((op) => asOrg(f.orgId, op)));
    expect(results.map((r) => (r.ok ? 'ok' : r.reason))).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(await asOrg(f.orgId, (tx) => returnableQuantity(tx, d1.deliveryLineId))).toBe('2.000');
  });

  it('⭐ lock ORDER: a return waiting on one line holds no other line lock (sorted ids) - removing .sort() turns this red', async () => {
    const f = await fixture();
    const [item2] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, 'Chicken', 'raw_material', 'kg', ${f.staff.personId}) returning id`;
    const f2 = { ...f, itemId: item2!.id };
    const d1 = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const d2 = await receiveOne(f2, '10.000', '100.0000', '2026-01-05');
    const byId = new Map([
      [d1.deliveryLineId, line(f, d1.deliveryLineId, '2.000')],
      [d2.deliveryLineId, line(f2, d2.deliveryLineId, '2.000')],
    ]);
    const [first, second] = [d1.deliveryLineId, d2.deliveryLineId].sort() as [string, string];

    // A bystander holds the SORTED-FIRST line. A return naming [second, first] must queue on `first` holding nothing:
    // unsorted, it would already hold `second` while it waits - the half of a deadlock.
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const holder = asOrg(f.orgId, async (tx) => {
      await advisoryLocksRepo.lockDeliveryLine(tx, first);
      held.resolve();
      await release.promise;
    });
    holder.catch(() => held.resolve());
    const pid = Promise.withResolvers<number>();
    let heldByWaiter = -1;
    let waiter: Promise<Awaited<ReturnType<typeof recordReturn>>> | undefined;
    try {
      await held.promise;
      waiter = asOrg(f.orgId, async (tx) => {
        const rows = await tx.execute(dsql`select pg_backend_pid() as pid`);
        pid.resolve(Number((rows as unknown as { pid: number }[])[0]!.pid));
        return recordReturn(tx, {
          storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
          returnedOn: '2026-01-06', reason: 'damaged', lines: [byId.get(second)!, byId.get(first)!], actor: f.staff,
        });
      });
      waiter.catch(() => undefined);
      const waiterPid = await pid.promise;
      const deadline = Date.now() + 15_000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        const [w] = await sql<{ n: string }[]>`
          select count(*)::text as n from pg_stat_activity where pid = ${waiterPid} and wait_event_type = 'Lock' and wait_event = 'advisory'`;
        waiting = w!.n === '1';
        if (!waiting) await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting, 'the return never parked on the held line lock').toBe(true);
      const [h] = await sql<{ n: string }[]>`
        select count(*)::text as n from pg_locks where locktype = 'advisory' and granted and pid = ${waiterPid} and classid = 574001`;
      heldByWaiter = Number(h!.n);
    } finally {
      release.resolve();
    }
    await holder;
    expect(heldByWaiter, 'a waiting return already held another line lock').toBe(0);
    const res = await waiter!;
    expect(res.ok, JSON.stringify(res)).toBe(true);
  });

  it('⭐ a void and a new return on one line serialise: the return queues behind the void, then uses the freed quantity', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    await receiveOne(f, '30.000', '100.0000', '2026-01-04');
    const ret = (tx: Tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId,
        returnedOn: '2026-01-06', reason: 'damaged', lines: [line(f, deliveryLineId, '8.000')], actor: f.staff,
      });
    const first = await asOrg(f.orgId, ret);
    if (!first.ok) throw new Error(`setup return refused: ${first.reason}`);

    // A voids that return and HOLDS. Unlocked, B reads the still-posted 8 and is refused ("only 2.000"). Locked, B waits for the
    // void to commit and then sees all 10 returnable.
    const [voided, second] = await heldRace(asOrg, f.orgId, (tx) => voidReturn(tx, f.manager, first.returnId, 'wrong goods'), ret);
    expect(voided).toEqual({ ok: true });
    expect(second.ok, JSON.stringify(second)).toBe(true);
  });

  // T-574 audit: one request may name the SAME delivery line from two rooms. The cap must hold on the SUM, not per request line.
  describe('one request, same delivery line in two rooms', () => {
    async function twoRooms() {
      const f = await fixture();
      const [type] = await sql<{ id: string }[]>`select id from location_types where org_id = ${f.orgId} limit 1`;
      const [room2] = await sql<{ id: string }[]>`
        insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
        values (${f.orgId}, ${f.storeId}, 'A2', 'Room A2', ${type!.id}, 'operating', false, ${f.staff.personId}) returning id`;
      const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
      // Plenty of OTHER stock in BOTH rooms, so on-hand never refuses: only the line cap can.
      await receiveOne(f, '30.000', '100.0000', '2026-01-04');
      await receiveOne({ ...f, locationId: room2!.id }, '30.000', '100.0000', '2026-01-04');
      const ret = (lines: [string, string][]) => asOrg(f.orgId, (tx) =>
        recordReturn(tx, {
          storeId: f.storeId, supplierId: f.supplierId, deliveryId,
          returnedOn: '2026-01-06', reason: 'damaged', actor: f.staff,
          lines: lines.map(([locationId, qty]) => ({
            itemId: f.itemId, itemKind: 'raw_material' as const, locationId, quantity: quantity(qty), deliveryLineId,
          })),
        }),
      );
      return { f, room2: room2!.id, deliveryLineId, ret };
    }

    it('⭐ 6 + 6 against 10 received is refused with the cap error, and nothing is posted', async () => {
      const { f, room2, ret } = await twoRooms();
      const res = await ret([[f.locationId, '6.000'], [room2, '6.000']]);
      expect(res.ok ? 'posted 12' : res.reason).toMatch(/only 10\.000 is still returnable/);
      const [cnt] = await sql<{ n: string }[]>`select count(*)::text as n from supplier_return_lines`;
      expect(cnt!.n).toBe('0');
    });

    it('4 + 6 against 10 received is allowed (exactly the cap)', async () => {
      const { f, room2, deliveryLineId, ret } = await twoRooms();
      const res = await ret([[f.locationId, '4.000'], [room2, '6.000']]);
      expect(res.ok, JSON.stringify(res)).toBe(true);
      expect(await asOrg(f.orgId, (tx) => returnableQuantity(tx, deliveryLineId))).toBe('0.000');
    });

    it('3 already returned, then 4 + 4 in one request is refused (only 7 left)', async () => {
      const { f, room2, deliveryLineId, ret } = await twoRooms();
      expect((await ret([[f.locationId, '3.000']])).ok).toBe(true);
      const res = await ret([[f.locationId, '4.000'], [room2, '4.000']]);
      expect(res.ok ? 'posted 8' : res.reason).toMatch(/only 7\.000 is still returnable/);
      expect(await asOrg(f.orgId, (tx) => returnableQuantity(tx, deliveryLineId))).toBe('7.000');
    });
  });

  it('a line from ANOTHER supplier\'s delivery at the same store is refused in words, and nothing is posted', async () => {
    const f = await fixture();
    const mine = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const theirs = await receiveOne(f, '10.000', '100.0000', '2026-01-05', f.otherSupplierId);

    // Named delivery is the caller's own, but the cited line sits on the other supplier's delivery.
    const wrongDelivery = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: mine.deliveryId,
        returnedOn: '2026-01-06', reason: 'x', lines: [line(f, theirs.deliveryLineId, '2.000')], actor: f.staff,
      }),
    );
    expect(wrongDelivery).toEqual({ ok: false, reason: 'That item is on a different delivery than the one this return names.' });

    // No delivery named: the line's own delivery still has to be this supplier's.
    const viaLine = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, {
        storeId: f.storeId, supplierId: f.supplierId, deliveryId: null,
        returnedOn: '2026-01-06', reason: 'x', lines: [line(f, theirs.deliveryLineId, '2.000')], actor: f.staff,
      }),
    );
    expect(viaLine).toEqual({ ok: false, reason: "That item came from Beta Foods's delivery, not Acme Meats's." });

    const [cnt] = await sql<{ n: string }[]>`select count(*)::text as n from supplier_returns`;
    expect(cnt!.n).toBe('0');
    expect(await onHand(f.itemId, f.locationId)).toBe('20.000');
  });
});

// ---------------------------------------------------------------------------------------------
// T-598 S5 — DEF-561 (one already-voided sentence), DEF-562 (no existence oracle), DEF-608 (a line is named by its item)
// ---------------------------------------------------------------------------------------------
describe('T-598 S5 — void wording, existence oracle, item names', () => {
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  type Refusal = Error & { userMessage?: string };
  const rejection = (p: Promise<unknown>) =>
    p.then(
      () => { throw new Error('expected a refusal, but the call resolved'); },
      (e: unknown) => e as Refusal,
    );
  const line = (f: Fixture, deliveryLineId: string, qty: string, itemId = f.itemId) => ({
    itemId, itemKind: 'raw_material' as const, locationId: f.locationId, quantity: quantity(qty), deliveryLineId,
  });
  async function oneReturn(f: Fixture) {
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const res = await asOrg(f.orgId, (tx) =>
      recordReturn(tx, { storeId: f.storeId, supplierId: f.supplierId, deliveryId, returnedOn: '2026-01-06', reason: 'damaged', lines: [line(f, deliveryLineId, '2.000')], actor: f.staff }),
    );
    if (!res.ok) throw new Error(`fixture: ${res.reason}`);
    return { deliveryId, deliveryLineId, returnId: res.returnId };
  }

  it('DEF-562: a missing return and one at another store refuse with ONE sentence, no id; the in-scope manager still voids', async () => {
    const f = await fixture();
    const { returnId } = await oneReturn(f);
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Outsider') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'manager')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.otherStoreId})`;
    const outsider: Actor = { personId: p!.id, orgId: f.orgId };
    const fakeId = '0190a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';

    const real = await rejection(asOrg(f.orgId, (tx) => voidReturn(tx, outsider, returnId, 'nope')));
    const fake = await rejection(asOrg(f.orgId, (tx) => voidReturn(tx, outsider, fakeId, 'nope')));
    expect(real.userMessage, real.message).toBeTruthy();
    expect(fake.userMessage, fake.message).toBe(real.userMessage);
    for (const e of [real, fake]) {
      expect(e.userMessage ?? '').not.toMatch(UUID_RE);
      expect(e.userMessage ?? '').not.toContain(returnId);
    }
    expect((await asOrg(f.orgId, (tx) => voidReturn(tx, f.manager, returnId, 'wrong call'))).ok).toBe(true);
  });

  it('DEF-561: the second void of a return reads the one shared sentence (the customer-return void says the same)', async () => {
    const f = await fixture();
    const { returnId } = await oneReturn(f);
    await asOrg(f.orgId, (tx) => voidReturn(tx, f.manager, returnId, 'first'));
    const again = await asOrg(f.orgId, (tx) => voidReturn(tx, f.manager, returnId, 'second'));
    expect(again).toEqual({ ok: false, reason: 'This return has already been voided.' });
  });

  it('DEF-608: a refusal on a delivery line names the item, never the line id', async () => {
    const f = await fixture();
    const { deliveryId, deliveryLineId } = await receiveOne(f, '10.000', '100.0000', '2026-01-05');
    const [other] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, 'Soy Sauce', 'raw_material', 'kg', ${f.staff.personId}) returning id`;
    const ret = (lines: ReturnType<typeof line>[]) => asOrg(f.orgId, (tx) =>
      recordReturn(tx, { storeId: f.storeId, supplierId: f.supplierId, deliveryId, returnedOn: '2026-01-06', reason: 'x', lines, actor: f.staff }));

    const wrongItem = await ret([line(f, deliveryLineId, '1.000', other!.id)]);
    const missing = await ret([line(f, '0190a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b', '1.000')]);
    const tooMany = await ret([line(f, deliveryLineId, '11.000')]);
    for (const [r, name] of [[wrongItem, 'Soy Sauce'], [missing, 'Pork Belly'], [tooMany, 'Pork Belly']] as const) {
      expect(r.ok).toBe(false);
      const reason = r.ok ? '' : r.reason;
      expect(reason).toContain(name);
      expect(reason).not.toMatch(UUID_RE);
    }
  });
});
