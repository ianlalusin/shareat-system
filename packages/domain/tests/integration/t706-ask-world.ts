/**
 * T-706 - the shared fixture for the Ask ERP report tests: the T-641 world plus a chart of accounts, a posted ledger (store A 1,000.00 and store B 500.00 of cash sales, today), and an
 * administrator who holds store A only. Not a test file.
 */
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import type postgres from 'postgres';
import type { Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { buildKit } from '../../src/ask-erp/tools';
import { makeWorld, readyHub, runnerFor, uniq, type World } from './t641-ask-world';

type Sql = ReturnType<typeof postgres>;
export const TODAY = toBusinessDate();
export const NOT_YOURS = /not one of the stores you have access to/;
export const BOOKS = ['balanceSheet', 'trialBalance'] as const;

async function accountId(sql: Sql, orgId: string, code: string): Promise<string> {
  const [r] = await sql<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
  return r!.id;
}

/** Store A sold 1,000.00 for cash and store B 500.00 (both posted today), so the books hold 1,500.00 and each store a figure of its own. */
export async function world(sql: Sql, tag: string): Promise<World & { adminA: Actor }> {
  const w = await makeWorld(sql, tag);
  await readyHub(w);
  await seedChartOfAccounts(sql, w.orgId);
  const y = Number(TODAY.slice(0, 4));
  const mo = Number(TODAY.slice(5, 7));
  const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  const [period] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${w.orgId}, ${`${TODAY.slice(0, 7)}-01`}, ${last}, 'open') returning id`;
  const cash = await accountId(sql, w.orgId, '1110');
  const sales = await accountId(sql, w.orgId, '4100');
  for (const [store, amount] of [[w.storeA, '1000.00'], [w.storeB, '500.00']] as const) {
    await sql.begin(async (trx) => {
      const [e] = await trx<{ id: string }[]>`insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status) values (${w.orgId}, ${TODAY}, ${period!.id}, 'test', ${uniq('src')}, 'draft') returning id`;
      await trx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash}, ${store}, ${amount}, '0')`;
      await trx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${sales}, ${store}, '0', ${amount})`;
      await trx`update journal_entries set status = 'posted', posted_at = now() where id = ${e!.id}`;
    });
  }
  // an administrator who holds store A only
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Ana Admin-A') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${w.storeA})`;
  return { ...w, adminA: { personId: p!.id, orgId: w.orgId } };
}

export type Json = Record<string, unknown> & { refused?: boolean; message?: string; stores?: string[] };
export const run = async (w: World, who: Actor, name: string, args: Record<string, unknown> = {}): Promise<{ r: Json; sources: { label: string; href: string }[] }> => {
  const kit = await buildKit(runnerFor(w.orgId), who, TODAY);
  const r = JSON.parse(await kit.run({ id: 'x', name, args })) as Json;
  return { r, sources: kit.sources() };
};

