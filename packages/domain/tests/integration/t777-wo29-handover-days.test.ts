import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/** T-777 WO-29 / DEF-1102: a handover says which days it covers (`settleThrough`). docs/tasks/777-wo-29-handover-covers-chosen-days.md. */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, remittanceRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { createRemittance, resolveRemittanceVariance, setTillFloat } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 10 });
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
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });

const D1 = '2026-01-05';
const D2 = '2026-01-06';
const D3 = '2026-01-07';
const HANDED_ON = '2026-01-10';

async function fixture(hint: string, days: [string, string][] = [[D1, '10000.00'], [D2, '10000.00'], [D3, '10000.00']]) {
  const code = uid(`t777wo29-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}, '2020-01-01') returning id`;
  const storeId = store!.id;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const person = async (name: string, role?: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    if (role) await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    return p!.id;
  };
  const adminId = await person('Admin', 'admin');
  const staffId = await person('Staff', 'staff');
  const cashierId = await person('Cashier');
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  const f = { orgId, storeId, adminId, admin: actor(orgId, adminId), staff: actor(orgId, staffId), cashierId, till: till!.id, safe: safe!.id };
  for (const [date, amount] of days) await day(f, date, amount);
  return f;
}
type F = Awaited<ReturnType<typeof fixture>>;

async function day(f: F, date: string, amount: string) {
  await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
    values (${f.orgId}, ${f.storeId}, ${date}, 'verified', '0', '0', '0', ${f.adminId})`;
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${f.orgId}, ${date}, ${period!.id}, 'sale', ${uid('src')}, 'draft') returning id`;
    const [cash] = await tx<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '1110'`;
    const [sales] = await tx<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = '4100'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash!.id}, ${f.storeId}, ${amount}, '0')`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${sales!.id}, ${f.storeId}, '0', ${amount})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

const hand = (f: F, amount: string, settleThrough?: string | null, who: Actor = f.admin, remittedOn = HANDED_ON, declaredOverage?: string) =>
  asOrg(f.orgId, (tx) =>
    createRemittance(tx, who, {
      storeId: f.storeId,
      remittedOn,
      ...(settleThrough !== undefined ? { settleThrough } : {}),
      lines: [{ fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount, ...(declaredOverage ? { declaredOverage } : {}) }],
    }),
  );

const charge = (f: F, varianceId: string) =>
  asOrg(f.orgId, (tx) => resolveRemittanceVariance(tx, f.admin, { varianceId, action: 'charge', personId: f.cashierId, on: '2026-01-12' }));

async function owed(f: F): Promise<string[]> {
  const rows = await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: '2026-01-31' }));
  return rows.map((r) => `${r.businessDate}:${Number(r.owed).toFixed(2)}`);
}
const variances = (f: F) =>
  sql<{ business_date: string; amount: string; status: string }[]>`
    select business_date::text, amount, status from remittance_variances where org_id = ${f.orgId} order by business_date`;
async function written(f: F) {
  const [row] = await sql<{ r: string; t: string; e: string }[]>`
    select (select count(*)::text from remittances where org_id = ${f.orgId}) as r,
           (select count(*)::text from money_transfers where org_id = ${f.orgId}) as t,
           (select count(*)::text from journal_entries where org_id = ${f.orgId}) as e`;
  return row!;
}
const settledText = (r: { settled: { businessDate: string; amount: string }[] }) => r.settled.map((s) => `${s.businessDate}:${s.amount}`);
const says = (pattern: RegExp) => ({ userMessage: expect.stringMatching(pattern) });

describe('settleThrough: the handover covers the chosen days only', () => {
  it('through day 1 settles day 1 with no variance; the next handover with no choice settles the rest', async () => {
    const f = await fixture('plain');
    const first = await hand(f, '10000.00', D1);
    expect(settledText(first)).toEqual([`${D1}:10000.00`]);
    expect(first.variance).toBeNull();
    expect(await variances(f)).toEqual([]);
    expect(await owed(f)).toEqual([`${D1}:0.00`, `${D2}:10000.00`, `${D3}:10000.00`]);

    const second = await hand(f, '20000.00');
    expect(settledText(second)).toEqual([`${D2}:10000.00`, `${D3}:10000.00`]);
    expect(second.variance).toBeNull();
  });

  it('a shortage lands on the last chosen day, and charging it leaves the later days alone', async () => {
    const f = await fixture('short');
    const r = await hand(f, '9000.00', D1);
    expect(r.variance).toBe('-1000.00');
    expect(await variances(f)).toEqual([{ business_date: D1, amount: '-1000.00', status: 'open' }]);
    await charge(f, r.varianceId!);
    const rows = await sql<{ business_date: string; amount: string }[]>`
      select business_date::text, amount from remittance_allocations where remittance_id = ${r.id} and source = 'charge'`;
    expect(rows).toEqual([{ business_date: D1, amount: '1000.00' }]);
    expect(await owed(f)).toEqual([`${D1}:0.00`, `${D2}:10000.00`, `${D3}:10000.00`]);
  });

  it('a shortage since paid in cash cannot be charged against a later day', async () => {
    const f = await fixture('paid');
    const r = await hand(f, '9000.00', D1);
    await hand(f, '1000.00', D1);
    await expect(charge(f, r.varianceId!)).rejects.toMatchObject(says(/remitted in cash/));
    expect(await owed(f)).toEqual([`${D1}:0.00`, `${D2}:10000.00`, `${D3}:10000.00`]);
  });

  it('a shortage partly paid in cash charges only what its own day still owes', async () => {
    const f = await fixture('partpaid');
    const r = await hand(f, '9000.00', D1);
    await hand(f, '400.00', D1);
    await charge(f, r.varianceId!);
    const rows = await sql<{ business_date: string; amount: string }[]>`
      select business_date::text, amount from remittance_allocations where remittance_id = ${r.id} and source = 'charge'`;
    expect(rows).toEqual([{ business_date: D1, amount: '600.00' }]);
    expect(await owed(f)).toEqual([`${D1}:0.00`, `${D2}:10000.00`, `${D3}:10000.00`]);
  });

  it('an older owed day is always included', async () => {
    const f = await fixture('older');
    const r = await hand(f, '15000.00', D2);
    expect(settledText(r)).toEqual([`${D1}:10000.00`, `${D2}:5000.00`]);
    expect(await variances(f)).toEqual([{ business_date: D2, amount: '-5000.00', status: 'open' }]);
  });

  it('refuses more than the chosen days owe while a later day waits, declared as an overage or not', async () => {
    const f = await fixture('over');
    const before = await written(f);
    const wording = says(/The chosen days owe ₱10,000\.00.*Hand over ₱10,000\.00, or choose a later day/);
    await expect(hand(f, '10000.01', D1)).rejects.toMatchObject(wording);
    await expect(hand(f, '15000.00', D1, f.admin, HANDED_ON, '5000.00')).rejects.toMatchObject(wording);
    expect(await written(f)).toEqual(before);
  });

  it('refuses more than a part-paid chosen day still owes', async () => {
    const f = await fixture('pooled');
    await hand(f, '4000.00', D1);
    await expect(hand(f, '6000.01', D1)).rejects.toMatchObject(says(/The chosen days owe ₱6,000\.00/));
  });

  it('through the last waiting day an overage is declared as before', async () => {
    const f = await fixture('last');
    await expect(hand(f, '30000.01', D3)).rejects.toThrow(/only took in/);
    const r = await hand(f, '30050.00', D3, f.admin, HANDED_ON, '50.00');
    expect(r.variance).toBe('50.00');
    expect(await variances(f)).toEqual([{ business_date: D3, amount: '50.00', status: 'open' }]);
  });

  it('at a float store: day 1 figure through day 1 is allowed, one centavo more is refused', async () => {
    const f = await fixture('float');
    await asOrg(f.orgId, (tx) => setTillFloat(tx, f.admin, { storeId: f.storeId, target: '2000.00' }));
    const before = await written(f);
    await expect(hand(f, '10000.01', D1)).rejects.toMatchObject(says(/The chosen days owe ₱10,000\.00/));
    expect(await written(f)).toEqual(before);
    const r = await hand(f, '10000.00', D1);
    expect(settledText(r)).toEqual([`${D1}:10000.00`]);
  });

  it('refuses a date after the handover date, a date with nothing owed and a value that is no date, writing nothing', async () => {
    const f = await fixture('refused');
    const before = await written(f);
    await expect(hand(f, '10000.00', D3, f.admin, D2)).rejects.toMatchObject(says(/after the handover date/));
    await expect(hand(f, '10000.00', '2026-01-04')).rejects.toMatchObject(says(/Nothing is owed on days up to/));
    await expect(hand(f, '10000.00', 'monday')).rejects.toMatchObject(says(/from the list/));
    expect(await written(f)).toEqual(before);
  });

  it('a person without accept_remittance is refused', async () => {
    const f = await fixture('denied');
    await expect(hand(f, '10000.00', D1, f.staff)).rejects.toThrow(AuthorizationError);
  });

  it('two handovers of the same day at the same time: one lands, the other is refused', async () => {
    const f = await fixture('race');
    const results = await Promise.allSettled([hand(f, '10000.00', D1), hand(f, '10000.00', D1)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const [count] = await sql<{ n: string }[]>`select count(*)::text as n from remittances where org_id = ${f.orgId}`;
    expect(count!.n).toBe('1');
    expect(await owed(f)).toEqual([`${D1}:0.00`, `${D2}:10000.00`, `${D3}:10000.00`]);
  });
});
