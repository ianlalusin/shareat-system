import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectPgError } from '../../../../tests/helpers/expect-pg-error';

/**
 * T-722f (follow-ups of the T-722 audit, migration 0333) on real PostgreSQL.
 *  1. the diner role reads the menu catalogue by NAMED columns only (no created_by, created_at, updated_at, ...), and only ONE store's rows of every store-keyed table: another store's offers,
 *     stations, routes, sold-out marks and daypart windows are invisible, and an unbound transaction sees none (fail closed);
 *  2. a table with no package is an a la carte table: it is shown only the a la carte items the store sells (sold_a_la_carte) - never an item switched off for a la carte.
 * MUTANT INDEX: a table-level grant left on a catalogue table; a store policy missing or PERMISSIVE; the bind removed from checkDinerParticipant; the a-la-carte filter removed.
 */
import { withDinerPrincipal } from '@shareat/db';
import { issueDinerJoinCode, joinTableByCode, loadDinerMenu, type DinerMenu } from '../../src/diner';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';
import { insDaypart, insOffer, insRule, newItem } from '../../../db/tests/integration/_fixtures/t401-menu';

afterAll(closeAll);

const LINK = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };

async function table(f: Fx, o: { package?: boolean } = {}): Promise<{ sessionId: string; participantId: string; version: number }> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 2, openedAtDevice: nowIso(), lines: [] } as never));
  if (o.package) {
    await sql`insert into table_session_lines (org_id, store_id, session_id, kind, menu_item_id, menu_item_variant_id, name, qty, unit_price, added_by, added_at_device)
              values (${f.orgId}, ${f.storeId}, ${sessionId}, 'package', ${f.menu.unli.itemId}, ${f.menu.unli.variantId}, 'Unli Grill', 2, 449, ${f.counterId}, now())`;
  }
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null }, LINK));
  const joined = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `dev-${sessionId}`, ipHash: 'ip' }, issued.code));
  return { sessionId, participantId: joined.participantId, version: joined.version };
}
const menuOf = (f: Fx, t: { sessionId: string; participantId: string; version: number }): Promise<DinerMenu> => withDinerPrincipal(f.orgId, (tx) => loadDinerMenu(tx, { orgId: f.orgId, ...t }));

let f: Fx;
beforeAll(async () => {
  f = await fixture();
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, 'customer.app_enabled', '1', '2000-01-01', 'T-722f test')`;
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
});

/** n of `table where store_id = X` as the diner role, with the transaction bound to `bound` (or not bound at all). */
async function countAs(tableName: string, storeId: string, bound: string | null): Promise<number> {
  return withDinerPrincipal(f.orgId, async (tx) => {
    if (bound) await tx.execute(`select set_config('app.diner_store', '${bound}', true)` as never);
    return ((await tx.execute(`select count(*)::int n from ${tableName} where store_id = '${storeId}'` as never)) as unknown as { n: number }[])[0]!.n;
  });
}

describe('T-722f the diner role: columns', () => {
  it('✗ a column the diner menu does not need is refused (42501) on every narrowed catalogue table [kills: table-level grant left in place]', async () => {
    const attempts: [string, string][] = [
      ['menu_categories', 'created_by'], ['menu_categories', 'created_at'],
      ['menu_items', 'created_by'], ['menu_items', 'updated_at'],
      ['menu_item_variants', 'created_by'], ['menu_option_groups', 'created_by'], ['menu_option_groups', 'role'],
      ['menu_option_values', 'created_by'], ['menu_option_group_links', 'created_by'], ['menu_option_link_values', 'created_at'],
      ['menu_package_refills', 'created_by'], ['kitchen_stations', 'created_by'], ['kitchen_routes', 'created_by'], ['kitchen_routes', 'station_status'],
    ];
    for (const [tbl, col] of attempts) {
      await expectPgError(withDinerPrincipal(f.orgId, (tx) => tx.execute(`select ${col} from ${tbl} limit 1` as never)), { code: '42501' }, `${tbl}.${col}`);
      await expectPgError(withDinerPrincipal(f.orgId, (tx) => tx.execute(`select * from ${tbl} limit 1` as never)), { code: '42501' }, `select * from ${tbl}`);
    }
  });

  it('✅ the columns it does need still read (the menu loads) and only three menu tables stay granted whole [kills: grant too narrow]', async () => {
    const rows = await sql<{ t: string }[]>`select table_name t from information_schema.table_privileges where grantee = 'shareat_diner' and table_schema = 'public' and privilege_type = 'SELECT' and (table_name like 'menu\_%' or table_name like 'kitchen\_%') order by 1`;
    expect(rows.map((r) => r.t)).toEqual(['menu_daypart_versions', 'menu_offers', 'menu_option_offers']);
    const t = await table(f);
    const m = await menuOf(f, t);
    expect(m.items.length).toBeGreaterThan(0);
  });
});

describe('T-722f the diner role: one store', () => {
  it('✗ another store\'s offers, stations, routes, sold-out marks and daypart windows are invisible; this store\'s are visible; unbound sees nothing [kills: store policy missing, permissive, or unbound open]', async () => {
    const other = await newItem(f, 'a_la_carte', 'Store B special');
    await insRule(f, other.variantId);
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, amount, withdrawn, created_by) values (${f.orgId}, ${f.store2Id}, ${other.variantId}, 'store', 90, false, ${f.personId})`;
    await insOffer(f, f.menu.pork.variantId, '251.00');
    const [st] = await sql<{ id: string }[]>`insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, print_on_outage, status, created_by) values (${f.orgId}, ${f.store2Id}, 'Grill B', 1, 10, false, 'active', ${f.personId}) returning id`;
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.store2Id}, ${other.itemId}, ${st!.id}, ${f.personId})`;
    await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, variant_id, business_date, set_by_person_id) values (${f.orgId}, ${f.store2Id}, ${other.itemId}, null, '2026-12-01', ${f.counterId}), (${f.orgId}, ${f.storeId}, ${f.menu.pork.itemId}, null, '2026-12-01', ${f.counterId})`;
    await insDaypart(f, { name: 'A window', start: '00:00', end: '23:59' });
    for (const tbl of ['menu_offers', 'kitchen_stations', 'kitchen_routes', 'menu_sold_out']) {
      expect(await countAs(tbl, f.store2Id, f.storeId), `${tbl}: store B's rows seen from store A`).toBe(0);
      expect(await countAs(tbl, f.storeId, f.storeId), `${tbl}: own store visible (control)`).toBeGreaterThan(0);
      expect(await countAs(tbl, f.storeId, null), `${tbl}: unbound transaction`).toBe(0);
      expect(await countAs(tbl, f.store2Id, f.store2Id), `${tbl}: bound to B sees B`).toBeGreaterThan(0);
    }
    expect(await countAs('menu_daypart_versions', f.storeId, f.store2Id), "A's windows seen from store B").toBe(0);
    expect(await countAs('menu_daypart_versions', f.storeId, null), 'unbound').toBe(0);
    expect(await countAs('menu_daypart_versions', f.storeId, f.storeId), 'own store visible (control)').toBeGreaterThan(0);
  });

  it('every store-keyed menu table has a RESTRICTIVE select policy for the diner role reading the bound store [kills: PERMISSIVE policy (no restriction at all)]', async () => {
    const rows = await sql<{ t: string; permissive: string; qual: string }[]>`select tablename t, permissive, qual from pg_policies where policyname like '%\_diner\_own\_store' order by 1`;
    expect(rows.map((r) => r.t)).toEqual(['kitchen_routes', 'kitchen_stations', 'menu_daypart_versions', 'menu_offers', 'menu_option_offers', 'menu_sold_out', 'pos_day_closes']);
    for (const r of rows) {
      expect(r.permissive, r.t).toBe('RESTRICTIVE');
      expect(r.qual, r.t).toContain('app.diner_store');
    }
  });

  it("a phone at store A is served store A's menu: the join binds the store, B's only item is not in it [kills: bind removed from checkDinerParticipant]", async () => {
    const t = await table(f);
    const names = (await menuOf(f, t)).items.map((i) => i.name);
    expect(names).toContain('Pork belly');
    expect(names).not.toContain('Store B special');
  });
});

describe('T-722f a table with no package is an a la carte table', () => {
  it('✗ an item switched off for a la carte is not shown to a table without a package; ✅ it is shown to a package table, and a la carte items stay on both [kills: soldALaCarte ignored]', async () => {
    const off = await newItem(f, 'a_la_carte', 'Package-session-only snack');
    await insRule(f, off.variantId);
    await insOffer(f, off.variantId, '60.00');
    await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, created_by) values (${f.orgId}, ${f.storeId}, ${off.itemId}, ${f.grill}, ${f.personId})`;
    await sql`update menu_items set sold_a_la_carte = false where id = ${off.itemId}`;
    const plain = await table(f);
    const pkg = await table(f, { package: true });
    const plainNames = (await menuOf(f, plain)).items.map((i) => i.name);
    const pkgNames = (await menuOf(f, pkg)).items.map((i) => i.name);
    expect(plainNames).not.toContain('Package-session-only snack');
    expect(pkgNames).toContain('Package-session-only snack');
    expect(plainNames).toContain('Pork belly');
    expect(pkgNames).toContain('Pork belly');
    await sql`update menu_items set sold_a_la_carte = true where id = ${off.itemId}`;
    expect((await menuOf(f, plain)).items.map((i) => i.name), 'switched back on: shown').toContain('Package-session-only snack');
  });
});
