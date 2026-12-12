import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-706 R2 - Ask ERP can read the balance sheet and the trial balance, as the asker and only where the asker may open those pages (view_trial_balance, org-scoped: admin and
 * super admin; never a manager). Real Postgres, a posted fixture ledger, the tool layer called directly. No network.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { toBusinessDate } from '@shareat/core/datetime';
import { buildKit } from '../../src/ask-erp/tools';
import { makeWorld, readyHub, runnerFor, uniq, type World } from './t641-ask-world';

const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const TODAY = toBusinessDate();
const NOT_YOURS = /not one of the stores you have access to/;
const BOOKS = ['balanceSheet', 'trialBalance'] as const;

async function accountId(orgId: string, code: string): Promise<string> {
  const [r] = await sql<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = ${code}`;
  return r!.id;
}

/** Store A sold 1,000.00 for cash and store B 500.00 (both posted today), so the books hold 1,500.00 and each store a figure of its own. */
async function world(tag: string): Promise<World & { adminA: Actor }> {
  const w = await makeWorld(sql, tag);
  await readyHub(w);
  await seedChartOfAccounts(sql, w.orgId);
  const y = Number(TODAY.slice(0, 4));
  const mo = Number(TODAY.slice(5, 7));
  const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  const [period] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${w.orgId}, ${`${TODAY.slice(0, 7)}-01`}, ${last}, 'open') returning id`;
  const cash = await accountId(w.orgId, '1110');
  const sales = await accountId(w.orgId, '4100');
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

type Json = Record<string, unknown> & { refused?: boolean; message?: string; stores?: string[] };
const run = async (w: World, who: Actor, name: string, args: Record<string, unknown> = {}): Promise<{ r: Json; sources: { label: string; href: string }[] }> => {
  const kit = await buildKit(runnerFor(w.orgId), who, TODAY);
  const r = JSON.parse(await kit.run({ id: 'x', name, args })) as Json;
  return { r, sources: kit.sources() };
};

describe('T-706 R2: the books, read as the asker', () => {
  it('only a person who holds view_trial_balance is OFFERED them: admin and super admin yes; a manager, even one at every store, and staff no [kills: books offered to a manager]', async () => {
    const w = await world('offered');
    const offered = async (a: Actor) => (await buildKit(runnerFor(w.orgId), a, TODAY)).defs.map((d) => d.name).filter((n) => (BOOKS as readonly string[]).includes(n)).sort();
    expect(await offered(w.sup)).toEqual(['balanceSheet', 'trialBalance']);
    expect(await offered(w.admin)).toEqual(['balanceSheet', 'trialBalance']);
    expect(await offered(w.adminA)).toEqual(['balanceSheet', 'trialBalance']);
    expect(await offered(w.manager)).toEqual([]);
    expect(await offered(w.managerBoth)).toEqual([]);
    expect(await offered(w.staff)).toEqual([]);
  });

  it('a manager or staff member who calls them anyway is refused in a sentence with no figure, and no source link is shown [kills: offering as the only lock]', async () => {
    const w = await world('refused');
    for (const who of [w.manager, w.managerBoth, w.staff]) {
      for (const name of BOOKS) {
        const { r, sources } = await run(w, who, name);
        expect(r.refused, name).toBe(true);
        expect(JSON.stringify(r), name).not.toContain('₱');
        expect(sources, name).toEqual([]);
      }
    }
  });

  it('balanceSheet: the whole company ties at 1,500.00 and the difference is zero; the screen is the source [kills: wrong totals, difference not shown]', async () => {
    const w = await world('bs');
    const { r, sources } = await run(w, w.admin, 'balanceSheet');
    expect(r).toMatchObject({ stores: ['All stores'], asOf: TODAY, totalAssets: '₱1,500.00', liabilitiesPlusEquity: '₱1,500.00', difference: '₱0.00', ties: true });
    expect(r.biggestAssets).toEqual([{ account: expect.any(String), amount: '₱1,500.00' }]);
    expect(sources).toEqual([{ label: 'Balance sheet', href: `/reports/balance-sheet?asOf=${TODAY}` }]);
  });

  it('balanceSheet: an earlier date and a bad date [kills: asOf ignored]', async () => {
    const w = await world('bs-asof');
    expect((await run(w, w.admin, 'balanceSheet', { asOf: '2020-01-31' })).r).toMatchObject({ asOf: '2020-01-31', totalAssets: '₱0.00', ties: true });
    const bad = (await run(w, w.admin, 'balanceSheet', { asOf: '2026-02-30' })).r;
    expect(bad.refused).toBe(true);
    expect(bad.message).toMatch(/real calendar dates/i);
  });

  it('trialBalance: total debit and total credit tie at 1,500.00 for the month, and the largest accounts are named [kills: wrong period or totals]', async () => {
    const w = await world('tb');
    const { r, sources } = await run(w, w.sup, 'trialBalance');
    expect(r).toMatchObject({ stores: ['All stores'], totalDebit: '₱1,500.00', totalCredit: '₱1,500.00', difference: '₱0.00', ties: true, accountCount: 2 });
    expect((r.largestBalances as { code: string }[]).map((l) => l.code).sort()).toEqual(['1110', '4100']);
    expect(sources).toEqual([{ label: 'Trial balance', href: `/reports/trial-balance?from=${TODAY.slice(0, 7)}-01&to=${TODAY}` }]);
    expect((await run(w, w.sup, 'trialBalance', { from: '2020-01-01', to: '2020-01-31' })).r).toMatchObject({ totalDebit: '₱0.00', accountCount: 0 });
  });

  it('an administrator who holds store A only reads store A\'s books, never the whole company\'s [kills: a wider read than the page gives them]', async () => {
    const w = await world('scoped');
    const bs = (await run(w, w.adminA, 'balanceSheet')).r;
    expect(bs.stores).toHaveLength(1);
    expect(bs.stores?.[0]).toContain('Test Store A');
    expect(bs).toMatchObject({ totalAssets: '₱1,000.00', ties: true });
    const tb = (await run(w, w.adminA, 'trialBalance')).r;
    expect(tb).toMatchObject({ totalDebit: '₱1,000.00', totalCredit: '₱1,000.00' });
    expect((await run(w, w.adminA, 'balanceSheet', { store: 'Test Store A' })).sources[0]?.href).toBe(`/reports/balance-sheet?asOf=${TODAY}&store=${w.storeA}`);
  });

  it('a store outside the asker\'s scope is refused as "not one of yours", for both tools, by name, by id, and for another company\'s store [kills: pickStores removed from a books tool]', async () => {
    const w = await world('outofscope');
    for (const name of BOOKS) {
      for (const store of ['Test Store B', w.storeB]) {
        const { r } = await run(w, w.adminA, name, { store });
        expect(r.refused, `${name} ${store}`).toBe(true);
        expect(r.message, name).toMatch(NOT_YOURS);
        expect(JSON.stringify(r)).not.toContain('₱');
      }
      for (const store of [w.other.storeX, 'Other Org Store X']) {
        const { r } = await run(w, w.admin, name, { store });
        expect(r.refused, `${name} ${store}`).toBe(true);
        expect(r.message, name).toMatch(NOT_YOURS);
      }
    }
  });
});
