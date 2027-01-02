import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * T-808 S2 (docs/tasks/808-budget-block.md section 4): a blocking cap refuses at save, at approval and at every door that does
 * either; one check, one row lock, against real PostgreSQL.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error('Refusing to run: database name must contain "_test".');

import { closeDb } from '@shareat/db';
import {
  approveExpense,
  createExpense,
  deleteExpenseDraft,
  editExpense,
  previewExpenseApproval,
  previewInvoiceDrafts,
  recordExpenseForInvoice,
  recordInvoiceExpensesBatch,
  removeExpenseBudget,
  setExpenseBudget,
  verifyInvoice,
  voidExpense,
  type SetBudgetInput,
} from '@shareat/domain';
import { ap475Fixture, asOrg, uid, type Fixture } from './_fixtures/t475-ap';
import { testItemCode } from './_fixtures/item-code';

vi.setConfig({ testTimeout: 60000 });
const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const GENERAL = 'Cost of Goods Sold — General';
const refusal = async (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: { userMessage?: string; message?: string }) => e.userMessage ?? `RAW: ${e.message}`,
  );

const cap = (f: Fixture, amount: string, o: Partial<SetBudgetInput> = {}) =>
  asOrg(f.orgId, (tx) =>
    setExpenseBudget(tx, f.manager, { storeId: f.storeId, categoryId: f.categoryId, periodKey: '202601', amount, blockOver: true, ...o }),
  );

const invoice = (f: Fixture, o: Parameters<Fixture['invoice']>[0] = {}) => f.invoice({ total: '100000.00', ...o });
/** A draft on a fresh pending invoice, paid on credit (no drawer to serialise on). */
const save = async (f: Fixture, amount: string, o: { on?: string; categoryId?: string; invoiceId?: string } = {}) =>
  f.draft(o.invoiceId ?? (await invoice(f, o.on ? { on: o.on } : {})), {
    ...(o.categoryId ? { categoryId: o.categoryId } : {}),
    payments: [{ method: 'credit', amount }],
  });
const saveVerified = async (f: Fixture, amount: string, o: { on?: string } = {}) =>
  save(f, amount, { invoiceId: await invoice(f, { status: 'verified', ...(o.on ? { on: o.on } : {}) }) });
const approve = (f: Fixture, id: string) => asOrg(f.orgId, (tx) => approveExpense(tx, f.admin, id));
const edit = (f: Fixture, id: string, patch: Parameters<typeof editExpense>[3]) =>
  asOrg(f.orgId, (tx) => editExpense(tx, f.admin, id, { requireItemised: false, ...patch }));
const statusOf = async (id: string) => (await sql<{ status: string }[]>`select status from expenses where id = ${id}`)[0]!.status;
const countExpenses = async (f: Fixture) => (await sql<{ n: number }[]>`select count(*)::int as n from expenses where org_id = ${f.orgId}`)[0]!.n;
const credit = (amount: string) => [{ method: 'credit' as const, amount }];
const OVER = (limit: string, recorded: string, amount: string, over: string, waiting?: string) =>
  `This expense of ₱${amount} goes ₱${over} over the ${GENERAL} limit of ₱${limit} for January 2026. ₱${recorded} is recorded already${waiting ? `, ₱${waiting} of it waiting for approval` : ''}. A manager can raise the limit in Budgets.`;

describe('T-808 - saving a draft', () => {
  it('allows under and exactly at the cap; refuses one centavo over, counting posted and drafts', async () => {
    const f = await ap475Fixture(sql, 'save');
    await cap(f, '1000.00');
    await approve(f, await saveVerified(f, '600.00'));
    expect(await refusal(save(f, '400.01'))).toBe(OVER('1,000.00', '600.00', '400.01', '0.01'));
    await save(f, '300.00');
    expect(await refusal(save(f, '100.01'))).toBe(OVER('1,000.00', '900.00', '100.01', '0.01', '300.00'));
    await save(f, '100.00');
    expect(await refusal(save(f, '0.01'))).toBe(OVER('1,000.00', '1,000.00', '0.01', '0.01', '400.00'));
  });

  it('drafts alone fill a cap', async () => {
    const f = await ap475Fixture(sql, 'drafts');
    await cap(f, '500.00');
    await save(f, '500.00');
    expect(await refusal(save(f, '1.00'))).toBe(OVER('500.00', '500.00', '1.00', '1.00', '500.00'));
  });

  it('another store, another month and another category on the same account are not counted', async () => {
    const f = await ap475Fixture(sql, 'scope');
    await cap(f, '500.00');
    const [twin] = await sql<{ id: string }[]>`
      insert into expense_categories (org_id, "group", category, account_code)
      select org_id, "group", ${uid('Twin')}, account_code from expense_categories where id = ${f.categoryId} returning id`;
    await save(f, '500.00', { categoryId: twin!.id });
    await save(f, '500.00', { on: '2026-02-10' });
    await sql`insert into person_store_scope (person_id, store_id) values (${f.adminId}, ${f.store2Id})`;
    const other = await invoice(f, { storeId: f.store2Id });
    await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, { storeId: f.store2Id, supplierId: f.supplierId, supplierInvoiceId: other, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: 'Other store', payments: credit('500.00'), requireItemised: false }),
    );
    expect(await refusal(save(f, '500.00'))).toBeNull();
  });

  it('warn-only and no cap save as before; a blocking cap of zero refuses everything', async () => {
    const f = await ap475Fixture(sql, 'warn');
    expect(await refusal(save(f, '900.00'))).toBeNull();
    await cap(f, '10.00', { blockOver: false });
    expect(await refusal(save(f, '900.00'))).toBeNull();
    const g = await ap475Fixture(sql, 'zero');
    await cap(g, '0.00');
    expect(await refusal(save(g, '0.01'))).toMatch(/limit of ₱0\.00/);
  });
});

describe('T-808 - editing a draft', () => {
  it('refuses a higher total, another category or another month; text and a lower amount always save', async () => {
    const f = await ap475Fixture(sql, 'edit');
    const other = await f.category('Utilities').catch(() => null);
    const [twin] = other ? [{ id: other }] : await sql<{ id: string }[]>`
      insert into expense_categories (org_id, "group", category, account_code)
      values (${f.orgId}, 'OPEX', ${uid('Gas')}, '6200') returning id`;
    const id = await save(f, '800.00');
    await cap(f, '500.00'); // already over
    await edit(f, id, { particulars: 'Fixed text' });
    await edit(f, id, { payments: credit('700.00') });
    expect(await refusal(edit(f, id, { payments: credit('700.01') }))).toBe(OVER('500.00', '0.00', '700.01', '200.01'));

    await cap(f, '100.00', { categoryId: twin.id });
    expect(await refusal(edit(f, id, { categoryId: twin.id }))).toMatch(/goes ₱600\.00 over/);

    await cap(f, '100.00', { periodKey: '202602' });
    const feb = await invoice(f, { on: '2026-02-10' });
    expect(await refusal(edit(f, id, { supplierInvoiceId: feb }))).toMatch(/goes ₱600\.00 over .* for February 2026\./);
  });
});

describe('T-808 - approving', () => {
  it('refuses after the cap was lowered: still a draft, nothing posted; other drafts do not count', async () => {
    const f = await ap475Fixture(sql, 'approve');
    await cap(f, '1000.00');
    const first = await saveVerified(f, '600.00');
    const second = await saveVerified(f, '400.00');
    await cap(f, '600.00');
    expect(await refusal(approve(f, first))).toBeNull();
    const journals = async () => (await sql<{ n: number }[]>`select count(*)::int as n from journal_entries where org_id = ${f.orgId}`)[0]!.n;
    const before = await journals();
    const said = OVER('600.00', '600.00', '400.00', '400.00');
    const card = await asOrg(f.orgId, (tx) => previewExpenseApproval(tx, f.admin, second, { canOverride: false }));
    expect(JSON.stringify(card!.wouldPost)).toContain(said);
    expect(await refusal(approve(f, second))).toBe(said);
    expect(await statusOf(second)).toBe('draft');
    expect(await journals()).toBe(before);
  });

  it('Verify: the preview names the second draft and the invoice stays unverified with nothing posted', async () => {
    const f = await ap475Fixture(sql, 'verify');
    const inv = await invoice(f);
    const first = await save(f, '600.00', { invoiceId: inv });
    const second = await save(f, '500.00', { invoiceId: inv });
    await cap(f, '1000.00');
    const rows = await asOrg(f.orgId, (tx) => previewInvoiceDrafts(tx, f.verifier, inv));
    const said = OVER('1,000.00', '600.00', '500.00', '100.00');
    expect(rows.map((r) => [r.draftId, r.verdict?.sentence ?? null])).toEqual([[first, null], [second, said]]);
    const msg = await refusal(
      asOrg(f.orgId, (tx) => verifyInvoice(tx, f.verifier, inv, { supplier: true, invoice: true, items: true, price: true })),
    );
    expect(msg).toContain(said);
    expect((await sql<{ status: string }[]>`select status from supplier_invoices where id = ${inv}`)[0]!.status).toBe('pending');
    expect([await statusOf(first), await statusOf(second)]).toEqual(['draft', 'draft']);
  });
});

/** Hold the cap row, start both, prove both wait on it, release, and return what each was told. */
async function raceOnCap(f: Fixture, a: () => Promise<unknown>, b: () => Promise<unknown>) {
  const holder = postgres(url!, { max: 1 });
  try {
    await holder.unsafe('begin');
    await holder`select id from expense_budgets where org_id = ${f.orgId} for update`;
    let settled = 0;
    const run = (op: () => Promise<unknown>) => refusal(op()).finally(() => settled++);
    const both = [run(a), run(b)];
    await new Promise((r) => setTimeout(r, 1500));
    expect(settled, 'both must wait on the cap row').toBe(0);
    await holder.unsafe('commit');
    return await Promise.all(both);
  } finally {
    await holder.end({ timeout: 5 });
  }
}

describe('T-808 - two at once for the last pesos', () => {
  it('two approvals: exactly one posts', async () => {
    const f = await ap475Fixture(sql, 'race-a');
    const first = await saveVerified(f, '800.00');
    const second = await saveVerified(f, '800.00');
    await cap(f, '1000.00');
    const said = await raceOnCap(f, () => approve(f, first), () => approve(f, second));
    expect(said.filter((s) => s === null)).toHaveLength(1);
    expect(said.filter((s) => s?.includes('over'))).toHaveLength(1);
    expect([await statusOf(first), await statusOf(second)].sort()).toEqual(['draft', 'posted']);
  });

  it('two drafts: exactly one saves', async () => {
    const f = await ap475Fixture(sql, 'race-s');
    await cap(f, '1000.00');
    const one = await invoice(f);
    const two = await invoice(f);
    const said = await raceOnCap(f, () => save(f, '800.00', { invoiceId: one }), () => save(f, '800.00', { invoiceId: two }));
    expect(said.filter((s) => s === null)).toHaveLength(1);
    expect(await countExpenses(f)).toBe(1);
  });
});

describe('T-808 - record-and-post doors keep nothing of a refused save', () => {
  it('recordExpenseForInvoice refuses', async () => {
    const f = await ap475Fixture(sql, 'record');
    await cap(f, '100.00');
    const inv = await invoice(f, { status: 'verified' });
    const msg = await refusal(
      asOrg(f.orgId, (tx) =>
        recordExpenseForInvoice(tx, f.admin, { storeId: f.storeId, supplierInvoiceId: inv, supplierId: f.supplierId, categoryId: f.categoryId, particulars: 'Pork', payments: credit('100.01'), requireItemised: false }),
      ),
    );
    expect(msg).toBe(OVER('100.00', '0.00', '100.01', '0.01'));
    expect(await countExpenses(f)).toBe(0);
  });

  it.each(['pending', 'verified'] as const)('the batch door refuses the whole bill (%s)', async (status) => {
    const f = await ap475Fixture(sql, `batch-${status}`);
    const cats = await sql<{ id: string }[]>`
      select id from expense_categories where org_id = ${f.orgId} and is_active and account_code is not null and "group" <> 'PERSONAL' and "group" <> 'CAPEX' order by category limit 2`;
    const inv = await invoice(f, { total: '1000.00' });
    for (const [i, c] of cats.entries()) {
      const [item] = await sql<{ id: string }[]>`
        insert into items (org_id, code, name, kind, base_unit, created_by, expense_category_id)
        values (${f.orgId}, ${testItemCode()}, ${uid('Item')}, 'raw_material', 'kg', ${f.adminId}, ${c.id}) returning id`;
      await sql`
        insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
        values (${inv}, ${i + 1}, ${item!.id}, '1', 'pcs', '1', '500.00', '500.00')`;
    }
    if (status === 'verified') {
      await sql`update supplier_invoices set status = 'verified', verified_by = ${f.verifierId}, verified_at = now(),
        attested_supplier = true, attested_invoice = true, attested_items = true, attested_price = true where id = ${inv}`;
    }
    await cap(f, '100.00', { categoryId: cats[1]!.id });
    const msg = await refusal(
      asOrg(f.orgId, (tx) =>
        recordInvoiceExpensesBatch(tx, f.admin, { storeId: f.storeId, supplierInvoiceId: inv, supplierId: f.supplierId, groups: cats.map((c) => ({ categoryId: c.id })), payments: credit('1000.00') }),
      ),
    );
    expect(msg).toMatch(/limit of ₱100\.00 for January 2026/);
    expect(await countExpenses(f)).toBe(0);
  });
});

describe('T-808 - the callers that may skip it', () => {
  it('budgetBlock: false saves over the cap and posts over it; without it the approval is judged', async () => {
    const f = await ap475Fixture(sql, 'skip');
    await cap(f, '0.00');
    const inv = await invoice(f, { status: 'verified' });
    const { id } = await asOrg(f.orgId, (tx) =>
      createExpense(tx, f.admin, { storeId: f.storeId, supplierId: f.supplierId, supplierInvoiceId: inv, businessDate: '2026-01-10', categoryId: f.categoryId, particulars: 'From v1', payments: credit('50.00'), requireItemised: false, budgetBlock: false }),
    );
    expect(await refusal(approve(f, id))).toMatch(/limit of ₱0\.00/);
    await asOrg(f.orgId, (tx) => approveExpense(tx, f.admin, id, { budgetBlock: false }));
    expect(await statusOf(id)).toBe('posted');
  });
});

describe('T-808 - which cap judges a month', () => {
  const monthly = { autoReissue: true, reissueInterval: 'monthly' as const };

  it('a Monthly blocking cap holds next month before its row exists', async () => {
    const f = await ap475Fixture(sql, 'roll');
    await cap(f, '100.00', monthly);
    expect(await refusal(save(f, '100.01', { on: '2026-02-10' }))).toMatch(/limit of ₱100\.00 for February 2026/);
    expect(await refusal(save(f, '100.00', { on: '2026-02-10' }))).toBeNull();
  });

  it('never backwards, and a one-month cap does not reach later months', async () => {
    const f = await ap475Fixture(sql, 'back');
    await cap(f, '100.00', { ...monthly, periodKey: '202602' });
    expect(await refusal(save(f, '500.00', { on: '2026-01-10' }))).toBeNull();
    const g = await ap475Fixture(sql, 'one');
    await cap(g, '100.00');
    expect(await refusal(save(g, '500.00', { on: '2026-02-10' }))).toBeNull();
  });

  it('turning renewal off, or removing a renewing cap, stops it for later months even when earlier months renewed', async () => {
    const f = await ap475Fixture(sql, 'stop');
    for (const periodKey of ['202601', '202602', '202603']) await cap(f, '100.00', { ...monthly, periodKey });
    expect(await refusal(save(f, '500.00', { on: '2026-04-10' }))).not.toBeNull();
    await cap(f, '100.00', { periodKey: '202603' });
    expect(await refusal(save(f, '500.00', { on: '2026-04-10' }))).toBeNull();
    expect(await refusal(save(f, '500.00', { on: '2026-03-10' })), 'March keeps its own cap').not.toBeNull();

    const g = await ap475Fixture(sql, 'gone');
    for (const periodKey of ['202601', '202602']) await cap(g, '100.00', { ...monthly, periodKey });
    const [feb] = await sql<{ id: string }[]>`select id from expense_budgets where org_id = ${g.orgId} and period_key = '202602'`;
    await asOrg(g.orgId, (tx) => removeExpenseBudget(tx, g.admin, { budgetId: feb!.id }));
    expect(await refusal(save(g, '500.00', { on: '2026-02-10' }))).toBeNull();
    expect(await refusal(save(g, '500.00', { on: '2026-01-10' })), 'January keeps its own cap').not.toBeNull();
  });

  it('a one-month cap set ahead does not stop the renewing one', async () => {
    const f = await ap475Fixture(sql, 'ahead');
    await cap(f, '100.00', monthly);
    await cap(f, '900.00', { periodKey: '202603' });
    expect(await refusal(save(f, '500.00', { on: '2026-02-10' }))).not.toBeNull();
  });

  it('a weekly cap changed to Monthly counts the calendar month', async () => {
    const f = await ap475Fixture(sql, 'w2m');
    await cap(f, '500.00', { blockOver: false, autoReissue: true, reissueInterval: 'weekly' });
    await approve(f, await saveVerified(f, '400.00', { on: '2026-01-03' }));
    await sql`update expense_budgets set last_reset_at = '2026-01-15T00:00:00Z' where org_id = ${f.orgId}`;
    await cap(f, '500.00', monthly);
    expect(await refusal(save(f, '200.00'))).toMatch(/₱400\.00 is recorded already\./);
  });

  it('a deleted draft and a voided expense give their room back', async () => {
    const f = await ap475Fixture(sql, 'free');
    await cap(f, '100.00');
    const draft = await save(f, '100.00');
    expect(await refusal(save(f, '1.00'))).not.toBeNull();
    await asOrg(f.orgId, (tx) => deleteExpenseDraft(tx, f.admin, draft));
    const posted = await saveVerified(f, '100.00');
    await approve(f, posted);
    expect(await refusal(save(f, '1.00'))).not.toBeNull();
    await asOrg(f.orgId, (tx) => voidExpense(tx, f.admin, posted, 'entered twice'));
    expect(await refusal(save(f, '100.00'))).toBeNull();
  });
});
