import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-754 S4 (audit S-18, DEF-1056) - a till shortage is charged only to someone the Till screen's person picker offers for the count's own store
 * (`personsRepo.listActingPersons`, current staff there). Mutant: drop the picker check in `chargeTillShortage` and the store-B case goes red (it posts).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, tillShiftsRepo, transaction, APP_ROLE, type Tx } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { chargeTillShortage, closeTillShift, openTillShift, recordTillCount } from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

/** A refusal's plain sentence is its `userMessage`; the error message is the raw diagnostic. */
async function expectSentence(attempt: Promise<unknown>, sentence: RegExp): Promise<void> {
  const err = await attempt.then(() => null, (e: unknown) => e ?? new Error('rejected with nothing'));
  expect(err, 'the call was not refused').not.toBeNull();
  expect((err as { userMessage?: string }).userMessage).toMatch(sentence);
}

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

async function fixture() {
  const code = uid('t754s4');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const mkStore = async (n: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`;
    return s!.id;
  };
  const storeA = await mkStore('a');
  const storeB = await mkStore('b');
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const mkPerson = async (name: string, role: string, scopeStore: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${scopeStore})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin A', 'admin', storeA);
  const workerA = await mkPerson('Worker A', 'staff', storeA);
  const workerB = await mkPerson('Worker B', 'staff', storeB);
  const mkEmp = async (personId: string, storeId: string) => {
    await sql`
      insert into employments (org_id, person_id, store_id, staff_code, started_on, employment_status, created_by)
      values (${orgId}, ${personId}, ${storeId}, ${`SE-${Date.now()}${Math.floor(Math.random() * 1e9)}`}, '2026-01-01', 'regular', ${adminId})`;
  };
  await mkEmp(workerA, storeA);
  await mkEmp(workerB, storeB);
  const [drawer] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeA} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  const admin: Actor = { personId: adminId, orgId };

  // A short count at store A.
  const [period] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} limit 1`;
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, '2026-01-06', ${period!.id}, 'sale', ${uid('src')}, 'draft') returning id`;
    const [cash] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '1110'`;
    const [rev] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '4100'`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash!.id}, ${storeA}, '10000.00', '0')`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${rev!.id}, ${storeA}, '0', '10000.00')`;
    await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
  });
  const { shiftId } = await asOrg(orgId, (tx) => openTillShift(tx, admin, { storeId: storeA, businessDate: '2026-01-06' }));
  await asOrg(orgId, (tx) => recordTillCount(tx, admin, { shiftId, moment: 'close', counts: [{ moneyAccountId: drawer!.id, counted: '9850.00' }] }));
  await asOrg(orgId, (tx) => closeTillShift(tx, admin, { shiftId }));
  const [line] = await asOrg(orgId, (tx) => tillShiftsRepo.countsFor(tx, shiftId));
  return { orgId, admin, workerA, workerB, countLineId: line!.id };
}

const charges = async (orgId: string) =>
  (await sql<{ n: string }[]>`select count(*)::text as n from journal_entries where org_id = ${orgId} and source_type = 'tillcountshortage'`)[0]!.n;

describe('T-754 S4 chargeTillShortage only charges someone who works at the count\'s store', () => {
  it('refuses a person employed only at store B for a store-A count, and posts nothing', async () => {
    const f = await fixture();
    await expectSentence(asOrg(f.orgId, (tx) => chargeTillShortage(tx, f.admin, { countLineId: f.countLineId, personId: f.workerB })), /That person does not work at this store - choose someone from the list\./);
    expect(await charges(f.orgId)).toBe('0');
  });

  it('still charges a person employed at the count\'s store', async () => {
    const f = await fixture();
    const out = await asOrg(f.orgId, (tx) => chargeTillShortage(tx, f.admin, { countLineId: f.countLineId, personId: f.workerA }));
    expect(out.posted).toBe(true);
    expect(await charges(f.orgId)).toBe('1');
  });

  it('refuses a person whose employment at the store has ended, as the picker no longer offers them', async () => {
    const f = await fixture();
    await sql`update employments set ended_on = '2026-01-03', employment_status = 'resigned' where person_id = ${f.workerA}`;
    await expectSentence(asOrg(f.orgId, (tx) => chargeTillShortage(tx, f.admin, { countLineId: f.countLineId, personId: f.workerA })), /That person does not work at this store/);
    expect(await charges(f.orgId)).toBe('0');
  });
});
