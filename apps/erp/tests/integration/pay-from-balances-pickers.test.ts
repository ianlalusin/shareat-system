import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * The outflow "Pay from" pickers show the RIGHT live balance for the RIGHT account at the RIGHT
 * store, and none for a staff float (GL 1120 / custodian staff), whose pooled total is not spendable.
 * Behavioural: real money accounts, real posted journal lines, the real page loaders.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);
}

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => {
    throw new Error('requireActor is not used by the loaders under test');
  }),
}));
vi.mock('@/lib/constraint-messages', async () => await import('../../src/lib/constraint-messages'));

import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { createRemittance } from '@shareat/domain';
import { sql as dsql } from 'drizzle-orm';
import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
import { listPayFromAccounts } from '../../src/app/expenses/reimbursements/lib';
import { payFromAccountsFor } from '../../src/app/payroll/statutory-payments/lib';
import { accountsFor as recurringAccountsFor } from '../../src/app/expenses/recurring/lib';
import { openVariances } from '../../src/app/remittance/lib';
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

/** Posts Dr 1110 / Cr 4100 at one store. */
async function postCash(orgId: string, storeId: string, periodId: string, amount: string, date: string) {
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, ${date}, ${periodId}, 'sale', ${uid('src')}, 'draft') returning id`;
    const [cash] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '1110'`;
    const [rev] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '4100'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash!.id}, ${storeId}, ${amount}, '0')`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${rev!.id}, ${storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

async function addStore(orgId: string, hint: string) {
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}, '2020-01-01') returning id`;
  const storeId = store!.id;
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  let [staff] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and gl_account_code = '1120' limit 1`;
  if (!staff) {
    [staff] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian)
      values (${orgId}, ${storeId}, 'Staff float', 'cash', '1120', 'staff') returning id`;
  }
  return { storeId, till: till!.id, safe: safe!.id, staff: staff!.id };
}

async function fixture() {
  const code = uid('paybal');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [period] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open') returning id`;
  const s1 = await addStore(orgId, 'a');
  const s2 = await addStore(orgId, 'b');
  const [admin] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${admin!.id}, ${orgId}, 'admin')`;
  for (const s of [s1, s2]) await sql`insert into person_store_scope (person_id, store_id) values (${admin!.id}, ${s.storeId})`;
  // Distinct per-store totals so a wrong-store lookup cannot pass.
  for (const s of [s1, s2]) {
    await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
      values (${orgId}, ${s.storeId}, '2026-01-05', 'verified', '0', '0', '0', ${admin!.id})`;
  }
  await postCash(orgId, s1.storeId, period!.id, '700.00', '2026-01-05');
  await postCash(orgId, s2.storeId, period!.id, '300.00', '2026-01-05');
  return { orgId, s1, s2, adminId: admin!.id, actor: { orgId, personId: admin!.id } };
}

describe('pay-from pickers carry the right balance', () => {
  it('reimbursements: each store till shows its own balance; the staff float is not offered', async () => {
    const f = await fixture();
    const a = await listPayFromAccounts(f.orgId, f.s1.storeId);
    const b = await listPayFromAccounts(f.orgId, f.s2.storeId);
    expect(a.find((x) => x.id === f.s1.till)?.balance).toBe('700.00');
    expect(b.find((x) => x.id === f.s2.till)?.balance).toBe('300.00');
    expect(a.map((x) => x.id)).not.toContain(f.s1.staff);
    expect(a.map((x) => x.id)).not.toContain(f.s2.staff);
  });

  it('statutory (all stores): the right balance at the right store, no staff float', async () => {
    const f = await fixture();
    const rows = await payFromAccountsFor(f.actor);
    expect(rows.find((x) => x.id === f.s1.till)?.balance).toBe('700.00');
    expect(rows.find((x) => x.id === f.s2.till)?.balance).toBe('300.00');
    expect(rows.map((x) => x.id)).not.toContain(f.s1.staff);
    expect(rows.map((x) => x.id)).not.toContain(f.s2.staff);
  });

  it('recurring bills offer the staff float but show it no balance; other accounts keep theirs', async () => {
    const f = await fixture();
    const rows = await recurringAccountsFor(f.orgId, f.s1.storeId);
    const staff = rows.find((x) => x.id === f.s1.staff);
    expect(staff, 'the staff float is still offered (scope unchanged)').toBeDefined();
    expect(staff!.balance).toBeNull();
    expect(rows.find((x) => x.id === f.s1.till)?.balance).toBe('700.00');
  });

  it('remittance variance picker: the till shows its own store balance', async () => {
    const f = await fixture();
    // s1 till holds 700 -> hand over 650 (50 short); s2 till holds 300 -> hand over 200 (100 short).
    const r1 = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.actor, {
        storeId: f.s1.storeId,
        remittedOn: '2026-01-05',
        lines: [{ fromMoneyAccountId: f.s1.till, toMoneyAccountId: f.s1.safe, amount: '650.00' }],
      }),
    );
    const r2 = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.actor, {
        storeId: f.s2.storeId,
        remittedOn: '2026-01-05',
        lines: [{ fromMoneyAccountId: f.s2.till, toMoneyAccountId: f.s2.safe, amount: '200.00' }],
      }),
    );
    const vs = await openVariances(f.orgId);
    const v1 = vs.find((v) => v.id === r1.varianceId)!;
    const v2 = vs.find((v) => v.id === r2.varianceId)!;
    expect(v1.fromAccounts.find((a) => a.id === f.s1.till)?.balance).toBe('50.00');
    expect(v2.fromAccounts.find((a) => a.id === f.s2.till)?.balance).toBe('100.00');
  });
});
