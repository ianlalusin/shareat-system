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

import { closeDb } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { buildKit } from '../../src/ask-erp/tools';
import { runnerFor } from './t641-ask-world';
import { BOOKS, NOT_YOURS, TODAY, run, world as makeLedgerWorld } from './t706-ask-world';

const sql = postgres(url, { max: 6 });
const world = (tag: string) => makeLedgerWorld(sql, tag);
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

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
