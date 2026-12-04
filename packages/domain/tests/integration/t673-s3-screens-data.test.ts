import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-673 S3 - what the screens are told: the store's "lowers stock at each sale" answer and WHY NOT, the stores the setting applies to today, and who/why for a sold-out mark.
 * Real Postgres; raw SQL is the oracle. Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { toBusinessDate } from '@shareat/core/datetime';
import { soldOutRepo } from '@shareat/db';
import { markSoldOut } from '../../src/pos';
import { businessDateOf } from '../../src/pos/shared';
import { saleStockStatus, stockLoweringToday } from '../../src/pos/sale-usage';
import { asOrg, closeAll, sql, world, type World } from './_fixtures/t531-day-close';

afterAll(async () => {
  await closeAll();
});
const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));

const flagOn = (f: World) => sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', '2000-01-01', ${f.adminId}, 'test')`;
const source = (f: World, s: 'menu_rules' | 'v1_pos_map') => sql`insert into menu_usage_source_switches (org_id, store_id, source, reason, created_by) values (${f.orgId}, ${f.storeId}, ${s}, 'test', ${f.adminId})`;
const status = (f: World) => asOrg(f.orgId, (tx) => saleStockStatus(tx, f.orgId, f.storeId));
const storesLoweringStockToday = async (tx: Parameters<typeof stockLoweringToday>[0], a: Parameters<typeof stockLoweringToday>[1]) => (await stockLoweringToday(tx, a)).stores;
const admin = (f: World) => ({ personId: f.adminId, orgId: f.orgId });

describe('saleStockStatus: the three answers the menu page shows', () => {
  it('setting Off: no notice at all, and no "why" [kills: a notice shown while the setting is Off]', async () => {
    const f = await world('live', TODAY);
    await source(f, 'menu_rules');
    expect(await status(f)).toEqual({ orgFlagOn: false, lowers: false, whyNot: null });
  });
  it('On, menu rules, new POS live: this store lowers stock [kills: lowers false when it is covered]', async () => {
    const f = await world('live', TODAY);
    await flagOn(f);
    await source(f, 'menu_rules');
    expect(await status(f)).toEqual({ orgFlagOn: true, lowers: true, whyNot: null });
  });
  it('On but the usage source is the POS maps: says usage_source, not "live" [kills: wrong reason / reason swapped]', async () => {
    const f = await world('live', TODAY);
    await flagOn(f);
    await source(f, 'v1_pos_map');
    expect(await status(f)).toEqual({ orgFlagOn: true, lowers: false, whyNot: 'usage_source' });
  });
  it('On, menu rules, but the new POS is not live: says pos_not_live [kills: reason swapped / lowers true on a test POS]', async () => {
    const f = await world('test', TODAY);
    await flagOn(f);
    await source(f, 'menu_rules');
    expect(await status(f)).toEqual({ orgFlagOn: true, lowers: false, whyNot: 'pos_not_live' });
  });
});

describe('storesLoweringStockToday: the line under the business rule', () => {
  it('lists the store that is covered and not one that is not; a person without the capability gets nothing [kills: lists every store / ignores the capability]', async () => {
    const f = await world('live', TODAY);
    await flagOn(f);
    await source(f, 'menu_rules');
    const mine = await asOrg(f.orgId, (tx) => storesLoweringStockToday(tx, admin(f)));
    expect(mine.map((s) => s.id)).toEqual([f.storeId]);
    // a second store of the same org that reads the POS maps is not on the list
    const [other] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${`X${Math.random().toString(36).slice(2, 6)}`}, 'Other') returning id`;
    await sql`insert into menu_usage_source_switches (org_id, store_id, source, reason, created_by) values (${f.orgId}, ${other!.id}, 'v1_pos_map', 'test', ${f.adminId})`;
    expect((await asOrg(f.orgId, (tx) => storesLoweringStockToday(tx, admin(f)))).map((s) => s.id)).toEqual([f.storeId]);
    const nobody = await asOrg(f.orgId, (tx) => storesLoweringStockToday(tx, { personId: f.counterId, orgId: f.orgId }));
    expect(nobody).toEqual([]);
  });
  it('a closed store is left out of the list and of the On/Off word [kills: closed store listed]', async () => {
    const f = await world('live', TODAY);
    await flagOn(f);
    await source(f, 'menu_rules');
    await sql`update stores set is_active = false where org_id = ${f.orgId}`;
    expect(await asOrg(f.orgId, (tx) => storesLoweringStockToday(tx, admin(f)))).toEqual([]);
    expect((await asOrg(f.orgId, (tx) => stockLoweringToday(tx, admin(f)))).flagOn).toBe(false);
  });
  // Manila hour now; the case needs the day to start LATER than now so the business date is still yesterday (impossible only in the 23:00 hour).
  const manilaHour = new Date(Date.now() + 8 * 3_600_000).getUTCHours();
  it.skipIf(manilaHour === 23)('the On/Off word is read on each store own business date, not the calendar day: a rule starting today is Off while the business day is still yesterday [kills: word on the calendar date]', async () => {
    const f = await world('live', TODAY);
    await source(f, 'menu_rules');
    const calendarToday = toBusinessDate();
    const yesterday = new Date(Date.parse(`${calendarToday}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'pos.business_day_start_hour', ${String(manilaHour + 1)}, ${yesterday}, ${f.adminId}, 'test')`;
    expect(await asOrg(f.orgId, (tx) => businessDateOf(tx, f.orgId, f.storeId, undefined))).toBe(yesterday);
    await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, 'stock.lower_at_each_sale', '1', ${calendarToday}, ${f.adminId}, 'test')`;
    expect(await asOrg(f.orgId, (tx) => stockLoweringToday(tx, admin(f)))).toEqual({ stores: [], flagOn: false });
  });
  it('setting Off: no store [kills: list ignores the setting]', async () => {
    const f = await world('live', TODAY);
    await source(f, 'menu_rules');
    expect(await asOrg(f.orgId, (tx) => storesLoweringStockToday(tx, admin(f)))).toEqual([]);
  });
});

describe('activeWhy: who and why a mark stands', () => {
  it('a person\'s mark carries their name and reason manual; an automatic mark carries auto_stock and the system actor [kills: reason not read / wrong person]', async () => {
    const f = await world('live', TODAY);
    const menuItemId = f.menu.pork.itemId as string;
    await asOrg(f.orgId, (tx) => markSoldOut(tx, { personId: f.counterId, orgId: f.orgId }, { storeId: f.storeId, menuItemId }));
    const day = TODAY;
    const [who] = await sql<{ display_name: string }[]>`select display_name from persons where id = ${f.counterId}`;
    const manual = await asOrg(f.orgId, (tx) => soldOutRepo.activeWhy(tx, f.orgId, f.storeId, day));
    expect(manual).toHaveLength(1);
    expect(manual[0]).toMatchObject({ menuItemId, variantId: null, reason: 'manual', setByName: who!.display_name });
    // clear it, then mark it as the system would
    await sql`update menu_sold_out set cleared_at = now(), cleared_by_person_id = ${f.counterId} where org_id = ${f.orgId}`;
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id, reason) values (${f.orgId}, ${f.storeId}, ${menuItemId}, ${day}, ${f.adminId}, 'auto_stock')`;
    const auto = await asOrg(f.orgId, (tx) => soldOutRepo.activeWhy(tx, f.orgId, f.storeId, day));
    expect(auto).toHaveLength(1);
    expect(auto[0]!.reason).toBe('auto_stock');
  });
});
