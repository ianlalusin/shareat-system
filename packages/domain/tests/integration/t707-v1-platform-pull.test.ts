import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-707 - the v1 ERP's typed Grab/Foodpanda daily totals are pulled with the POS day import (Ian, 13 Dec 2026, option A).
 * Every leg injects a FAKE `V1ErpReader`; nothing here touches Firestore.
 *
 *  (1) pulls Grab + Foodpanda into an imported day (the v1 floats become exact pesos), audited, and says so
 *  (2) a channel v1 marked "no sales" lands as a ticked "no sales" row
 *  (3) a channel already typed in v2 is KEPT (the amount stays), the other is pulled, and the result names the kept one
 *  (4) a verified / legacy_typed day takes no pull (said); a missing v1 day writes nothing (said)
 *  (5) a reader that throws never fails the POS import: the day is saved, no platform rows, the plain message
 *  (6) a v1 channel that is not mapped is ignored; a mapped channel v1 left blank is skipped
 *  (7) the mapping save: authorised / refused (each rule) / audited
 *  (8) the table: RLS is forced, one v1 channel per store, the v1 store id is held by one store only
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { AuthorizationError, type Actor } from '@shareat/auth';
import { importSalesDay, reimportSalesDay } from '../../src/sales-days/import';
import { editSalesDay } from '../../src/sales-days/edit';
import { applyV1Platform, buildPlatformRows } from '../../src/sales-days/v1-platform-pull';
import { saveV1ErpLink } from '../../src/pos/v1-erp-link';
import { V1ErpUnavailableError, type V1ErpReader, type V1ErpSalesDay } from '../../src/pos/v1-erp-feed';
import { linkTestStore, seedTestTenders, stubFetchers } from './_fixtures/pos-day';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 8 });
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
const actorOf = (orgId: string, personId: string): Actor => ({ personId, orgId });
const sentence = (e: unknown): string => String((e as { userMessage?: string }).userMessage ?? (e as Error).message);
async function refusalOf(p: Promise<unknown>): Promise<unknown> {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'the call must refuse').toBeInstanceOf(Error);
  return err;
}

const V1_GRAB = 'v1-grab-channel';
const V1_FP = 'v1-foodpanda-channel';
const D10 = '2026-01-10';
const D11 = '2026-01-11';

async function fixture(hint: string) {
  const code = uid(`t707-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const mkStore = async (name: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('st')}, ${name}) returning id`)[0]!.id;
  const storeId = await mkStore('Lipa');
  const store2Id = await mkStore('Malvar');
  const mkPerson = async (name: string, role: string, stores: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin', [storeId, store2Id]);
  const staffId = await mkPerson('Plain Staff', 'staff', [storeId]);
  const mkChannel = async (sid: string, name: string, remitted: boolean, platform: string | null) =>
    (await sql<{ id: string }[]>`
      insert into sales_channels (org_id, store_id, name, is_remitted_daily, receivable_account_code, platform)
      values (${orgId}, ${sid}, ${name}, ${remitted}, ${remitted ? null : '1220'}, ${platform}) returning id`)[0]!.id;
  const walkInId = await mkChannel(storeId, 'Walk-in', true, null);
  const grabId = await mkChannel(storeId, 'Grab', false, null);
  const foodpandaId = await mkChannel(storeId, 'Foodpanda', false, null);
  const malvarGrabId = await mkChannel(store2Id, 'Grab', false, null);
  const [gcash] = await sql<{ id: string }[]>`
    insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian)
    values (${orgId}, ${storeId}, 'GCash - Lipa', 'ewallet', '1140', 'cashier') returning id`;
  const { linkId } = await linkTestStore(sql, { orgId, storeId, channelId: walkInId, createdBy: adminId });
  await seedTestTenders(sql, { orgId, storeId, walletAccountId: gcash!.id });
  return { v1Store: uid('v1-store'), orgId, storeId, store2Id, walkInId, grabId, foodpandaId, malvarGrabId, linkId, admin: actorOf(orgId, adminId), staff: actorOf(orgId, staffId), adminId };
}
type F = Awaited<ReturnType<typeof fixture>>;

/** The store's v1 settings set by raw SQL (the screen's action is tested in (7)). */
async function mapV1(f: F, links: [string, string][] = [[V1_GRAB, f.grabId], [V1_FP, f.foodpandaId]]) {
  await sql`update pos_v1_store_links set v1_erp_store_id = ${f.v1Store} where id = ${f.linkId}`;
  for (const [v1, v2] of links) {
    await sql`insert into v1_erp_channel_links (org_id, store_id, v1_channel_id, sales_channel_id, created_by) values (${f.orgId}, ${f.storeId}, ${v1}, ${v2}, ${f.adminId})`;
  }
}

function fakeReader(day: V1ErpSalesDay | null | Error): { reader: V1ErpReader; calls: { v1StoreId: string; date: string }[] } {
  const calls: { v1StoreId: string; date: string }[] = [];
  return {
    calls,
    reader: {
      async salesDay(v1StoreId, date) {
        calls.push({ v1StoreId, date });
        if (day instanceof Error) throw day;
        return day;
      },
      async storeChannels() {
        return [];
      },
    },
  };
}

async function importDay(f: F, date: string, reader: V1ErpReader | null) {
  const stub = stubFetchers();
  return asOrg(f.orgId, (tx) =>
    importSalesDay(tx, f.admin, { storeId: f.storeId, businessDate: date }, { ...stub.fetchers, v1Erp: reader }),
  );
}
const platformRows = (dayId: string) => sql<{ channel_id: string; amount: string; no_sales: boolean }[]>`
  select c.channel_id, c.amount, c.no_sales from sales_day_channels c join sales_channels s on s.id = c.channel_id
   where c.sales_day_id = ${dayId} and s.is_remitted_daily = false order by s.name`;

describe('T-707 (1) the day import pulls the v1 ERP Grab and Foodpanda totals', () => {
  it('writes exact pesos for both channels, audits it, and says what was pulled', async () => {
    const f = await fixture('pull');
    await mapV1(f);
    const { reader, calls } = fakeReader({ breakdown: { [V1_GRAB]: 1234.5, [V1_FP]: 800 }, noSales: [] });
    const res = await importDay(f, D10, reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(calls, 'v1 was asked once, for the v1 store and the date').toEqual([{ v1StoreId: f.v1Store, date: D10 }]);
    expect(await platformRows(res.id)).toEqual([
      { channel_id: f.foodpandaId, amount: '800.00', no_sales: false },
      { channel_id: f.grabId, amount: '1234.50', no_sales: false },
    ]);
    expect(res.platform?.status).toBe('pulled');
    expect(res.platform?.message).toContain('Grab');
    expect(res.platform?.message).toContain('Foodpanda');
    const audit = await sql`select 1 from audit_log where entity_id = ${res.id} and action = 'set_platform_sales'`;
    expect(audit).toHaveLength(1);
  });

  it('a store with no v1 store id, or no reader, answers exactly as before (no platform part, v1 never asked)', async () => {
    const f = await fixture('off');
    const { reader, calls } = fakeReader({ breakdown: { [V1_GRAB]: 99 }, noSales: [] });
    const noId = await importDay(f, D10, reader); // not mapped at all
    if ('notFound' in noId) throw new Error('unexpected');
    expect(noId.platform).toBeUndefined();
    expect(calls).toEqual([]);
    await mapV1(f);
    const noReader = await importDay(f, D11, null);
    if ('notFound' in noReader) throw new Error('unexpected');
    expect(noReader.platform).toBeUndefined();
    expect(await platformRows(noReader.id)).toEqual([]);
  });
});

describe('T-720 a v1 store id saved with no channel pick is not silent', () => {
  it('the import saves the POS day and says to pick the channels and Save; v1 is never asked; once a channel is saved it pulls [kills: a silent null for an unmapped store]', async () => {
    const f = await fixture('unmapped');
    await sql`update pos_v1_store_links set v1_erp_store_id = ${f.v1Store} where id = ${f.linkId}`; // the id saved, no channel row
    const { reader, calls } = fakeReader({ breakdown: { [V1_GRAB]: 99 }, noSales: [] });
    const res = await importDay(f, D10, reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(res.platform).toEqual({
      status: 'skipped', pulled: [], kept: [],
      message: 'Grab/Foodpanda totals not pulled: pick which channel each old ERP channel goes to in Settings → Old POS link, then Save.',
    });
    expect(calls).toEqual([]);
    expect(await platformRows(res.id)).toEqual([]);
    await sql`insert into v1_erp_channel_links (org_id, store_id, v1_channel_id, sales_channel_id, created_by) values (${f.orgId}, ${f.storeId}, ${V1_GRAB}, ${f.grabId}, ${f.adminId})`;
    const later = await importDay(f, D11, reader);
    if ('notFound' in later) throw new Error('unexpected');
    expect(later.platform?.status).toBe('pulled');
  });
});

describe('T-707 (2) "no sales" in v1', () => {
  it('a channel in noSalesChannelIds lands as a ticked no-sales row with no amount', async () => {
    const f = await fixture('nosales');
    await mapV1(f);
    const { reader } = fakeReader({ breakdown: { [V1_GRAB]: 500, [V1_FP]: null }, noSales: [V1_FP] });
    const res = await importDay(f, D10, reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(await platformRows(res.id)).toEqual([
      { channel_id: f.foodpandaId, amount: '0.00', no_sales: true },
      { channel_id: f.grabId, amount: '500.00', no_sales: false },
    ]);
  });
});

describe('T-707 (3) never overwrite what staff typed in v2', () => {
  it('keeps a typed Grab amount on a re-import, pulls the other channel, and names the kept one', async () => {
    const f = await fixture('kept');
    await mapV1(f);
    const first = await importDay(f, D10, null); // POS part only
    if ('notFound' in first) throw new Error('unexpected');
    await asOrg(f.orgId, (tx) => editSalesDay(tx, f.admin, { salesDayId: first.id, platform: [{ channelId: f.grabId, amount: '500.00', noSales: false }] }));
    const { reader } = fakeReader({ breakdown: { [V1_GRAB]: 9999, [V1_FP]: 250.25 }, noSales: [] });
    const stub = stubFetchers();
    const again = await asOrg(f.orgId, (tx) => reimportSalesDay(tx, f.admin, { salesDayId: first.id }, { ...stub.fetchers, v1Erp: reader }));
    expect(await platformRows(first.id)).toEqual([
      { channel_id: f.foodpandaId, amount: '250.25', no_sales: false },
      { channel_id: f.grabId, amount: '500.00', no_sales: false },
    ]);
    expect(again.platform?.status).toBe('pulled');
    expect(again.platform?.kept).toEqual(['Grab']);
    expect(again.platform?.message).toContain('Kept what was typed here: Grab');
  });

  it('everything already typed: nothing is pulled and it says so', async () => {
    const f = await fixture('allkept');
    await mapV1(f, [[V1_GRAB, f.grabId]]);
    const first = await importDay(f, D10, null);
    if ('notFound' in first) throw new Error('unexpected');
    await asOrg(f.orgId, (tx) => editSalesDay(tx, f.admin, { salesDayId: first.id, platform: [{ channelId: f.grabId, amount: '10.00', noSales: false }] }));
    const { reader } = fakeReader({ breakdown: { [V1_GRAB]: 77 }, noSales: [] });
    const stub = stubFetchers();
    const again = await asOrg(f.orgId, (tx) => reimportSalesDay(tx, f.admin, { salesDayId: first.id }, { ...stub.fetchers, v1Erp: reader }));
    expect(again.platform?.status).toBe('nothing');
    expect(await platformRows(first.id)).toEqual([{ channel_id: f.grabId, amount: '10.00', no_sales: false }]);
  });
});

describe('T-707 (4) days that take no pull, and a v1 day that is missing', () => {
  it('a verified, voided or typed-in day is skipped and said; nothing is written', async () => {
    const f = await fixture('skip');
    await mapV1(f);
    const first = await importDay(f, D10, null);
    if ('notFound' in first) throw new Error('unexpected');
    const day = { id: first.id, storeId: f.storeId, businessDate: D10 };
    const read = { kind: 'ok' as const, day: { breakdown: { [V1_GRAB]: 500 }, noSales: [] } };
    const mapping = [{ v1ChannelId: V1_GRAB, salesChannelId: f.grabId }];
    for (const status of ['verified', 'voided']) {
      const r = await asOrg(f.orgId, (tx) => applyV1Platform(tx, f.admin, { ...day, status, source: 'pos_v1_day_feed' }, mapping, read));
      expect(r.status).toBe('skipped');
      expect(r.message).toContain(`is ${status}`);
    }
    const typed = await asOrg(f.orgId, (tx) => applyV1Platform(tx, f.admin, { ...day, status: 'open', source: 'legacy_typed' }, mapping, read));
    expect(typed.status).toBe('skipped');
    expect(await platformRows(first.id)).toEqual([]);
  });

  it('a v1 day that does not exist writes nothing and says "No v1 ERP day"', async () => {
    const f = await fixture('missing');
    await mapV1(f);
    const { reader } = fakeReader(null);
    const res = await importDay(f, D10, reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(res.platform?.status).toBe('nothing');
    expect(res.platform?.message).toContain('No v1 ERP day');
    expect(await platformRows(res.id)).toEqual([]);
  });
});

describe('T-707 (5) a reader that fails never fails the POS import', () => {
  it('the day is saved with its POS figures; the result says the totals were not pulled, in plain words', async () => {
    const f = await fixture('fail');
    await mapV1(f);
    const { reader } = fakeReader(new V1ErpUnavailableError('raw: 7 PERMISSION_DENIED secret-looking detail', 'the v1 ERP refused the read (permission)'));
    const res = await importDay(f, D10, reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(res.platform?.status).toBe('failed');
    expect(res.platform?.message).toBe('Grab/Foodpanda totals not pulled: the v1 ERP refused the read (permission).');
    expect(res.platform?.message).not.toContain('secret-looking');
    const [day] = await sql<{ total_sales: string; source: string }[]>`select total_sales, source from sales_days where id = ${res.id}`;
    expect(day).toEqual({ total_sales: '1100.00', source: 'pos_v1_day_feed' });
    expect(await platformRows(res.id)).toEqual([]);
  });

  it('even a bare Error from a broken reader is a plain "couldn\'t be read", not a failed import', async () => {
    const f = await fixture('fail2');
    await mapV1(f);
    const res = await importDay(f, D10, fakeReader(new Error('ECONNRESET 10.0.0.1')).reader);
    if ('notFound' in res) throw new Error('unexpected');
    expect(res.platform?.message).toBe("Grab/Foodpanda totals not pulled: the v1 ERP couldn't be read.");
  });
});

describe('T-707 (6) which v1 channels count', () => {
  it('an unmapped v1 channel is ignored, and a mapped one v1 left blank is skipped (pure)', () => {
    const rows = buildPlatformRows(
      { breakdown: { [V1_GRAB]: 100.1, 'unmapped-channel': 5000, [V1_FP]: null }, noSales: [] },
      [{ v1ChannelId: V1_GRAB, salesChannelId: 'g' }, { v1ChannelId: V1_FP, salesChannelId: 'f' }],
    );
    expect(rows).toEqual([{ channelId: 'g', amount: '100.10', noSales: false }]);
  });

  it('an amount wins over a stray no-sales mark; a negative amount is not copied', () => {
    const rows = buildPlatformRows(
      { breakdown: { a: 40, b: -5 }, noSales: ['a'] },
      [{ v1ChannelId: 'a', salesChannelId: 'ga' }, { v1ChannelId: 'b', salesChannelId: 'gb' }],
    );
    expect(rows).toEqual([{ channelId: 'ga', amount: '40.00', noSales: false }]);
  });
});

describe('T-707 (7) saving the mapping: authorised, refused, audited', () => {
  it('an admin saves the v1 store id and the channels; one audit row carries before and after; the link\'s updated_at is untouched', async () => {
    const f = await fixture('save');
    const [linkBefore] = await sql<{ u: Date | null }[]>`select updated_at as u from pos_v1_store_links where id = ${f.linkId}`;
    await asOrg(f.orgId, (tx) =>
      saveV1ErpLink(tx, f.admin, { storeId: f.storeId, v1ErpStoreId: ` ${f.v1Store} `, channels: [{ v1ChannelId: V1_GRAB, salesChannelId: f.grabId }, { v1ChannelId: V1_FP, salesChannelId: f.foodpandaId }] }),
    );
    const [link] = await sql<{ v1_erp_store_id: string; u: Date | null }[]>`select v1_erp_store_id, updated_at as u from pos_v1_store_links where id = ${f.linkId}`;
    expect(link!.v1_erp_store_id).toBe(f.v1Store);
    expect(link!.u).toEqual(linkBefore!.u);
    expect(await sql`select v1_channel_id from v1_erp_channel_links where store_id = ${f.storeId} order by v1_channel_id`).toHaveLength(2);
    const audit = await sql<{ before: { v1ErpStoreId: string | null }; after: { v1ErpStoreId: string | null; channels: unknown[] } }[]>`
      select before, after from audit_log where entity_id = ${f.linkId} and action = 'v1_erp_link.saved'`;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.before.v1ErpStoreId).toBeNull();
    expect(audit[0]!.after.v1ErpStoreId).toBe(f.v1Store);
    expect(audit[0]!.after.channels).toHaveLength(2);
    // a second save replaces the set; a blank id clears everything
    await asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.admin, { storeId: f.storeId, v1ErpStoreId: f.v1Store, channels: [{ v1ChannelId: V1_GRAB, salesChannelId: f.grabId }] }));
    expect(await sql`select 1 from v1_erp_channel_links where store_id = ${f.storeId}`).toHaveLength(1);
    await asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.admin, { storeId: f.storeId, v1ErpStoreId: '  ', channels: [] }));
    expect(await sql`select 1 from v1_erp_channel_links where store_id = ${f.storeId}`).toHaveLength(0);
    const [cleared] = await sql<{ v: string | null }[]>`select v1_erp_store_id as v from pos_v1_store_links where id = ${f.linkId}`;
    expect(cleared!.v).toBeNull();
  });

  it('a plain staff member is refused by the gate, and nothing is written', async () => {
    const f = await fixture('gate');
    const err = await refusalOf(asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.staff, { storeId: f.storeId, v1ErpStoreId: f.v1Store, channels: [] })));
    expect(err).toBeInstanceOf(AuthorizationError);
    const [l] = await sql<{ v: string | null }[]>`select v1_erp_store_id as v from pos_v1_store_links where id = ${f.linkId}`;
    expect(l!.v).toBeNull();
    expect(await sql`select 1 from audit_log where entity_id = ${f.linkId} and action = 'v1_erp_link.saved'`).toHaveLength(0);
  });

  it('refuses: a remitted channel, the POS channel, another store\'s channel, a retired one, a channel mapped twice, channels without an id, an unlinked store', async () => {
    const f = await fixture('refuse');
    const save = (channels: { v1ChannelId: string; salesChannelId: string }[], id: string | null = f.v1Store, storeId = f.storeId) =>
      refusalOf(asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.admin, { storeId, v1ErpStoreId: id, channels })));
    expect(sentence(await save([{ v1ChannelId: 'x', salesChannelId: f.walkInId }]))).toContain('paid at the till');
    expect(sentence(await save([{ v1ChannelId: 'x', salesChannelId: f.malvarGrabId }]))).toContain('different store');
    await sql`update sales_channels set is_active = false where id = ${f.foodpandaId}`;
    expect(sentence(await save([{ v1ChannelId: 'x', salesChannelId: f.foodpandaId }]))).toContain('retired');
    expect(sentence(await save([{ v1ChannelId: 'x', salesChannelId: f.grabId }, { v1ChannelId: 'y', salesChannelId: f.grabId }]))).toContain('same channel');
    expect(sentence(await save([{ v1ChannelId: 'x', salesChannelId: f.grabId }], null))).toContain('Enter the v1 ERP store id');
    expect(sentence(await save([], 'has space'))).toContain("isn't a v1 ERP store id");
    expect(sentence(await save([], f.v1Store, f.store2Id))).toContain("isn't linked to POS");
    expect(await sql`select 1 from v1_erp_channel_links where store_id = ${f.storeId}`).toHaveLength(0);
  });

  it('one v1 ERP store id belongs to one store', async () => {
    const f = await fixture('dup');
    const [walkIn2] = await sql<{ id: string }[]>`
      insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${f.orgId}, ${f.store2Id}, 'Walk-in', true) returning id`;
    await linkTestStore(sql, { orgId: f.orgId, storeId: f.store2Id, channelId: walkIn2!.id, createdBy: f.adminId });
    await asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.admin, { storeId: f.storeId, v1ErpStoreId: f.v1Store, channels: [] }));
    const err = await refusalOf(asOrg(f.orgId, (tx) => saveV1ErpLink(tx, f.admin, { storeId: f.store2Id, v1ErpStoreId: f.v1Store, channels: [] })));
    expect(sentence(err)).toContain('already set on another store');
  });
});

describe('T-707 (8) the migration: the table is tenant-safe and constrained', () => {
  it('RLS is forced, the app role may not UPDATE it, the unique and not-blank rules hold, the policy hides another org', async () => {
    const f = await fixture('rls');
    await mapV1(f, [[V1_GRAB, f.grabId]]);
    const [t] = await sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      select relrowsecurity, relforcerowsecurity from pg_class where relname = 'v1_erp_channel_links'`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const dup = await sql`insert into v1_erp_channel_links (org_id, store_id, v1_channel_id, sales_channel_id, created_by) values (${f.orgId}, ${f.storeId}, ${V1_GRAB}, ${f.foodpandaId}, ${f.adminId})`.then(() => null, (e) => e);
    expect(dup?.code, 'unique (store_id, v1_channel_id)').toBe('23505');
    const blank = await sql`insert into v1_erp_channel_links (org_id, store_id, v1_channel_id, sales_channel_id, created_by) values (${f.orgId}, ${f.storeId}, ${'  '}, ${f.foodpandaId}, ${f.adminId})`.then(() => null, (e) => e);
    expect(blank?.code, 'not-blank check').toBe('23514');
    const other = await fixture('rls-other');
    expect(await asOrg(other.orgId, (tx) => tx.execute(dsql`select 1 from v1_erp_channel_links`))).toHaveLength(0);
    expect(await asOrg(f.orgId, (tx) => tx.execute(dsql`select 1 from v1_erp_channel_links`))).toHaveLength(1);
    const noUpdate = await asOrg(f.orgId, (tx) => tx.execute(dsql`update v1_erp_channel_links set v1_channel_id = 'z'`)).then(() => null, (e) => e);
    expect(noUpdate, 'the app role has no UPDATE grant').not.toBeNull();
  });

  it('a link may carry a v1 store id once across the company, and never a blank one', async () => {
    const f = await fixture('uniq');
    await sql`update pos_v1_store_links set v1_erp_store_id = ${f.v1Store + '-u'} where id = ${f.linkId}`;
    const blank = await sql`update pos_v1_store_links set v1_erp_store_id = '  ' where id = ${f.linkId}`.then(() => null, (e) => e);
    expect(blank?.code).toBe('23514');
    const g = await fixture('uniq2');
    const clash = await sql`update pos_v1_store_links set v1_erp_store_id = ${f.v1Store + '-u'} where id = ${g.linkId}`.then(() => null, (e) => e);
    expect(clash?.code).toBe('23505');
  });
});
