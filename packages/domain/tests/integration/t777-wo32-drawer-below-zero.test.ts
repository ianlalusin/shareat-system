import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/** T-777 WO-32 / DEF-1103: each cashier account stands alone in what a day owes. docs/tasks/777-wo-32-drawer-below-zero.md. */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, findingsRepo, remittanceRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { type Actor } from '@shareat/auth';
import {
  createMoneyTransfer,
  createRemittance,
  remittanceStateOf,
  resolveRemittanceVariance,
  setStoreCashPolicy,
  setTillFloat,
} from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 10 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const D1 = '2026-01-05';
const D2 = '2026-01-06';
const D3 = '2026-01-07';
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
  const code = uid(`t777wo32-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  const adminId = p!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin')`;
  const [c] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Cashier') returning id`;
  const admin: Actor = { personId: adminId, orgId };
  const base = { orgId, adminId, admin, cashierId: c!.id };
  return { ...base, ...(await store(base, hint)) };
}

async function store(o: { orgId: string; adminId: string; cashierId: string }, hint: string) {
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${o.orgId}, ${uid(hint)}, ${`Store ${hint}`}, '2020-01-01') returning id`;
  const storeId = s!.id;
  for (const person of [o.adminId, o.cashierId]) await sql`insert into person_store_scope (person_id, store_id) values (${person}, ${storeId})`;
  const account = async (instrument: string, custodian: string) => {
    const [a] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = ${instrument} and custodian = ${custodian} and is_foundation`;
    return a!.id;
  };
  return {
    storeId,
    till: await account('cash', 'cashier'),
    safe: await account('cash', 'office'),
    wallet: await account('ewallet', 'cashier'),
    officeWallet: await account('ewallet', 'office'),
  };
}
type F = Awaited<ReturnType<typeof fixture>>;

async function secondWallet(f: F, name: string) {
  const [a] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian)
    values (${f.orgId}, ${f.storeId}, ${name}, 'ewallet', '1140', 'cashier') returning id`;
  return a!.id;
}

async function verified(f: F, date: string) {
  await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
    values (${f.orgId}, ${f.storeId}, ${date}, 'verified', '0', '0', '0', ${f.adminId})`;
}

/** A balanced posted entry: the drawer (`wallet` null) or a wallet, moved by a signed amount. */
async function move(f: F, date: string, amount: string, wallet: string | null = null) {
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId} limit 1`;
  const positive = !amount.startsWith('-');
  const abs = amount.replace('-', '');
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${f.orgId}, ${date}, ${period!.id}, ${positive ? 'sale' : 'expense'}, ${uid('src')}, 'draft') returning id`;
    const accountId = async (code: string) =>
      (await tx<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = ${code}`)[0]!.id;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id)
      values (${e!.id}, 1, ${await accountId(wallet ? '1140' : '1110')}, ${f.storeId}, ${positive ? abs : '0'}, ${positive ? '0' : abs},
              ${wallet ? 'money_account' : null}, ${wallet})`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit)
      values (${e!.id}, 2, ${await accountId(positive ? '4100' : '6160')}, ${f.storeId}, ${positive ? '0' : abs}, ${positive ? abs : '0'})`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
}

const reports = (f: F) => asOrg(f.orgId, (tx) => remittanceRepo.endDayReports(tx, f.orgId, { storeId: f.storeId, upTo: '2026-01-31' }));
const day = async (f: F, date: string) => (await reports(f)).find((r) => r.businessDate === date)!;
const stateOn = async (f: F, date: string) => remittanceStateOf(await day(f, date));

type Line = { from: string; to: string; amount: string };
const hand = (f: F, lines: Line[]) =>
  asOrg(f.orgId, (tx) =>
    createRemittance(tx, f.admin, {
      storeId: f.storeId,
      remittedOn: HANDED_ON,
      lines: lines.map((l) => ({ fromMoneyAccountId: l.from, toMoneyAccountId: l.to, amount: l.amount })),
    }),
  );
const online = (f: F, amount: string, from = f.wallet): Line => ({ from, to: f.officeWallet, amount });
const cash = (f: F, amount: string): Line => ({ from: f.till, to: f.safe, amount });
const written = async (f: F) => (await sql<{ n: string }[]>`select count(*)::text as n from remittances where org_id = ${f.orgId}`)[0]!.n;

/** Drawer -5,000 and wallet +20,000 on a verified D1. */
async function mixed(hint: string) {
  const f = await fixture(hint);
  await verified(f, D1);
  await move(f, D1, '-5000.00');
  await move(f, D1, '20000.00', f.wallet);
  return f;
}

describe('WO-32: a drawer below zero does not lower what a wallet owes', () => {
  it('owes all 20,000 online; handing it over has no variance and the day reads Remitted', async () => {
    const f = await mixed('all');
    expect(await day(f, D1)).toMatchObject({
      movement: '15000.00',
      due: '20000.00',
      shortfall: '5000.00',
      owed: '20000.00',
      shortAccounts: [{ name: null, amount: '5000.00' }],
    });
    const r = await hand(f, [online(f, '20000.00')]);
    expect(r.settled).toEqual([{ businessDate: D1, amount: '20000.00' }]);
    expect(r.variance).toBeNull();
    expect((await day(f, D1)).owed).toBe('0.00');
    expect(await stateOn(f, D1)).toBe('remitted');
  });

  it('15,000 handed over is 5,000 short on that day, and charging it closes the day', async () => {
    const f = await mixed('short');
    const r = await hand(f, [online(f, '15000.00')]);
    expect(r.variance).toBe('-5000.00');
    expect(await day(f, D1)).toMatchObject({ owed: '5000.00' });
    expect(await stateOn(f, D1)).toBe('partially_remitted');
    await asOrg(f.orgId, (tx) =>
      resolveRemittanceVariance(tx, f.admin, { varianceId: r.varianceId!, action: 'charge', personId: f.cashierId, on: '2026-01-12' }),
    );
    expect((await day(f, D1)).owed).toBe('0.00');
  });

  it('a day that nets to nothing is still listed and owes the wallet', async () => {
    const f = await fixture('netzero');
    await verified(f, D1);
    await move(f, D1, '-5000.00');
    await move(f, D1, '5000.00', f.wallet);
    expect(await day(f, D1)).toMatchObject({ movement: '0.00', due: '5000.00', shortfall: '5000.00', owed: '5000.00' });
    expect(await stateOn(f, D1)).toBe('unremitted');
  });

  it("a shortfall on day 1 does not lower what day 2's cash may hand over", async () => {
    const f = await mixed('twodays');
    await verified(f, D2);
    await move(f, D2, '30000.00');
    await expect(hand(f, [cash(f, '30000.01'), online(f, '19999.99')])).rejects.toThrow(/only took in ₱30,000\.00/);
    expect(await written(f)).toBe('0');
    const r = await hand(f, [cash(f, '30000.00'), online(f, '20000.00')]);
    expect(r.variance).toBeNull();
    expect(r.settled).toEqual([
      { businessDate: D1, amount: '20000.00' },
      { businessDate: D2, amount: '30000.00' },
    ]);
  });

  it('two wallets, one below zero: the other owes all of its own', async () => {
    const f = await fixture('wallets');
    const second = await secondWallet(f, 'Second wallet');
    await verified(f, D1);
    await move(f, D1, '8000.00', f.wallet);
    await move(f, D1, '-3000.00', second);
    expect(await day(f, D1)).toMatchObject({
      movement: '5000.00',
      owed: '8000.00',
      shortAccounts: [{ name: 'Second wallet', amount: '3000.00' }],
    });
    const r = await hand(f, [online(f, '8000.00')]);
    expect(r.variance).toBeNull();
  });

  it('cash only, drawer below zero: owes 0.00 and reads Nothing owed', async () => {
    const f = await fixture('cashonly');
    await verified(f, D1);
    await move(f, D1, '-5000.00');
    expect(await day(f, D1)).toMatchObject({ movement: '-5000.00', due: '0.00', shortfall: '5000.00', owed: '0.00' });
    expect(await stateOn(f, D1)).toBe('nothing_owed');
  });

  it('float store: short by the drawer shortfall after the wallet handover, on target after the top up', async () => {
    const f = await fixture('float');
    const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${f.orgId} limit 1`;
    await sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
        values (${f.orgId}, '2026-01-01', ${period!.id}, 'opening_balance', ${uid('src')}, 'draft') returning id`;
      const accountId = async (code: string) =>
        (await tx<{ id: string }[]>`select id from accounts where org_id = ${f.orgId} and code = ${code}`)[0]!.id;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${await accountId('1130')}, ${f.storeId}, '90000.00', '0')`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${await accountId('3900')}, ${f.storeId}, '0', '90000.00')`;
      await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
    });
    const fund = (amount: string, date: string) =>
      asOrg(f.orgId, (tx) =>
        createMoneyTransfer(tx, f.admin, {
          requestId: crypto.randomUUID(),
          fromMoneyAccountId: f.safe,
          toMoneyAccountId: f.till,
          amountOut: amount,
          amountIn: amount,
          transferDate: date,
          notes: 'Top up',
        }),
      );
    await asOrg(f.orgId, (tx) => setTillFloat(tx, f.admin, { storeId: f.storeId, target: '20000.00' }));
    await fund('20000.00', '2026-01-02');
    await verified(f, D1);
    await move(f, D1, '-5000.00');
    await move(f, D1, '20000.00', f.wallet);
    const position = async () =>
      (await asOrg(f.orgId, (tx) => remittanceRepo.tillFloorPosition(tx, f.orgId, { storeId: f.storeId, upTo: '2026-01-31' }))).floatPosition;
    expect(await position()).toBe('15000.00');
    await hand(f, [online(f, '20000.00')]);
    expect(await position()).toBe('15000.00');
    await fund('5000.00', D3);
    expect(await position()).toBe('20000.00');
  });

  it('every read gives the same figures, for every shape, and movement = due - shortfall', async () => {
    const f = await fixture('same');
    const second = await secondWallet(f, 'Second wallet');
    const other = { ...f, ...(await store(f, 'same-two')) };
    const [d4, d5] = ['2026-01-08', '2026-01-09'];
    for (const d of [D1, D2, D3, d4, d5]) await verified(f, d);
    await move(f, D1, '-5000.00');
    await move(f, D1, '20000.00', f.wallet);
    await move(f, D2, '-5000.00');
    await move(f, D2, '5000.00', f.wallet);
    await move(f, D3, '8000.00', f.wallet);
    await move(f, D3, '-3000.00', second);
    await move(f, d4, '-700.00');
    await move(f, d5, '10000.00');
    await move(f, d5, '7000.00', f.wallet);
    await verified(other, D1);
    await move(other, D1, '-100.00');
    await move(other, D1, '400.00', other.wallet);

    const one = await reports(f);
    const two = await reports(other);
    const both = await asOrg(f.orgId, (tx) =>
      remittanceRepo.endDayReportsForStores(tx, f.orgId, { storeIds: [f.storeId, other.storeId], upTo: '2026-01-31' }),
    );
    const only = (id: string) => both.filter((r) => r.storeId === id).map(({ storeId: _s, ...r }) => r);
    expect(only(f.storeId)).toEqual(one);
    expect(only(other.storeId)).toEqual(two);
    expect(one.map((r) => r.owed)).toEqual(['20000.00', '5000.00', '8000.00', '0.00', '17000.00']);
    expect(two.map((r) => r.owed)).toEqual(['400.00']);
    for (const r of [...one, ...two]) expect(Number(r.movement).toFixed(2)).toBe((Number(r.due) - Number(r.shortfall)).toFixed(2));
    expect(one.at(-1)).toMatchObject({ movement: '17000.00', due: '17000.00', shortfall: '0.00', owed: '17000.00', shortAccounts: [] });

    for (const [s, ceiling] of [[f, '1.00'], [other, '1.00']] as const) {
      await asOrg(f.orgId, (tx) => setStoreCashPolicy(tx, f.admin, { storeId: s.storeId, remittanceCadence: 'daily', unremittedCeiling: ceiling }));
    }
    const ceilings = await asOrg(f.orgId, (tx) => findingsRepo.unremittedCeilingBreached(tx, f.orgId));
    const overdue = await asOrg(f.orgId, (tx) => findingsRepo.remittanceOverdue(tx, f.orgId));
    const detail = (list: typeof ceilings, id: string) => list.find((x) => x.storeId === id)!.detail;
    expect(detail(ceilings, f.storeId)).toContain('holding ₱50,000.00 un-remitted');
    expect(detail(ceilings, other.storeId)).toContain('holding ₱400.00 un-remitted');
    expect(detail(overdue, f.storeId)).toContain(`from ${D1}`);
    expect(detail(overdue, f.storeId)).toContain('₱50,000.00 is un-remitted');
  });
});

describe('DEF-1112: Remitted only when no account still owes', () => {
  it('a drawer expense typed after the handover does not hide what a wallet still owes', async () => {
    const f = await fixture('def1112');
    await verified(f, D1);
    await move(f, D1, '10000.00');
    await move(f, D1, '20000.00', f.wallet);
    await hand(f, [cash(f, '10000.00'), online(f, '15000.00')]);
    await move(f, D1, '-6000.00');
    const d = await day(f, D1);
    expect(d).toMatchObject({ due: '24000.00', allocated: '25000.00', owed: '5000.00' });
    expect(remittanceStateOf(d)).toBe('partially_remitted');
  });

  it('an old allocation with no account that covers the whole day still reads Remitted', async () => {
    const f = await mixed('legacy');
    const [r] = await sql<{ id: string }[]>`
      insert into remittances (org_id, store_id, remitted_on, status, created_by)
      values (${f.orgId}, ${f.storeId}, ${D1}, 'posted', ${f.adminId}) returning id`;
    await sql`
      insert into remittance_allocations (remittance_id, business_date, amount, source, from_money_account_id)
      values (${r!.id}, ${D1}, '20000.00', 'cash', null)`;
    expect(await stateOn(f, D1)).toBe('remitted');
  });
});
