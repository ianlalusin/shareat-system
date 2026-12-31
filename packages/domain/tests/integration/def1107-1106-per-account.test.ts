import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * DEF-1107 (per-account remittance settlement) and DEF-1106 (till float ignores wallets).
 *
 * NOT RUN in the build environment (no TEST_DATABASE_URL available there); every inserted row
 * matches the table CHECK constraints and uses real domain calls.
 */
import { config } from 'dotenv';
import { sql as dsql } from 'drizzle-orm';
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

describe('DEF-1110 an account that owes nothing cannot settle another account', () => {
  type F = Awaited<ReturnType<typeof makeStore>>;
  type HandoverLine = { from: 'till' | 'wallet'; amount: string; declaredOverage?: string };
  const TABLES = ['remittances', 'remittance_lines', 'money_transfers', 'remittance_allocations', 'remittance_variances', 'journal_entries'] as const;

  const handOverIn = (tx: Tx, f: F, lines: HandoverLine[], remittedOn: string, settleThrough?: string) =>
    createRemittance(tx, f.admin, {
      storeId: f.storeId,
      remittedOn,
      lines: lines.map((l) => ({
        fromMoneyAccountId: f[l.from],
        toMoneyAccountId: l.from === 'till' ? f.safe : f.officeWallet,
        amount: l.amount,
        declaredOverage: l.declaredOverage ?? null,
      })),
      settleThrough: settleThrough ?? null,
    });
  const handOver = (f: F, lines: HandoverLine[], remittedOn = D2) => asOrg(f.orgId, (tx) => handOverIn(tx, f, lines, remittedOn));

  /** The refusal, and proof nothing was written: counted INSIDE the transaction, because a rollback would hide a write made before the throw. */
  async function refusal(f: F, lines: HandoverLine[], remittedOn = D2, settleThrough?: string): Promise<{ message: string; userMessage?: string }> {
    return asOrg(f.orgId, async (tx) => {
      const counts = async () =>
        Promise.all(TABLES.map(async (t) => Number(((await tx.execute(dsql.raw(`select count(*)::int n from ${t}`))) as unknown as { n: number }[])[0]!.n)));
      const before = await counts();
      const err = await handOverIn(tx, f, lines, remittedOn, settleThrough).then(
        () => null,
        (e: unknown) => e as { message: string; userMessage?: string },
      );
      expect(await counts()).toEqual(before);
      if (!err) throw new Error('expected a refusal, but the handover landed');
      return err;
    });
  }

  const drawerTook = (f: F, date: string, amount: string) => postJournal(f.orgId, f.storeId, date, 'sale', [['1110', amount, '0'], ['4100', '0', amount]]);
  const walletTook = (f: F, date: string, amount: string) => postJournal(f.orgId, f.storeId, date, 'sale', [['1140', amount, '0', f.wallet], ['4100', '0', amount]]);
  const owedOn = async (f: F, date: string) =>
    (await asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: D2 }))).find((r) => r.businessDate === date)!.owed;
  const variancesOf = (remittanceId: string) => sql<{ business_date: string; amount: string; status: string; has_day: boolean }[]>`
    select business_date::text, amount::text, status, sales_day_id is not null as has_day from remittance_variances where remittance_id = ${remittanceId}`;
  const allocationsOf = (remittanceId: string) => sql<{ business_date: string; account: string | null; amount: string }[]>`
    select business_date::text, from_money_account_id::text as account, amount::text from remittance_allocations where remittance_id = ${remittanceId} order by remittance_allocations.amount desc`;
  const nameOf = async (id: string) => (await sql<{ name: string }[]>`select name from money_accounts where id = ${id}`)[0]!.name;

  /** The drawer took 1,000 and handed over 1,000 on D1; the wallet still owes D1's 500. */
  async function drawerSettledWalletOwes() {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await drawerTook(f, D1, '1000.00');
    await walletTook(f, D1, '500.00');
    await handOver(f, [{ from: 'till', amount: '1000.00' }], D1);
    return f;
  }

  /** A posted handover from before migration 0369: its allocation names no account. */
  async function oldRow(f: F, date: string, amount: string) {
    const [r] = await sql<{ id: string }[]>`
      insert into remittances (org_id, store_id, remitted_on, status, created_by)
      values (${f.orgId}, ${f.storeId}, ${date}, 'posted', ${f.admin.personId}) returning id`;
    await sql`
      insert into remittance_allocations (remittance_id, business_date, amount, source, from_money_account_id)
      values (${r!.id}, ${date}, ${amount}, 'cash', null)`;
  }

  it('refuses 400 from the drawer that owes nothing while the wallet owes 500, before anything is written', async () => {
    const f = await drawerSettledWalletOwes();
    const err = await refusal(f, [{ from: 'till', amount: '400.00' }]);
    expect(err.message).toMatch(/^createRemittance: /);
    for (const text of [err.message, err.userMessage ?? '']) {
      expect(text).toContain(`"${await nameOf(f.till)}" still owes ₱0.00`);
      expect(text).toContain(`"${await nameOf(f.wallet)}" ₱500.00`);
    }
    expect(await owedOn(f, D1)).toBe('500.00');
  });

  it('adds up the lines of one account, and names the account even when the total also passes what the store owes', async () => {
    const f = await drawerSettledWalletOwes();
    const split = await refusal(f, [{ from: 'till', amount: '200.00' }, { from: 'till', amount: '200.00' }]);
    expect(split.message).toContain('₱400.00');
    // 600 > the 500 owed in all: "declare at least 100.00 total overage" would not be enough for this account.
    const over = await refusal(f, [{ from: 'till', amount: '600.00' }]);
    expect(over.message).toContain(`"${await nameOf(f.till)}" still owes ₱0.00`);
    expect(over.message).not.toContain('₱100.00');
  });

  it('a declared overage covers only its own account, and too little of it is still refused', async () => {
    const f = await drawerSettledWalletOwes();
    const err = await refusal(f, [{ from: 'till', amount: '400.00', declaredOverage: '399.99' }]);
    expect(err.message).toContain('₱399.99 declared');

    // The drawer is the only account that owes (400), and the wallet declares more than it hands over.
    const g = await makeStore();
    await verifyDay(g.orgId, g.storeId, g.admin.personId, D1);
    await drawerTook(g, D1, '1000.00');
    const first = await handOver(g, [{ from: 'till', amount: '600.00' }], D1);
    expect(first.variance).toBe('-400.00');
    const masked = await refusal(g, [{ from: 'till', amount: '450.00' }, { from: 'wallet', amount: '10.00', declaredOverage: '100.00' }]);
    expect(masked.message).toContain(`"${await nameOf(g.till)}" still owes ₱400.00`);
  });

  it('the same 400 declared as overage lands with one open +400.00 variance on a real date, and the wallet still settles exactly', async () => {
    const f = await drawerSettledWalletOwes();
    const h = await handOver(f, [{ from: 'till', amount: '400.00', declaredOverage: '400.00' }]);
    expect(h.variance).toBe('400.00');
    expect(h.varianceId).toBeTruthy();
    expect(h.settled).toEqual([]);
    expect([...(await variancesOf(h.id))]).toEqual([{ business_date: D1, amount: '400.00', status: 'open', has_day: true }]);
    expect([...(await allocationsOf(h.id))]).toEqual([]);
    expect(await owedOn(f, D1)).toBe('500.00');

    const w = await handOver(f, [{ from: 'wallet', amount: '500.00' }]);
    expect(w.variance).toBeNull();
    expect([...(await variancesOf(w.id))]).toEqual([]);
    expect(await owedOn(f, D1)).toBe('0.00');
  });

  it('an overage on an account with no owed day goes on the last day the handover covers', async () => {
    const f = await drawerSettledWalletOwes();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D2);
    await walletTook(f, D2, '300.00');
    const h = await handOver(f, [{ from: 'till', amount: '50.00', declaredOverage: '50.00' }]);
    expect([...(await variancesOf(h.id))]).toEqual([{ business_date: D2, amount: '50.00', status: 'open', has_day: true }]);
  });

  const mixedSentence = async (short: string, shortBy: string, over: string, overBy: string) =>
    `"${await nameOf(short)}" is ${shortBy} short and "${await nameOf(over)}" has ${overBy} extra. Record them as two separate handovers, the one with extra first, so each difference is kept.`;

  /** The drawer owes D1's 1,000 and the wallet owes nothing. */
  async function drawerOwes() {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await drawerTook(f, D1, '1000.00');
    return f;
  }
  const SHORT_DRAWER: HandoverLine = { from: 'till', amount: '600.00' };
  const EXTRA_WALLET: HandoverLine = { from: 'wallet', amount: '400.00', declaredOverage: '400.00' };

  it('refuses a short drawer beside extra wallet money that would net to nothing, before anything is written', async () => {
    const f = await drawerOwes();
    const err = await refusal(f, [SHORT_DRAWER, EXTRA_WALLET]);
    const sentence = await mixedSentence(f.till, '₱400.00', f.wallet, '₱400.00');
    expect(err.userMessage).toBe(sentence);
    expect(err.message).toBe(`createRemittance: ${sentence}`);
    expect(await owedOn(f, D1)).toBe('1000.00');
  });

  for (const [order, lines, amounts] of [
    ['drawer first', [SHORT_DRAWER, EXTRA_WALLET], ['-400.00', '400.00']],
    ['wallet first', [EXTRA_WALLET, SHORT_DRAWER], ['400.00', '-400.00']],
  ] as const) {
    it(`the same two as separate handovers, ${order}, keep both differences`, async () => {
      const f = await drawerOwes();
      for (const [i, line] of lines.entries()) {
        const h = await handOver(f, [line]);
        expect(h.variance).toBe(amounts[i]);
        expect([...(await variancesOf(h.id))]).toEqual([{ business_date: D1, amount: amounts[i], status: 'open', has_day: true }]);
      }
    });
  }

  it('refuses a short wallet beside extra drawer money on a day it does not owe, naming the short one first', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D2);
    const [b] = await sql<{ id: string }[]>`
      insert into money_accounts (org_id, store_id, name, instrument, custodian, gl_account_code)
      values (${f.orgId}, ${f.storeId}, 'Second wallet', 'ewallet', 'cashier', '1140') returning id`;
    await walletTook(f, D1, '500.00');
    await postJournal(f.orgId, f.storeId, D2, 'sale', [['1140', '300.00', '0', b!.id], ['4100', '0', '300.00']]);
    const err = await refusal(f, [{ from: 'till', amount: '30.00', declaredOverage: '30.00' }, { from: 'wallet', amount: '400.00' }]);
    expect(err.userMessage).toBe(await mixedSentence(f.wallet, '₱100.00', f.till, '₱30.00'));
  });

  it('two short accounts in one handover keep one summed shortage', async () => {
    const f = await drawerOwes();
    await walletTook(f, D1, '500.00');
    const h = await handOver(f, [{ from: 'till', amount: '900.00' }, { from: 'wallet', amount: '450.00' }]);
    expect(h.variance).toBe('-150.00');
    expect([...(await variancesOf(h.id))]).toEqual([{ business_date: D1, amount: '-150.00', status: 'open', has_day: true }]);
  });

  it('at a float store an overage does not count: the drawer that owes nothing keeps its float', async () => {
    const f = await drawerSettledWalletOwes();
    expect((await refusal(f, [{ from: 'till', amount: '400.00' }])).userMessage).toMatch(/overage/);
    await asOrg(f.orgId, (tx) => setTillFloat(tx, f.admin, { storeId: f.storeId, target: '2000.00' }));
    for (const declaredOverage of [undefined, '400.00']) {
      const err = await refusal(f, [{ from: 'till', amount: '400.00', declaredOverage }]);
      expect(err.userMessage).toContain(`"${await nameOf(f.till)}" still owes ₱0.00`);
      expect(err.userMessage).not.toMatch(/overage|declare/i);
    }
    // More than the drawer ever took in (1,000): never told to declare an overage that would then be refused.
    await walletTook(f, D1, '900.00');
    expect((await refusal(f, [{ from: 'till', amount: '1200.00' }])).message).not.toMatch(/overage|declare/i);
    const w = await handOver(f, [{ from: 'wallet', amount: '1400.00' }]);
    expect(w.variance).toBeNull();
  });

  it('while a later day waits an overage does not count: the drawer cannot hand over day 2 cash through day 1', async () => {
    const f = await drawerSettledWalletOwes();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D2);
    await drawerTook(f, D2, '400.00');
    for (const declaredOverage of [undefined, '400.00']) {
      const err = await refusal(f, [{ from: 'till', amount: '400.00', declaredOverage }], D2, D1);
      expect(err.userMessage).toContain(`"${await nameOf(f.till)}" still owes ₱0.00`);
      expect(err.userMessage).toMatch(/later days are still waiting.*choose a later day/i);
      expect(err.userMessage).not.toMatch(/overage|declare/i);
    }
    // The way out the sentence names: through day 2 the drawer's 400 settles its own day.
    const h = await asOrg(f.orgId, (tx) => handOverIn(tx, f, [{ from: 'till', amount: '400.00' }], D2, D2));
    expect(h.settled).toEqual([{ businessDate: D2, amount: '400.00' }]);
    expect(h.variance).toBeNull();
  });

  it('an old row with no account comes off the drawer first, so the wallet settles its own 300 exactly', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await drawerTook(f, D1, '1000.00');
    await walletTook(f, D1, '300.00');
    await oldRow(f, D1, '1000.00');
    expect(await owedOn(f, D1)).toBe('300.00');

    const err = await refusal(f, [{ from: 'till', amount: '300.00' }]);
    expect(err.message).toContain(`"${await nameOf(f.till)}" still owes ₱0.00`);

    const h = await handOver(f, [{ from: 'wallet', amount: '300.00' }]);
    expect(h.variance).toBeNull();
    expect([...(await variancesOf(h.id))]).toEqual([]);
    expect([...(await allocationsOf(h.id))]).toEqual([{ business_date: D1, account: f.wallet, amount: '300.00' }]);
    expect(await owedOn(f, D1)).toBe('0.00');
  });

  it('as before: both accounts in one handover settle exactly, and a short one leaves one open shortage', async () => {
    const f = await makeStore();
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D1);
    await verifyDay(f.orgId, f.storeId, f.admin.personId, D2);
    await drawerTook(f, D1, '1000.00');
    await walletTook(f, D1, '500.00');
    await drawerTook(f, D2, '700.00');
    const both = await handOver(f, [{ from: 'till', amount: '1000.00' }, { from: 'wallet', amount: '500.00' }], D1);
    expect(both.variance).toBeNull();
    expect(both.settled).toEqual([{ businessDate: D1, amount: '1500.00' }]);
    expect([...(await allocationsOf(both.id))]).toEqual([
      { business_date: D1, account: f.till, amount: '1000.00' },
      { business_date: D1, account: f.wallet, amount: '500.00' },
    ]);

    const short = await handOver(f, [{ from: 'till', amount: '650.00' }]);
    expect(short.variance).toBe('-50.00');
    expect([...(await variancesOf(short.id))]).toEqual([{ business_date: D2, amount: '-50.00', status: 'open', has_day: true }]);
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
