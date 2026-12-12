import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-706 R3 (money reports) - cash flow, AP aging and AR aging in Ask ERP, each gated by exactly the capability of the page it mirrors (view_financial_reports, store-scoped), read for the
 * stores the asker holds, and the AR tool also asks for the screen's second gate (record_ar_collection at every store reported on). Real Postgres, no network.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { closeDb } from '@shareat/db';
import type { Actor } from '@shareat/auth';
import { buildKit } from '../../src/ask-erp/tools';
import { runnerFor } from './t641-ask-world';
import { NOT_YOURS, TODAY, run, world as makeLedgerWorld } from './t706-ask-world';

const sql = postgres(url, { max: 6 });
const world = (tag: string) => makeLedgerWorld(sql, tag);
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const MONEY = ['cashFlow', 'apAging', 'arAging'] as const;
const MONTH_START = `${TODAY.slice(0, 7)}-01`;

describe('T-706 R3: cash flow and aging, read as the asker', () => {
  it('a manager, an admin and a super admin are offered all three; staff none [kills: a tool offered to the wrong people]', async () => {
    const w = await world('m-offered');
    const offered = async (a: Actor) => (await buildKit(runnerFor(w.orgId), a, TODAY)).defs.map((d) => d.name).filter((n) => (MONEY as readonly string[]).includes(n)).sort();
    const all = ['apAging', 'arAging', 'cashFlow'];
    for (const who of [w.manager, w.managerBoth, w.admin, w.sup, w.adminA]) expect(await offered(who)).toEqual(all);
    expect(await offered(w.staff)).toEqual([]);
  });

  it('staff who call them anyway are refused in a sentence with no figure and no source [kills: offering as the only lock]', async () => {
    const w = await world('m-refused');
    for (const name of MONEY) {
      const { r, sources } = await run(w, w.staff, name);
      expect(r.refused, name).toBe(true);
      expect(JSON.stringify(r), name).not.toContain('₱');
      expect(sources, name).toEqual([]);
    }
  });

  it('cashFlow: all stores 1,500.00 for the month; a one-store manager gets that store\'s 1,000.00 only; the screen is the source [kills: wrong period, scope or total]', async () => {
    const w = await world('m-cash');
    const all = await run(w, w.managerBoth, 'cashFlow');
    expect(all.r).toMatchObject({ stores: ['All stores'], period: { from: MONTH_START, to: TODAY }, netChangeInCash: '₱1,500.00', actualChangeInCashBalances: '₱1,500.00', reconcilesWithCashBalances: true });
    expect(all.sources).toEqual([{ label: 'Cash flow', href: `/reports/cash-flow?from=${MONTH_START}&to=${TODAY}` }]);
    const one = (await run(w, w.manager, 'cashFlow')).r;
    expect(one.stores).toHaveLength(1);
    expect(one.stores?.[0]).toContain('Test Store A');
    expect(one).toMatchObject({ netChangeInCash: '₱1,000.00' });
  });

  it('apAging and arAging: nothing owed on the fixture ledger, and each says it agrees with the books; the date is real or refused [kills: asOf ignored]', async () => {
    const w = await world('m-aging');
    const ap = await run(w, w.manager, 'apAging', { asOf: '2026-12-01' });
    expect(ap.r).toMatchObject({ asOf: '2026-12-01', agreesWithBooks: true, supplierCount: 0, owedToSuppliers: { total: '₱0.00' } });
    expect(ap.sources[0]?.href).toBe(`/reports/ap-aging?asOf=2026-12-01&store=${w.storeA}`);
    const ar = await run(w, w.manager, 'arAging');
    expect(ar.r).toMatchObject({ asOf: TODAY, customersAgreeWithBooks: true, customersWithBalance: 0, owedByCustomers: { total: '₱0.00' }, platformsAgreeWithBooks: true });
    for (const name of ['apAging', 'arAging']) {
      const bad = (await run(w, w.manager, name, { asOf: '2026-02-30' })).r;
      expect(bad.refused, name).toBe(true);
      expect(bad.message, name).toMatch(/real calendar dates/i);
    }
  });

  it('a store outside the asker\'s scope, or another company\'s, is "not one of yours" for all three [kills: pickStores removed from a money tool]', async () => {
    const w = await world('m-scope');
    for (const name of MONEY) {
      for (const store of ['Test Store B', w.storeB, w.other.storeX, 'Other Org Store X']) {
        const { r } = await run(w, w.manager, name, { store });
        expect(r.refused, `${name} ${store}`).toBe(true);
        expect(r.message, `${name} ${store}`).toMatch(NOT_YOURS);
        expect(JSON.stringify(r)).not.toContain('₱');
      }
    }
  });

  it('AR aging also needs record_ar_collection, as its screen does: a person who may read reports but not collect receivables is refused it and still gets AP aging [kills: the second gate dropped]', async () => {
    const w = await world('m-ar-gate');
    // staff hold neither word by role; the owner grants the report word only
    await sql`insert into person_grants (person_id, grant_name) values (${w.staff.personId}, 'use_ask_erp')`;
    await sql`insert into person_grants (person_id, grant_name) values (${w.staff.personId}, 'view_financial_reports')`;
    const ar = await run(w, w.staff, 'arAging');
    expect(ar.r.refused).toBe(true);
    expect(JSON.stringify(ar.r)).not.toContain('₱');
    expect(ar.sources).toEqual([]);
    const ap = await run(w, w.staff, 'apAging');
    expect(ap.r.refused, JSON.stringify(ap.r)).toBeUndefined();
    expect(ap.r).toMatchObject({ agreesWithBooks: true });
  });
});
