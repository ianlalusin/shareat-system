import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/** T-777 WO-30 / DEF-1108: the opening balance is never a day's takings. */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, findingsRepo, remittanceRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { type Actor } from '@shareat/auth';
import { createRemittance, setTillFloat } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 10 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const D1 = '2026-01-05';
const HANDED_ON = '2026-01-10';

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function fixture(hint: string) {
  const code = uid(`t777wo30o-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  const admin: Actor = { personId: adminId, orgId };
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}, '2020-01-01') returning id`;
  const storeId = s!.id;
  await sql`insert into person_store_scope (person_id, store_id) values (${adminId}, ${storeId})`;
  const account = async (instrument: string, custodian: string) => {
    const [a] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`;
    return a!.id;
  };
  return {
    orgId,
    adminId,
    admin,
    storeId,
    till: await account('cash', 'cashier'),
    safe: await account('cash', 'office'),
    wallet: await account('ewallet', 'cashier'),
    officeWallet: await account('ewallet', 'office'),
  };
}
type F = Awaited<ReturnType<typeof fixture>>;

type Leg = [code: string, debit: string, credit: string, wallet?: string];
async function post(f: F, date: string, sourceType: string, legs: Leg[], reversalOf: string | null = null) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId} limit 1`;
  return sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${f.orgId}, ${date}, ${period!.id}, ${sourceType}, ${uid('src')}, 'draft') returning id`;
    for (const [i, [code, debit, credit, wallet]] of legs.entries()) {
      const [a] = await tx<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = ${code}`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
        values (${e!.id}, ${i + 1}, ${a!.id}, ${f.storeId}, ${debit}, ${credit}, ${wallet ? 'money_account' : null}, ${wallet ?? null})`;
    }
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
    if (reversalOf) await tx`update journal_entries set status = 'reversed' where id = ${reversalOf}`;
    return e!.id;
  });
}

/** Drawer opens with 5,000 and the wallet with 3,000; the day takes 900 cash and 400 online. */
async function opened(hint: string, walletOpening = '3000.00') {
  const f = await fixture(hint);
  await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
    values (${f.orgId}, ${f.storeId}, ${D1}, 'verified', '0', '0', '0', ${f.adminId})`;
  const wallet: Leg[] = walletOpening === '0' ? [] : [['1140', walletOpening, '0', f.wallet]];
  const opening = await post(f, D1, 'opening_balance', [['1110', '5000.00', '0'], ...wallet, ['3900', '0', walletOpening === '0' ? '5000.00' : '8000.00']]);
  await post(f, D1, 'sale', [['1110', '900.00', '0'], ['1140', '400.00', '0', f.wallet], ['4100', '0', '1300.00']]);
  return { ...f, opening };
}

const day = async (f: F) =>
  (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: '2026-01-31' }))).find((r) => r.businessDate === D1)!;
const byAccount = async (f: F) => Object.fromEntries(await asOrg(f.orgId, (tx) => remittanceRepo.cashierMovementByAccount(tx, f.orgId, f.storeId, [D1])));
const position = (f: F) => asOrg(f.orgId, (tx) => remittanceRepo.tillFloorPosition(tx, f.orgId, { storeId: f.storeId, upTo: '2026-01-31' }));
const balance = async (f: F, account: string) =>
  (
    await sql<{ n: string }[]>`select coalesce(sum(l.debit - l.credit), 0)::text as n from journal_lines l join journal_entries e on e.id = l.entry_id
      join money_accounts m on m.id = ${account} join accounts a on a.id = l.account_id and a.code = m.gl_account_code
      where e.org_id = ${f.orgId} and l.store_id = ${f.storeId} and e.status <> 'draft' and (l.party_id is null or l.party_id = m.id::text)`
  )[0]!.n;
const handOver = (f: F) =>
  asOrg(f.orgId, (tx) =>
    createRemittance(tx, f.admin, {
      storeId: f.storeId,
      remittedOn: HANDED_ON,
      lines: [
        { fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '900.00' },
        { fromMoneyAccountId: f.wallet, toMoneyAccountId: f.officeWallet, amount: '400.00' },
      ],
    }),
  );

describe("WO-30 ruling 13 / DEF-1108: the opening balance is never a day's takings", () => {
  it('a day holding the opening and one day of takings owes only the takings, per account too', async () => {
    const f = await opened('owes');
    expect(await day(f)).toMatchObject({ movement: '1300.00', due: '1300.00', owed: '1300.00', shortfall: '0.00' });
    expect(await byAccount(f)).toEqual({ [f.till]: '900.00', [f.wallet]: '400.00' });
  });

  it('handing the takings over leaves no variance and the opening still in the drawer and the wallet', async () => {
    const f = await opened('hand');
    const r = await handOver(f);
    expect(r.variance).toBeNull();
    expect((await day(f)).owed).toBe('0.00');
    expect(await balance(f, f.till)).toBe('5000.00');
    expect(await balance(f, f.wallet)).toBe('3000.00');
  });

  it('the findings read agrees: 1,300.00 is un-remitted', async () => {
    const f = await opened('findings');
    const mine = (await asOrg(f.orgId, (tx) => findingsRepo.remittanceOverdue(tx, f.orgId))).find((r) => r.storeId === f.storeId)!;
    expect(mine.detail).toContain('1,300.00 is un-remitted');
  });

  it('a reversed opening changes nothing owed', async () => {
    const f = await opened('reversed');
    await post(f, D1, 'opening_balance', [['3900', '8000.00', '0'], ['1110', '0', '5000.00'], ['1140', '0', '3000.00', f.wallet]], f.opening);
    expect(await day(f)).toMatchObject({ movement: '1300.00', due: '1300.00', owed: '1300.00', shortfall: '0.00' });
    expect(await byAccount(f)).toEqual({ [f.till]: '900.00', [f.wallet]: '400.00' });
  });

  it('a float store: the opening held in the drawer reads as neither a shortage nor takings kept back', async () => {
    const f = await opened('float', '0');
    await asOrg(f.orgId, (tx) => setTillFloat(tx, f.admin, { storeId: f.storeId, target: '5000.00' }));
    const finding = async () => (await asOrg(f.orgId, (tx) => findingsRepo.tillFloatOffTarget(tx, f.orgId))).filter((r) => r.storeId === f.storeId);
    await handOver(f);
    expect(await position(f)).toMatchObject({ cashierBalance: '5000.00', floatPosition: '5000.00' });
    expect(await finding()).toEqual([]);
  });
});
