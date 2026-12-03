/**
 * T-669 S3 - "Set up this store menu": the checklist is computed on read, one check per thing a store needs, each with a link to the screen that fixes it.
 * An empty store has every check open; a store with everything has every check done; clearing any one thing re-opens exactly that check; a store cannot
 * see another store checklist. Capability `manage_store_settings` at the store. Raw SQL builds the world (the t525 fixture), so the DATABASE is the oracle.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError } from '@shareat/auth';
import { asOrg, closeAll, fixture, sql, type Fx } from './_fixtures/t525-pos';
import { MENU_SETUP_ROUTE, storeMenuSetup } from '../../src/stores/menu-setup';
import { setRefillTimings } from '../../src/pos/refill-timings';

afterAll(closeAll);

const check = (f: Fx, actor: Fx['admin'], storeId: string) => asOrg(f.orgId, (tx) => storeMenuSetup(tx, actor, { storeId }));
const okMap = (rows: Awaited<ReturnType<typeof check>>) => Object.fromEntries(rows.map((r) => [r.key, r.ok]));
const KEYS = ['prices', 'hours', 'kitchen', 'tables', 'refill', 'tablet'];

/** A store with nothing set up: a new store the admin can see. */
async function emptyStore(f: Fx): Promise<string> {
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${`ms${Math.random().toString(36).slice(2, 8)}`}, 'Empty') returning id`;
  await sql`insert into person_store_scope (person_id, store_id) values (${f.adminId}, ${s!.id})`;
  return s!.id;
}

/** Give a store everything: a price, hours, a station with a routed item, a table, refill rules and a tablet. Returns what was made so a test can take one away. */
async function completeStore(f: Fx) {
  const storeId = await emptyStore(f);
  const [variant] = await sql<{ id: string }[]>`select variant_id as id from menu_offers where org_id = ${f.orgId} and not withdrawn limit 1`;
  const [item] = await sql<{ id: string }[]>`select id from menu_items where org_id = ${f.orgId} limit 1`;
  const [offer] = await sql<{ id: string }[]>`
    insert into menu_offers (org_id, store_id, variant_id, channel, amount, created_by)
    values (${f.orgId}, ${storeId}, ${variant!.id}, 'store', '100.00', ${f.adminId}) returning id`;
  const [daypart] = await sql<{ id: string }[]>`
    insert into menu_dayparts (org_id, store_id, name, days, start_time, end_time, created_by) values (${f.orgId}, ${storeId}, 'Lunch', '{1,2,3}', '08:00', '17:00', ${f.adminId}) returning id`;
  const [station] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, created_by) values (${f.orgId}, ${storeId}, 'Grill', ${f.adminId}) returning id`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${storeId}, ${item!.id}, ${station!.id}, ${f.adminId})`;
  const [stand] = await sql<{ id: string }[]>`insert into pos_stands (org_id, store_id, number, status, created_by) values (${f.orgId}, ${storeId}, 1, 'active', ${f.adminId}) returning id`;
  const [pairing] = await sql<{ id: string }[]>`
    insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${f.orgId}, ${storeId}, 'Counter', ${`d${Math.random()}`}, ${f.adminId}) returning id`;
  await asOrg(f.orgId, (tx) => setRefillTimings(tx, f.admin, { storeId, cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20 }));
  return { storeId, offerId: offer!.id, daypartId: daypart!.id, stationId: station!.id, standId: stand!.id, pairingId: pairing!.id };
}

describe('T-669 S3 store menu checklist', () => {
  it('an empty store has every check open, each with a link that names the store', async () => {
    const f = await fixture();
    const storeId = await emptyStore(f);
    const rows = await check(f, f.admin, storeId);
    expect(rows.map((r) => r.key)).toEqual(KEYS);
    expect(rows.every((r) => !r.ok)).toBe(true);
    for (const r of rows) expect(r.remedy?.href, r.key).toBeTruthy();
    expect(rows.find((r) => r.key === 'prices')!.remedy!.href).toBe(`/menu/prices?store=${storeId}`);
    expect(rows.find((r) => r.key === 'tables')!.remedy!.href).toBe(`/admin/stores/${storeId}`);
    expect(rows.every((r) => r.blocking === false)).toBe(true); // a guide, never a gate
  });

  it('a complete store has every check done', async () => {
    const f = await fixture();
    const w = await completeStore(f);
    expect(okMap(await check(f, f.admin, w.storeId))).toEqual({ prices: true, hours: true, kitchen: true, tables: true, refill: true, tablet: true });
  });

  it('taking one thing away re-opens exactly that check', async () => {
    const f = await fixture();
    const w = await completeStore(f);
    const open = async () => Object.entries(okMap(await check(f, f.admin, w.storeId))).filter(([, ok]) => !ok).map(([k]) => k);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, withdrawn, created_by)
              select org_id, store_id, variant_id, channel, true, created_by from menu_offers where id = ${w.offerId}`;
    expect(await open()).toEqual(['prices']); // a later withdrawal ends the price
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, created_by) select org_id, store_id, variant_id, channel, '100.00', created_by from menu_offers where id = ${w.offerId}`; // priced again, later
    expect(await open()).toEqual([]);
    await sql`update menu_dayparts set status = 'retired' where id = ${w.daypartId}`;
    expect(await open()).toEqual(['hours']);
    await sql`update menu_dayparts set status = 'active' where id = ${w.daypartId}`;
    await sql`delete from kitchen_routes where store_id = ${w.storeId}`;
    expect(await open()).toEqual(['kitchen']); // a station with nothing routed to it is not set up
    await sql`update pos_stands set status = 'retired' where id = ${w.standId}`;
    expect(await open()).toEqual(['kitchen', 'tables']);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId} where id = ${w.pairingId}`;
    expect(await open()).toEqual(['kitchen', 'tables', 'tablet']);
    await sql`update pos_stores set refill_timings_set = false where store_id = ${w.storeId}`;
    expect(await open()).toEqual(['kitchen', 'tables', 'refill', 'tablet']);
  });

  it('is per store: another store being complete does not tick this one', async () => {
    const f = await fixture();
    const w = await completeStore(f);
    const other = await emptyStore(f);
    expect(Object.values(okMap(await check(f, f.admin, other))).some(Boolean)).toBe(false);
    expect(Object.values(okMap(await check(f, f.admin, w.storeId))).every(Boolean)).toBe(true);
  });

  it('manage_store_settings at the store: a cashier and another store manager are refused', async () => {
    const f = await fixture();
    for (const who of [f.counter, f.managerOther]) {
      const err = await check(f, who, f.storeId).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(AuthorizationError);
    }
    expect((await check(f, f.manager, f.storeId)).length).toBe(6);
  });

  it('every link route resolves to a real page', () => {
    const app = path.resolve(__dirname, '../../../../apps/erp/src/app');
    for (const route of Object.values(MENU_SETUP_ROUTE)) expect(existsSync(path.join(app, route.split('?')[0]!, 'page.tsx')), route).toBe(true);
  });
});
