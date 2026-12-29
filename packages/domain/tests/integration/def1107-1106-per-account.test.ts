import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * DEF-1107 (per-account remittance settlement) and DEF-1106 (till float ignores wallets).
 *
 * NOT RUN in the build environment (no TEST_DATABASE_URL available there); every inserted row
 * matches the table CHECK constraints and uses real domain calls.
 */
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { AuthorizationError } from '@shareat/auth';
import { closeDb, remittanceRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { createRemittance, resolveRemittanceVariance, reverseRemittance } from '../../src/remittance';
import { setTillFloat } from '../../src/money-accounts';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;
const D1 = '2026-01-05';
const D2 = '2026-01-06';
const asOrg = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(orgId, fn);

async function makeStore() {
  const code = uid('def1107');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Branch', '2020-01-01') returning id`;
  const storeId = s!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  const [c] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const adminId = p!.id;
  const staffId = c!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin'), (${staffId}, ${orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${storeId}, 'manual'), (${staffId}, ${storeId}, 'manual')`;
  const found = async (instrument: string, custodian: string) =>
    (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`)[0]!.id;
  const till = await found('cash', 'cashier');
  const safe = await found('cash', 'office');
  const wallet = await found('ewallet', 'cashier');
  const officeWallet = await found('ewallet', 'office');
  return { orgId, storeId, admin: { orgId, personId: adminId }, staff: { orgId, personId: staffId }, till, safe, wallet, officeWallet };
}

type Line = [code: string, debit: string, credit: string, partyId?: string];
async function postJournal(orgId: string, storeId: string, date: string, sourceType: string, lines: Line[]) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} and ${date} between starts_on and ends_on`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, ${date}, ${period!.id}, ${sourceType}, ${uid('src')}, 'draft') returning id`;
    for (const [i, [code, debit, credit, partyId]] of lines.entries()) {
      const [a] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
      await tx`
        insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
        values (${e!.id}, ${i + 1}, ${a!.id}, ${storeId}, ${debit}, ${credit}, ${partyId ? 'money_account' : null}, ${partyId ?? null})`;
    }
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

async function verifyDay(orgId: string, storeId: string, personId: string, date: string) {
  await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
    values (${orgId}, ${storeId}, ${date}, 'verified', '0', '0', '0', ${personId})`;
}

describe('DEF-1107 per-account handover settlement', () => {
  it('Case a: cash today and online tomorrow leaves no shortage open', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1110', '1000.00', '0'], ['4100', '0', '1000.00']]);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1140', '500.00', '0', f.wallet], ['4100', '0', '500.00']]);

    // Wrong role refused.
    await expect(
      asOrg(f.orgId, (tx) =>
        createRemittance(tx, f.staff, {
          storeId: f.storeId,
          remittedOn: D1,
          lines: [{ fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '1000.00' }],
        }),
      ),
    ).rejects.toBeInstanceOf(AuthorizationError);

    const h1 = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.admin, {
        storeId: f.storeId,
        remittedOn: D1,
        lines: [{ fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '1000.00' }],
      }),
    );
    expect(h1.variance).toBeNull();
    expect(h1.varianceId).toBeNull();

    const h1Allocs = await sql<{ from_money_account_id: string | null; amount: string }[]>`
      select from_money_account_id, amount::text from remittance_allocations where remittance_id = ${h1.id}`;
    expect(h1Allocs).toEqual([{ from_money_account_id: f.till, amount: '1000.00' }]);

    const h2 = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.admin, {
        storeId: f.storeId,
        remittedOn: D2,
        lines: [{ fromMoneyAccountId: f.wallet, toMoneyAccountId: f.officeWallet, amount: '500.00' }],
      }),
    );
    expect(h2.variance).toBeNull();
    expect(h2.varianceId).toBeNull();

    const [openVars] = await sql<{ n: number }[]>`
      select count(*)::int n from remittance_variances where org_id = ${f.orgId} and status = 'open'`;
    expect(openVars!.n).toBe(0);

    const report = (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: D2 }))).find((r) => r.businessDate === D1)!;
    expect(report.owed).toBe('0.00');
  });

  it('Case b: a drawer expense dated that day after the handover does not hide online money still owed', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1110', '1000.00', '0'], ['4100', '0', '1000.00']]);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1140', '500.00', '0', f.wallet], ['4100', '0', '500.00']]);

    await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.admin, {
        storeId: f.storeId,
        remittedOn: D1,
        lines: [{ fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '1000.00' }],
      }),
    );

    // Late drawer expense of 300 dated D1.
    await postJournal(f.orgId, f.storeId, D1, 'expense', [['6160', '300.00', '0'], ['1110', '0', '300.00']]);

    const report = (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: D2 }))).find((r) => r.businessDate === D1)!;
    expect(report.owed).toBe('500.00');
  });

  it('reversing a handover restores what every account owes, and legacy NULL rows stay pooled', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1110', '1000.00', '0'], ['4100', '0', '1000.00']]);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1140', '500.00', '0', f.wallet], ['4100', '0', '500.00']]);

    const h = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.admin, {
        storeId: f.storeId,
        remittedOn: D1,
        lines: [
          { fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '1000.00' },
          { fromMoneyAccountId: f.wallet, toMoneyAccountId: f.officeWallet, amount: '500.00' },
        ],
      }),
    );
    await asOrg(f.orgId, (tx) => reverseRemittance(tx, f.admin, { remittanceId: h.id, reason: 'Entered twice', reversedOn: D1 }));
    const afterReverse = (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: D1 }))).find((r) => r.businessDate === D1)!;
    expect(afterReverse.owed).toBe('1500.00');

    // Legacy row with NULL from_money_account_id counts at day level as before.
    const [legacyRem] = await sql<{ id: string }[]>`
      insert into remittances (org_id, store_id, remitted_on, status, created_by)
      values (${f.orgId}, ${f.storeId}, ${D1}, 'posted', ${f.admin.personId}) returning id`;
    await sql`
      insert into remittance_allocations (remittance_id, business_date, amount, source, from_money_account_id)
      values (${legacyRem!.id}, ${D1}, '400.00', 'cash', null)`;
    const withLegacy = (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: D1 }))).find((r) => r.businessDate === D1)!;
    expect(withLegacy.owed).toBe('1100.00');
  });

  it('resolveRemittanceVariance refuses to double-settle a day already covered by a legacy NULL allocation', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await postJournal(f.orgId, f.storeId, D1, 'sale', [['1110', '1000.00', '0'], ['4100', '0', '1000.00']]);

    // Hand over 800 -> open shortage -200 on till.
    const h = await asOrg(f.orgId, (tx) =>
      createRemittance(tx, f.admin, {
        storeId: f.storeId,
        remittedOn: D1,
        lines: [{ fromMoneyAccountId: f.till, toMoneyAccountId: f.safe, amount: '800.00' }],
      }),
    );
    expect(h.variance).toBe('-200.00');
    expect(h.varianceId).toBeTruthy();

    // Legacy NULL allocation covers the remaining 200 -> dayOwed becomes 0.00.
    const [legacyRem] = await sql<{ id: string }[]>`
      insert into remittances (org_id, store_id, remitted_on, status, created_by)
      values (${f.orgId}, ${f.storeId}, ${D1}, 'posted', ${f.admin.personId}) returning id`;
    await sql`
      insert into remittance_allocations (remittance_id, business_date, amount, source, from_money_account_id)
      values (${legacyRem!.id}, ${D1}, '200.00', 'cash', null)`;

    await expect(
      asOrg(f.orgId, (tx) =>
        resolveRemittanceVariance(tx, f.admin, {
          varianceId: h.varianceId!,
          action: 'charge',
          personId: f.staff.personId,
          on: D1,
        }),
      ),
    ).rejects.toThrow(/nothing is left to charge|covered/i);
  });
});

describe('DEF-1106 tillFloorPosition ignores wallets', () => {
  it('ignores opening money in a wallet and a wallet below zero', async () => {
    const f = await makeStore();
    await asOrg(f.orgId, (tx) => setTillFloat(tx, f.admin, { storeId: f.storeId, target: '5000.00' }));
    await postJournal(f.orgId, f.storeId, '2026-01-01', 'opening_balance', [
      ['1110', '5000.00', '0'],
      ['1140', '1000.00', '0', f.wallet],
      ['3900', '0', '6000.00'],
    ]);
    const posOpening = await asOrg(f.orgId, (tx) => remittanceRepo.tillFloorPosition(tx, f.orgId, { storeId: f.storeId, upTo: D1 }));
    expect(posOpening.floatPosition).toBe('5000.00');
    expect(posOpening.cashierBalance).toBe('5000.00');

    // Wallet goes below zero; drawer untouched.
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await postJournal(f.orgId, f.storeId, D1, 'expense', [['6160', '2500.00', '0'], ['1140', '0', '2500.00', f.wallet]]);
    const posNegWallet = await asOrg(f.orgId, (tx) => remittanceRepo.tillFloorPosition(tx, f.orgId, { storeId: f.storeId, upTo: D1 }));
    expect(posNegWallet.floatPosition).toBe('5000.00');
    expect(posNegWallet.cashierBalance).toBe('5000.00');
  });
});
