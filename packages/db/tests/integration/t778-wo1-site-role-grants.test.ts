/**
 * T-778 WO-1 (migration 0360) - `shareat_site` database role, exact grant pin, RESTRICTIVE policies,
 * `site_unpaid_order_counts` security_barrier view, and `withSitePrincipal`. Modeled on t721-diner-role.test.ts
 * and t722-diner-menu-grants.test.ts. Real Postgres via TEST_DATABASE_URL (`_test` name guard).
 *
 * MUTANT INDEX:
 *  - role LOGIN / superuser / BYPASSRLS / member of shareat_app
 *  - wide table grant on site_orders / stores / pos_stores / menu_sold_out / menu_item_photos / pos_day_closes / business_rule_values
 *  - UPDATE or DELETE granted to shareat_site; confirm/tender/person columns readable on site_orders; SELECT on site_order_events
 *  - site_orders_site_read / site_orders_site_insert / site_order_events_site_insert / brv_site_online_only / *_site_own_store policies dropped or widened
 *  - site_unpaid_order_counts missing org filter, store filter, or security_barrier
 *  - withSitePrincipal not reverting on the SAME connection
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeDb, SITE_ROLE, transaction, withSitePrincipal } from '../../src';
import { refusal, sql, uid, type PgErr } from './_fixtures/t401-menu';

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const expectCode = (e: PgErr | undefined, ...codes: string[]) => {
  expect(e, `statement was ACCEPTED, expected ${codes.join('/')}`).toBeDefined();
  expect(codes, `got ${e?.code}: ${e?.message}`).toContain(e!.code);
};

const SITE_TABLE_SELECT = [
  'menu_daypart_versions',
  'menu_offers',
  'menu_option_offers',
  // 0362 (T-778 WO-3) adds the live-store view.
  'site_live_stores',
  'site_unpaid_order_counts',
];

const SITE_COLUMN_SELECT: Readonly<Record<string, readonly string[]>> = {
  business_rule_values: ['created_at', 'effective_from', 'id', 'key', 'org_id', 'value'],
  kitchen_routes: ['id', 'menu_item_id', 'org_id', 'station_id', 'store_id'],
  kitchen_stations: ['id', 'name', 'org_id', 'print_on_outage', 'sla_minutes', 'sort_order', 'status', 'store_id'],
  menu_categories: ['id', 'name', 'org_id', 'parent_id', 'sort_order', 'status'],
  menu_item_photos: ['id', 'item_id', 'org_id', 'updated_at'],
  menu_item_variants: ['id', 'is_default', 'label', 'menu_item_id', 'org_id', 'sort_order', 'status'],
  menu_items: ['category_id', 'description', 'diner_orderable', 'id', 'item_type', 'name', 'org_id', 'refill_is_side', 'sold_a_la_carte', 'sold_in_package_session', 'sort_order', 'status'],
  menu_option_group_links: ['id', 'max_selections', 'menu_item_id', 'min_selections', 'option_group_id', 'org_id', 'sort_order', 'status', 'variant_id'],
  menu_option_groups: ['id', 'max_selections', 'min_selections', 'name', 'org_id', 'selection_mode', 'status'],
  menu_option_link_values: ['link_id', 'option_group_id', 'option_value_id', 'org_id'],
  menu_option_values: ['id', 'name', 'option_group_id', 'org_id', 'sort_order', 'status'],
  menu_package_refills: ['id', 'org_id', 'package_variant_id', 'refill_item_id', 'status'],
  menu_sold_out: ['business_date', 'cleared_at', 'id', 'menu_item_id', 'org_id', 'store_id', 'variant_id'],
  pos_day_closes: ['business_date', 'org_id', 'store_id'],
  pos_stores: ['id', 'live_from', 'mode', 'org_id', 'store_id'],
  site_orders: [
    'address',
    'address_notes',
    'cancel_reason',
    'contact_email',
    'contact_name',
    'contact_phone',
    'created_at',
    'delivery_fee',
    'fulfilment',
    'geo_lat',
    'geo_lng',
    'id',
    'lines',
    'notes',
    'org_id',
    'pay_method',
    'status',
    'store_id',
    'subtotal',
    'token_hash',
    'total',
    'updated_at',
  ],
  // 0362 (T-778 WO-3): every column except updated_by. 0367 (WO-6b): + wallet_qr_file_id.
  site_store_settings: [
    'closes_at', 'contact_phone', 'delivery_fee', 'delivery_on', 'delivery_radius_km', 'lat', 'lng',
    'min_order', 'open_mode', 'opens_at', 'org_id', 'pickup_on', 'prep_minutes', 'service_note',
    'store_id', 'updated_at', 'wallet_name', 'wallet_number', 'wallet_qr_file_id',
  ],
  stores: ['code', 'id', 'name', 'org_id', 'timezone'],
};

const SITE_COLUMN_INSERT: Readonly<Record<string, readonly string[]>> = {
  site_order_events: ['id', 'kind', 'order_id', 'org_id', 'store_id'],
  site_orders: [
    'address',
    'address_notes',
    'checkout_jti',
    'contact_email',
    'contact_name',
    'contact_phone',
    'delivery_fee',
    'fulfilment',
    'geo_lat',
    'geo_lng',
    'id',
    'lines',
    'notes',
    'org_id',
    'pay_method',
    'status',
    'store_id',
    'subtotal',
    'token_hash',
    'total',
  ],
};

const STORE_SCOPED_TABLES = [
  'kitchen_routes',
  'kitchen_stations',
  'menu_daypart_versions',
  'menu_offers',
  'menu_option_offers',
  'menu_sold_out',
  'pos_day_closes',
];

const tokenHex = () => randomBytes(32).toString('hex');
const sampleLinesJson = () =>
  JSON.stringify([
    { variantId: randomUUID(), optionValueIds: [], name: 'Pork Belly', variantLabel: null, optionNames: [], qty: 1, unitPrice: '200.00' },
  ]);

let orgId: string;
let otherOrgId: string;
let storeA: string;
let storeB: string;
let otherStore: string;
let personId: string;
let otherPersonId: string;

beforeAll(async () => {
  const codeA = uid('sitea');
  const codeB = uid('siteb');
  const [oA] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${codeA}`}, ${codeA}) returning id`;
  const [oB] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${codeB}`}, ${codeB}) returning id`;
  orgId = oA!.id;
  otherOrgId = oB!.id;

  const [sA] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('SA')}, 'Lipa') returning id`;
  const [sB] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('SB')}, 'Malvar') returning id`;
  const [sOther] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${otherOrgId}, ${uid('SO')}, 'OtherOrg') returning id`;
  storeA = sA!.id;
  storeB = sB!.id;
  otherStore = sOther!.id;

  const [pA] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid('StaffA')}) returning id`;
  const [pB] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${otherOrgId}, ${uid('StaffB')}) returning id`;
  personId = pA!.id;
  otherPersonId = pB!.id;
});

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('T-778 WO-1 shareat_site role and exact grant pin', () => {
  it('is NOLOGIN, no superuser/BYPASSRLS/createdb, member of nothing, and shareat_app holds SET without INHERIT [kills: wide role / wrong membership]', async () => {
    const [r] = await sql<{ rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean; rolcreatedb: boolean }[]>`
      select rolcanlogin, rolsuper, rolbypassrls, rolcreatedb from pg_roles where rolname = ${SITE_ROLE}`;
    expect(r).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreatedb: false });

    const members = await sql`
      select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = ${SITE_ROLE}`;
    expect(members, 'shareat_site is a member of nothing').toHaveLength(0);

    const [m] = await sql<{ inherit_option: boolean; set_option: boolean }[]>`
      select inherit_option, set_option
        from pg_auth_members am
        join pg_roles g on g.oid = am.roleid
        join pg_roles r on r.oid = am.member
       where g.rolname = ${SITE_ROLE} and r.rolname = 'shareat_app'`;
    expect(m).toEqual({ inherit_option: false, set_option: true });
  });

  it('pins every table-level and column-level grant of shareat_site exactly [kills: any extra table, column, UPDATE, or DELETE grant]', async () => {
    const tables = await sql<{ t: string; p: string }[]>`
      select table_name t, privilege_type p from information_schema.table_privileges
       where grantee = ${SITE_ROLE} and table_schema = 'public' order by 1, 2`;
    expect(tables.map((r) => `${r.t}:${r.p}`)).toEqual(SITE_TABLE_SELECT.map((t) => `${t}:SELECT`));

    const cols = await sql<{ t: string; c: string; p: string }[]>`
      select table_name t, column_name c, privilege_type p from information_schema.column_privileges
       where grantee = ${SITE_ROLE} and table_schema = 'public' order by 1, 2, 3`;

    // No UPDATE, DELETE, TRUNCATE, REFERENCES, or TRIGGER anywhere.
    expect(cols.filter((r) => r.p !== 'SELECT' && r.p !== 'INSERT')).toEqual([]);

    const colSelectByTable = new Map<string, string[]>();
    const colInsertByTable = new Map<string, string[]>();
    for (const r of cols) {
      if (SITE_TABLE_SELECT.includes(r.t)) continue;
      const target = r.p === 'SELECT' ? colSelectByTable : colInsertByTable;
      target.set(r.t, [...(target.get(r.t) ?? []), r.c]);
    }

    expect([...colSelectByTable.keys()].sort()).toEqual(Object.keys(SITE_COLUMN_SELECT).sort());
    for (const [t, want] of Object.entries(SITE_COLUMN_SELECT)) {
      expect(colSelectByTable.get(t)?.sort(), `${t}:SELECT`).toEqual([...want].sort());
    }

    expect([...colInsertByTable.keys()].sort()).toEqual(Object.keys(SITE_COLUMN_INSERT).sort());
    for (const [t, want] of Object.entries(SITE_COLUMN_INSERT)) {
      expect(colInsertByTable.get(t)?.sort(), `${t}:INSERT`).toEqual([...want].sort());
    }

    // Forbidden tables stay completely out of reach.
    const touched = new Set(cols.map((r) => r.t));
    for (const forbidden of ['stored_files', 'table_sessions', 'table_session_lines', 'persons', 'pos_sales_receipts', 'journal_entries', 'audit_log']) {
      expect(touched.has(forbidden), forbidden).toBe(false);
    }
  });
});

describe('T-778 WO-1 shareat_site RESTRICTIVE policies, security_barrier view, and withSitePrincipal', () => {
  it('site_orders & site_order_events: enforces bound store, pay_method/status match, own-order event INSERT, token/phone read, and cross-org isolation [kills: policy dropped/widened]', async () => {
    const tok1 = tokenHex();
    const tok2 = tokenHex();
    const phone1 = '+639170001111';
    const phone2 = '+639170002222';

    // Valid COD -> placed and wallet -> awaiting_payment at bound storeA succeed.
    const order1Id = await withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok1 }, async (tx) => {
      const r = (await tx.execute(dsql`
        insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
        values (${orgId}, ${storeA}, 'placed', 'Ana', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tok1}, ${uid('jti')})
        returning id`)) as unknown as { id: string }[];
      return r[0]!.id;
    });
    const order2Id = await withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok2 }, async (tx) => {
      const r = (await tx.execute(dsql`
        insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
        values (${orgId}, ${storeA}, 'awaiting_payment', 'Ben', ${phone2}, 'pickup', 'wallet', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tok2}, ${uid('jti')})
        returning id`)) as unknown as { id: string }[];
      return r[0]!.id;
    });

    // Wrong-store order INSERT (bound to storeA, inserting storeB) refused.
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA }, (tx) =>
          tx.execute(dsql`
            insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
            values (${orgId}, ${storeB}, 'placed', 'WrongStore', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`),
        ),
      ),
      '42501',
    );

    // Mismatched pay_method/status pairs and non-initial status refused.
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA }, (tx) =>
          tx.execute(dsql`
            insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
            values (${orgId}, ${storeA}, 'placed', 'BadWallet', ${phone1}, 'pickup', 'wallet', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`),
        ),
      ),
      '42501',
    );
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA }, (tx) =>
          tx.execute(dsql`
            insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
            values (${orgId}, ${storeA}, 'awaiting_payment', 'BadCod', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`),
        ),
      ),
      '42501',
    );
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA }, (tx) =>
          tx.execute(dsql`
            insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
            values (${orgId}, ${storeA}, 'accepted', 'Cheater', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`),
        ),
      ),
      '42501',
    );

    // Own-order event INSERT with kind='placed' and bound store succeeds.
    await withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok1 }, async (tx) => {
      await tx.execute(dsql`
        insert into site_order_events (org_id, store_id, order_id, kind)
        values (${orgId}, ${storeA}, ${order1Id}, 'placed')`);
    });

    // Foreign event INSERT (tok1 inserting event for order2) refused.
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok1 }, (tx) =>
          tx.execute(dsql`
            insert into site_order_events (org_id, store_id, order_id, kind)
            values (${orgId}, ${storeA}, ${order2Id}, 'placed')`),
        ),
      ),
      '42501',
    );

    // Non-'placed' event kind or wrong store refused.
    expectCode(
      await refusal(() =>
        withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok1 }, (tx) =>
          tx.execute(dsql`
            insert into site_order_events (org_id, store_id, order_id, kind)
            values (${orgId}, ${storeA}, ${order1Id}, 'accepted')`),
        ),
      ),
      '42501',
    );

    // Both tokenHash and phone unset -> 0 rows.
    const unsetCount = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) => {
      const r = (await tx.execute(dsql`select id from site_orders`)) as unknown as { id: string }[];
      return r.length;
    });
    expect(unsetCount).toBe(0);

    // Matching tokenHash reads only that row.
    const byToken = await withSitePrincipal(orgId, { tokenHash: tok1 }, async (tx) => {
      const r = (await tx.execute(dsql`select contact_phone from site_orders`)) as unknown as { contact_phone: string }[];
      return r.map((x) => x.contact_phone);
    });
    expect(byToken).toEqual([phone1]);

    // Matching phone reads only that phone's rows.
    const byPhone = await withSitePrincipal(orgId, { phone: phone2 }, async (tx) => {
      const r = (await tx.execute(dsql`select contact_name from site_orders`)) as unknown as { contact_name: string }[];
      return r.map((x) => x.contact_name);
    });
    expect(byPhone).toEqual(['Ben']);

    // Second-org read refused (0 rows) even when knowing exact tokenHash and phone.
    const otherOrgRead = await withSitePrincipal(otherOrgId, { tokenHash: tok1, phone: phone1 }, async (tx) => {
      const r = (await tx.execute(dsql`select id from site_orders`)) as unknown as { id: string }[];
      return r.length;
    });
    expect(otherOrgRead).toBe(0);

    // shareat_site cannot UPDATE site_orders or SELECT site_order_events.
    expectCode(
      await refusal(() => withSitePrincipal(orgId, { tokenHash: tok1 }, (tx) => tx.execute(dsql`update site_orders set status = 'cancelled'`))),
      '42501',
    );
    expectCode(
      await refusal(() => withSitePrincipal(orgId, { tokenHash: tok1 }, (tx) => tx.execute(dsql`select id from site_order_events`))),
      '42501',
    );
  });

  it('site_unpaid_order_counts is security_barrier and counts only awaiting_payment in the bound org + store (ignoring another store and another org) [kills: view filter / security_barrier dropped]', async () => {
    const [viewMeta] = await sql<{ d: string; opts: string[] | null }[]>`
      select pg_get_viewdef('site_unpaid_order_counts'::regclass) d, c.reloptions as opts
        from pg_class c where c.oid = 'site_unpaid_order_counts'::regclass`;
    expect(viewMeta!.d).toContain('app_current_org()');
    expect(viewMeta!.d).toContain('app.site_store');
    expect(viewMeta!.d).toContain('awaiting_payment');
    expect(viewMeta!.opts).toContain('security_barrier=true');

    // Seed awaiting_payment orders in another store (storeB, same org) and another org (otherStore, otherOrgId).
    await sql`
      insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
      values
        (${orgId}, ${storeB}, 'awaiting_payment', 'StoreB Unpaid', '+639170003333', 'pickup', 'wallet', ${sampleLinesJson()}::text::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')}),
        (${otherOrgId}, ${otherStore}, 'awaiting_payment', 'OtherOrg Unpaid', '+639170004444', 'pickup', 'wallet', ${sampleLinesJson()}::text::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`;

    // Unset storeId -> 0 rows.
    const unset = await withSitePrincipal(orgId, {}, async (tx) => {
      const r = (await tx.execute(dsql`select store_id, unpaid_count from site_unpaid_order_counts`)) as unknown as unknown[];
      return r.length;
    });
    expect(unset).toBe(0);

    // Bound to storeA -> sees only storeA's 1 awaiting_payment row (excludes storeB and otherOrgId).
    const rowsA = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) => {
      return (await tx.execute(dsql`select store_id, unpaid_count from site_unpaid_order_counts`)) as unknown as {
        store_id: string;
        unpaid_count: number;
      }[];
    });
    expect(rowsA).toEqual([{ store_id: storeA, unpaid_count: 1 }]);

    // Cross-org binding with storeA's uuid under otherOrgId -> 0 rows.
    const crossOrg = await withSitePrincipal(otherOrgId, { storeId: storeA }, async (tx) => {
      const r = (await tx.execute(dsql`select store_id, unpaid_count from site_unpaid_order_counts`)) as unknown as unknown[];
      return r.length;
    });
    expect(crossOrg).toBe(0);
  });

  it('every one-store RESTRICTIVE policy (all 7 tables) isolates storeA from storeB and returns 0 when unbound; brv_site_online_only admits only online.% + pos.business_day_start_hour [kills: any policy dropped/widened]', async () => {
    const storePolicies = await sql<{ tablename: string; permissive: string; roles: string[]; cmd: string }[]>`
      select tablename, permissive, roles::text[] as roles, cmd
        from pg_policies
       where tablename = any(${STORE_SCOPED_TABLES}) and policyname like '%_site_own_store'
       order by 1`;
    expect(storePolicies.map((p) => `${p.tablename}:${p.permissive}:${p.cmd}:${p.roles.join()}`)).toEqual(
      STORE_SCOPED_TABLES.map((t) => `${t}:RESTRICTIVE:SELECT:${SITE_ROLE}`),
    );

    // Seed shared org catalogue rows so we can populate both storeA and storeB across all 7 store-scoped tables.
    const [cat] = await sql<{ id: string }[]>`
      insert into menu_categories (org_id, name, sort_order, status, created_by)
      values (${orgId}, ${uid('Cat')}, 0, 'active', ${personId}) returning id`;
    const [item] = await sql<{ id: string }[]>`
      insert into menu_items (org_id, category_id, name, item_type, sold_a_la_carte, sold_in_package_session, diner_orderable, sort_order, status, created_by)
      values (${orgId}, ${cat!.id}, ${uid('Item')}, 'a_la_carte', true, true, true, 0, 'active', ${personId}) returning id`;
    const [variant] = await sql<{ id: string }[]>`
      insert into menu_item_variants (org_id, menu_item_id, label, is_default, sort_order, status, created_by)
      values (${orgId}, ${item!.id}, null, true, 0, 'active', ${personId}) returning id`;
    await sql`
      insert into menu_depletion_rules (org_id, variant_id, effective_from, mode, created_by)
      values (${orgId}, ${variant!.id}, now(), 'no_stock', ${personId})`;
    const [optGrp] = await sql<{ id: string }[]>`
      insert into menu_option_groups (org_id, name, selection_mode, min_selections, max_selections, status, created_by)
      values (${orgId}, ${uid('Grp')}, 'single', 0, 1, 'active', ${personId}) returning id`;
    const [optVal] = await sql<{ id: string }[]>`
      insert into menu_option_values (org_id, option_group_id, name, sort_order, status, created_by)
      values (${orgId}, ${optGrp!.id}, ${uid('Val')}, 0, 'active', ${personId}) returning id`;

    // 1. kitchen_stations & 2. kitchen_routes (both storeA and storeB)
    const [ksA] = await sql<{ id: string }[]>`
      insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
      values (${orgId}, ${storeA}, 'Grill A', 1, 10, 'active', ${personId}) returning id`;
    const [ksB] = await sql<{ id: string }[]>`
      insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
      values (${orgId}, ${storeB}, 'Grill B', 1, 10, 'active', ${personId}) returning id`;
    await sql`
      insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, station_status, created_by)
      values (${orgId}, ${storeA}, ${item!.id}, ${ksA!.id}, 'active', ${personId}),
             (${orgId}, ${storeB}, ${item!.id}, ${ksB!.id}, 'active', ${personId})`;

    // 3. menu_daypart_versions (auto-created by trigger when inserting into menu_dayparts)
    await sql`
      insert into menu_dayparts (org_id, store_id, name, days, start_time, end_time, status, created_by)
      values (${orgId}, ${storeA}, 'Lunch A', '{0,1,2,3,4,5,6}'::smallint[], '10:00', '16:00', 'active', ${personId}),
             (${orgId}, ${storeB}, 'Lunch B', '{0,1,2,3,4,5,6}'::smallint[], '10:00', '16:00', 'active', ${personId})`;

    // 4. menu_offers (both storeA and storeB)
    await sql`
      insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, amount, created_by)
      values (${orgId}, ${storeA}, ${variant!.id}, 'online', now(), 199.00, ${personId}),
             (${orgId}, ${storeB}, ${variant!.id}, 'online', now(), 209.00, ${personId})`;

    // 5. menu_option_offers (both storeA and storeB)
    await sql`
      insert into menu_option_offers (org_id, store_id, option_value_id, channel, effective_from, price_delta, created_by)
      values (${orgId}, ${storeA}, ${optVal!.id}, 'online', now(), 15.00, ${personId}),
             (${orgId}, ${storeB}, ${optVal!.id}, 'online', now(), 25.00, ${personId})`;

    // 6. menu_sold_out (both storeA and storeB)
    await sql`
      insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id)
      values (${orgId}, ${storeA}, ${item!.id}, '2026-12-23', ${personId}),
             (${orgId}, ${storeB}, ${item!.id}, '2026-12-23', ${personId})`;

    // 7. pos_day_closes (both storeA and storeB)
    const [termA] = await sql<{ id: string }[]>`
      insert into pos_terminals (org_id, store_id, terminal_no, created_by)
      values (${orgId}, ${storeA}, 1, ${personId}) returning id`;
    const [termB] = await sql<{ id: string }[]>`
      insert into pos_terminals (org_id, store_id, terminal_no, created_by)
      values (${orgId}, ${storeB}, 1, ${personId}) returning id`;
    await sql`
      insert into pos_day_closes (org_id, store_id, terminal_id, z_no, business_date, window_start, window_end, receipt_count, gross_total, closed_by, approved_by)
      values (${orgId}, ${storeA}, ${termA!.id}, 1, '2026-12-22', now() - interval '12 hours', now() - interval '1 hour', 0, 0.00, ${personId}, ${personId}),
             (${orgId}, ${storeB}, ${termB!.id}, 1, '2026-12-22', now() - interval '12 hours', now() - interval '1 hour', 0, 0.00, ${personId}, ${personId})`;

    // Verify ALL 7 tables: unbound returns 0 rows, bound to storeA returns ONLY storeA rows.
    for (const table of STORE_SCOPED_TABLES) {
      const unbound = await withSitePrincipal(orgId, {}, async (tx) => {
        const r = (await tx.execute(dsql.raw(`select store_id from "${table}"`))) as unknown as { store_id: string }[];
        return r.map((x) => x.store_id);
      });
      expect(unbound, `${table} unbound`).toEqual([]);

      const boundA = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) => {
        const r = (await tx.execute(dsql.raw(`select store_id from "${table}"`))) as unknown as { store_id: string }[];
        return r.map((x) => x.store_id);
      });
      expect(boundA.length, `${table} bound to storeA should have >= 1 row`).toBeGreaterThanOrEqual(1);
      expect(boundA.every((id) => id === storeA), `${table} must never return storeB`).toBe(true);
    }

    // business_rule_values: only online.% and pos.business_day_start_hour visible (and never another org's rules).
    await sql`
      insert into business_rule_values (org_id, key, value, effective_from, reason)
      values (${orgId}, 'online.delivery_fee_pesos', 50, '2026-01-01', 'test'),
             (${orgId}, 'pos.business_day_start_hour', 5, '2026-01-01', 'test'),
             (${orgId}, 'customer.app_enabled', 1, '2026-01-01', 'test'),
             (${orgId}, 'payroll.secret_rule_wo1', 9, '2026-01-01', 'test'),
             (${otherOrgId}, 'online.delivery_fee_pesos', 99, '2026-01-01', 'other org')`;

    const seenKeys = await withSitePrincipal(orgId, {}, async (tx) =>
      ((await tx.execute(dsql`select key, value::int as v from business_rule_values order by key`)) as unknown as { key: string; v: number }[]),
    );
    expect(seenKeys).toEqual([
      { key: 'online.delivery_fee_pesos', v: 50 },
      { key: 'pos.business_day_start_hour', v: 5 },
    ]);
  });

  it('withSitePrincipal switches to shareat_site and reverts cleanly on the SAME connection at commit [kills: session-scoped switch]', async () => {
    const inside = await withSitePrincipal(orgId, { storeId: storeA, tokenHash: 'abc', phone: '+639171234567' }, async (tx) => {
      const r = (await tx.execute(
        dsql`select pg_backend_pid() as pid, current_user as u, current_setting('app.principal_kind') as k,
                    current_setting('app.site_store') as s, current_setting('app.site_token_hash') as th,
                    current_setting('app.site_phone') as ph`,
      )) as unknown as { pid: number; u: string; k: string; s: string; th: string; ph: string }[];
      return r[0]!;
    });
    expect(inside).toMatchObject({ u: SITE_ROLE, k: 'site', s: storeA, th: 'abc', ph: '+639171234567' });

    // Read on the SAME backend connection (pg_backend_pid matches) immediately after commit.
    let after: { pid: number; u: string; s: string | null; th: string | null; ph: string | null; orgIsNull: boolean } | undefined;
    for (let attempt = 0; attempt < 10; attempt++) {
      const probe = await transaction(async (tx) => {
        const r = (await tx.execute(
          dsql`select pg_backend_pid() as pid, current_user as u,
                      nullif(current_setting('app.site_store', true), '') as s,
                      nullif(current_setting('app.site_token_hash', true), '') as th,
                      nullif(current_setting('app.site_phone', true), '') as ph,
                      app_current_org() is null as "orgIsNull"`,
        )) as unknown as { pid: number; u: string; s: string | null; th: string | null; ph: string | null; orgIsNull: boolean }[];
        return r[0]!;
      });
      if (probe.pid === inside.pid) {
        after = probe;
        break;
      }
    }
    expect(after, `expected to observe commit revert on same backend pid ${inside.pid}`).toBeDefined();
    expect(after!.pid).toBe(inside.pid);
    expect(after!.u).not.toBe(SITE_ROLE);
    expect(after!.s).toBeNull();
    expect(after!.th).toBeNull();
    expect(after!.ph).toBeNull();
    expect(after!.orgIsNull).toBe(true);
    // Keep otherPersonId referenced for strict noUnusedLocals hygiene if enabled.
    expect(otherPersonId).toBeTruthy();
  });
});
