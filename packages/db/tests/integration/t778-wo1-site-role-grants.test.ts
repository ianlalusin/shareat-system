/**
 * T-778 WO-1 (migration 0360) - `shareat_site` database role, exact grant pin, RESTRICTIVE policies,
 * `site_unpaid_order_counts` view, and `withSitePrincipal`. Modeled on t721-diner-role.test.ts and
 * t722-diner-menu-grants.test.ts. Real Postgres via TEST_DATABASE_URL (`_test` name guard).
 *
 * MUTANT INDEX:
 *  - role LOGIN / superuser / BYPASSRLS / member of shareat_app
 *  - wide table grant on site_orders / stores / pos_stores / menu_sold_out / menu_item_photos / pos_day_closes / business_rule_values
 *  - UPDATE or DELETE granted to shareat_site; confirm/tender/person columns readable on site_orders; SELECT on site_order_events
 *  - site_orders_site_read / site_orders_site_insert / brv_site_online_only / *_site_own_store policies dropped or widened
 *  - site_unpaid_order_counts missing org or store filter
 *  - withSitePrincipal not transaction-scoped
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeDb, SITE_ROLE, withSitePrincipal } from '../../src';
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
  stores: ['code', 'id', 'name', 'org_id', 'timezone'],
};

const SITE_COLUMN_INSERT: Readonly<Record<string, readonly string[]>> = {
  site_order_events: ['at', 'id', 'kind', 'note', 'order_id', 'org_id', 'store_id'],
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
let storeA: string;
let storeB: string;
let personId: string;

beforeAll(async () => {
  const code = uid('site');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  orgId = o!.id;
  const [sA] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('SA')}, 'Lipa') returning id`;
  const [sB] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('SB')}, 'Malvar') returning id`;
  storeA = sA!.id;
  storeB = sB!.id;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${uid('Staff')}) returning id`;
  personId = p!.id;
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

describe('T-778 WO-1 shareat_site RESTRICTIVE policies, view, and withSitePrincipal', () => {
  it('site_orders: unset token+phone reads 0 rows; token or phone reads only matching rows; INSERT allows only placed/awaiting_payment; no UPDATE/DELETE [kills: policy dropped]', async () => {
    const tok1 = tokenHex();
    const tok2 = tokenHex();
    const phone1 = '+639170001111';
    const phone2 = '+639170002222';

    // Insert via withSitePrincipal as 'placed' and 'awaiting_payment' succeeds.
    await withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok1 }, async (tx) => {
      await tx.execute(dsql`
        insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
        values (${orgId}, ${storeA}, 'placed', 'Ana', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tok1}, ${uid('jti')})`);
    });
    await withSitePrincipal(orgId, { storeId: storeA, tokenHash: tok2 }, async (tx) => {
      await tx.execute(dsql`
        insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
        values (${orgId}, ${storeA}, 'awaiting_payment', 'Ben', ${phone2}, 'pickup', 'wallet', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tok2}, ${uid('jti')})`);
    });

    // Inserting with status 'accepted' as shareat_site must fail RLS.
    const badStatusErr = await refusal(() =>
      withSitePrincipal(orgId, { storeId: storeA }, (tx) =>
        tx.execute(dsql`
          insert into site_orders (org_id, store_id, status, contact_name, contact_phone, fulfilment, pay_method, lines, subtotal, delivery_fee, total, token_hash, checkout_jti)
          values (${orgId}, ${storeA}, 'accepted', 'Cheater', ${phone1}, 'pickup', 'cod', ${sampleLinesJson()}::jsonb, 200.00, 0.00, 200.00, ${tokenHex()}, ${uid('jti')})`),
      ),
    );
    expectCode(badStatusErr, '42501');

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

  it('site_unpaid_order_counts exposes only (store_id, unpaid_count) for the bound store [kills: view filter dropped]', async () => {
    const [def] = await sql<{ d: string }[]>`select pg_get_viewdef('site_unpaid_order_counts'::regclass) d`;
    expect(def!.d).toContain('app_current_org()');
    expect(def!.d).toContain('app.site_store');
    expect(def!.d).toContain('awaiting_payment');

    // Unset storeId -> 0 rows.
    const unset = await withSitePrincipal(orgId, {}, async (tx) => {
      const r = (await tx.execute(dsql`select store_id, unpaid_count from site_unpaid_order_counts`)) as unknown as unknown[];
      return r.length;
    });
    expect(unset).toBe(0);

    // Bound to storeA -> counts only awaiting_payment rows at storeA (1 from previous test).
    const rows = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) => {
      return (await tx.execute(dsql`select store_id, unpaid_count from site_unpaid_order_counts`)) as unknown as {
        store_id: string;
        unpaid_count: number;
      }[];
    });
    expect(rows).toEqual([{ store_id: storeA, unpaid_count: 1 }]);
  });

  it('one-store RESTRICTIVE policies guard the 7 store-keyed tables and brv_site_online_only admits only online.% + pos.business_day_start_hour [kills: policy dropped/widened]', async () => {
    const storePolicies = await sql<{ tablename: string; permissive: string; roles: string[]; cmd: string }[]>`
      select tablename, permissive, roles::text[] as roles, cmd
        from pg_policies
       where tablename = any(${STORE_SCOPED_TABLES}) and policyname like '%_site_own_store'
       order by 1`;
    expect(storePolicies.map((p) => `${p.tablename}:${p.permissive}:${p.cmd}:${p.roles.join()}`)).toEqual(
      STORE_SCOPED_TABLES.map((t) => `${t}:RESTRICTIVE:SELECT:${SITE_ROLE}`),
    );

    // Seed kitchen stations in storeA and storeB; verify app.site_store isolates storeA from storeB and unset = 0.
    await sql`
      insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
      values (${orgId}, ${storeA}, 'Grill A', 1, 10, 'active', ${personId}),
             (${orgId}, ${storeB}, 'Grill B', 1, 10, 'active', ${personId})`;

    const noStore = await withSitePrincipal(orgId, {}, async (tx) =>
      ((await tx.execute(dsql`select name from kitchen_stations`)) as unknown as { name: string }[]).map((r) => r.name),
    );
    expect(noStore).toEqual([]);

    const onlyA = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) =>
      ((await tx.execute(dsql`select name from kitchen_stations`)) as unknown as { name: string }[]).map((r) => r.name),
    );
    expect(onlyA).toEqual(['Grill A']);

    // business_rule_values: only online.% and pos.business_day_start_hour visible.
    await sql`
      insert into business_rule_values (org_id, key, value, effective_from, reason)
      values (${orgId}, 'online.delivery_fee_pesos', 50, '2026-01-01', 'test'),
             (${orgId}, 'pos.business_day_start_hour', 5, '2026-01-01', 'test'),
             (${orgId}, 'customer.app_enabled', 1, '2026-01-01', 'test'),
             (${orgId}, 'payroll.secret_rule_wo1', 9, '2026-01-01', 'test')`;

    const seenKeys = await withSitePrincipal(orgId, {}, async (tx) =>
      ((await tx.execute(dsql`select key from business_rule_values order by key`)) as unknown as { key: string }[]).map((r) => r.key),
    );
    expect(seenKeys).toEqual(['online.delivery_fee_pesos', 'pos.business_day_start_hour']);
  });

  it('withSitePrincipal switches to shareat_site and reverts cleanly at commit [kills: session-scoped switch]', async () => {
    const inside = await withSitePrincipal(orgId, { storeId: storeA }, async (tx) => {
      const r = (await tx.execute(
        dsql`select current_user as u, current_setting('app.principal_kind') as k, current_setting('app.site_store') as s`,
      )) as unknown as { u: string; k: string; s: string }[];
      return r[0]!;
    });
    expect(inside).toEqual({ u: SITE_ROLE, k: 'site', s: storeA });

    const [after] = await sql<{ u: string }[]>`select current_user as u`;
    expect(after!.u).not.toBe(SITE_ROLE);
  });
});
