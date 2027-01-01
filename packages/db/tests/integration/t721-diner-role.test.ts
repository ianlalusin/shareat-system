/**
 * T-721 - the diner database role (migration 0323). The grants are pinned EXACTLY: adding a table or a column to the diner role makes this go red until the migration and
 * this list say so. TEST_DATABASE_URL with a `_test` name only.
 * MUTANT INDEX: role LOGIN / superuser / BYPASSRLS; a table-level grant on table_sessions or stores; a grant on table_session_lines, persons, audit_log; DELETE or TRUNCATE;
 * a member of shareat_app (the wrong direction); the policies dropped; brv_diner_customer_only dropped (the role then reads every business rule); withDinerPrincipal not switching role or not transaction-scoped.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
process.env.DATABASE_URL = url;

import { closeDb, DINER_ROLE, withDinerPrincipal } from '../../src';

const sql = postgres(url, { max: 3 });
/** The tables and the view migration 0328 (T-722) granted SELECT on; the list is pinned in t722-diner-menu-grants.test.ts. */
const T722_TABLES = new Set(['menu_categories', 'menu_items', 'menu_item_variants', 'menu_option_groups', 'menu_option_values', 'menu_option_group_links', 'menu_option_link_values', 'menu_package_refills', 'menu_offers', 'menu_option_offers', 'menu_daypart_versions', 'kitchen_stations', 'kitchen_routes', 'diner_session_package', 'diner_session_pacing', 'diner_bill_lines', 'diner_bill_discounts', 'diner_bill_charges', 'diner_bill_context', 'diner_request_progress', 'diner_griller_offer', 'diner_bill_loyalty', 'diner_bill_voucher']); // diner_bill_voucher: T-801 (0375); diner_bill_loyalty: T-734 (0337); diner_session_pacing: T-723 (0330), pinned in t723-diner-orders-grants.test.ts; the six T-733 (0331) views, pinned in t733-diner-service-grants.test.ts
afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-721 shareat_diner', () => {
  it('is NOLOGIN, no superuser, no BYPASSRLS, no inheritance of anything [kills: a login role]', async () => {
    const [r] = await sql<{ rolcanlogin: boolean; rolsuper: boolean; rolbypassrls: boolean; rolcreatedb: boolean }[]>`select rolcanlogin, rolsuper, rolbypassrls, rolcreatedb from pg_roles where rolname = ${DINER_ROLE}`;
    expect(r).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreatedb: false });
    const members = await sql`select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = ${DINER_ROLE}`;
    expect(members, 'the diner role is a member of nothing').toHaveLength(0);
  });

  it('holds exactly these column grants and table grants, nothing else [kills: a wide grant]', async () => {
    const cols = await sql<{ t: string; c: string; p: string }[]>`
      select table_name t, column_name c, privilege_type p from information_schema.column_privileges
       where grantee = ${DINER_ROLE} and table_schema = 'public' order by 1, 2, 3`;
    const byTable = new Map<string, Set<string>>();
    for (const r of cols) byTable.set(`${r.t}:${r.p}`, (byTable.get(`${r.t}:${r.p}`) ?? new Set()).add(r.c));
    const got = Object.fromEntries([...byTable].map(([k, v]) => [k, [...v].sort()]));
    // column_privileges also lists the columns a TABLE-level grant covers, so the table-level grants are pinned separately below.
    const tables = await sql<{ t: string; p: string }[]>`select table_name t, privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' order by 1, 2`;
    // T-722 (migration 0328) added the menu catalogue and one view, pinned in t722-diner-menu-grants.test.ts; T-721's own grants are pinned here.
    // T-734 (migration 0336) added the loyalty member surface (loyalty_* , persons, person_identities, audit_log), pinned in t734-diner-member.test.ts.
    const t734 = (t: string) => t.startsWith('loyalty_') || t === 'persons' || t === 'person_identities' || t === 'audit_log';
    expect(tables.filter((r) => !T722_TABLES.has(r.t) && !t734(r.t)).map((r) => `${r.t}:${r.p}`)).toEqual(['diner_join_codes:SELECT', 'diner_participants:INSERT', 'diner_participants:SELECT']);
    expect(got['stores:SELECT']).toEqual(['code', 'id', 'name', 'org_id', 'timezone']); // timezone: T-722
    expect(got['pos_stores:SELECT']).toEqual(['diner_app_enabled', 'google_review_url', 'id', 'mode', 'org_id', 'refill_cooldown_seconds', 'refill_first_serving_minutes', 'refill_kitchen_minutes', 'store_id']); // T-727: the store's own diner switch; T-723: the three refill timings of the hard pacing gates; T-731: its Google review link
    expect(got['diner_feedback:SELECT']).toEqual(['id', 'org_id', 'participant_id', 'rating', 'session_id', 'store_id']); // T-731: never the suggestion or the name
    expect(got['diner_feedback:INSERT']).toEqual(['alert', 'name', 'org_id', 'participant_id', 'rating', 'session_id', 'store_id', 'suggestion']);
    expect(got['table_sessions:SELECT']).toEqual(['heads_cashier', 'heads_server', 'id', 'mode', 'org_id', 'stand_id', 'status', 'store_id']);
    expect(got['pos_stands:SELECT']).toEqual(['id', 'name', 'number', 'org_id', 'store_id']);
    expect(got['business_rule_values:SELECT']).toEqual(['created_at', 'effective_from', 'id', 'key', 'org_id', 'value']);
    expect(got['diner_participants:UPDATE']).toEqual(['ip_hash']);
    expect(Object.keys(got).filter((k) => (k.endsWith(':INSERT') || k.endsWith(':UPDATE')) && !t734(k.split(':')[0]!)).sort()).toEqual(['diner_feedback:INSERT', 'diner_order_requests:INSERT', 'diner_participants:INSERT', 'diner_participants:UPDATE', 'diner_service_requests:INSERT', 'diner_service_requests:UPDATE']); // diner_order_requests: T-723, its columns pinned in t723-diner-orders-grants.test.ts; diner_service_requests: T-733 (0332), UPDATE of status + handled_at for the bill-request cancel: T-738 S3 (0347)
    expect(Object.keys(got).filter((k) => (k.endsWith(':DELETE') || k.endsWith(':TRUNCATE')) && !t734(k.split(':')[0]!))).toEqual([]);
    const touched = new Set(cols.map((r) => r.t));
    for (const t of ['stored_files', 'table_session_lines']) expect(touched.has(t), t).toBe(false); // T-722 gave the role a view and menu tables, never these
    for (const forbidden of ['table_session_lines', 'pos_sales_receipts', 'journal_entries']) // persons and audit_log: T-734's narrow column grants, pinned in t734-diner-member.test.ts
      expect(touched.has(forbidden), forbidden).toBe(false);
  });

  it('shareat_app may SET the role (production login) but does not inherit it [kills: wrong direction / inherit]', async () => {
    const [m] = await sql<{ inherit_option: boolean; set_option: boolean }[]>`
      select inherit_option, set_option from pg_auth_members am join pg_roles g on g.oid = am.roleid join pg_roles r on r.oid = am.member where g.rolname = ${DINER_ROLE} and r.rolname = 'shareat_app'`;
    expect(m).toEqual({ inherit_option: false, set_option: true });
  });

  it('both tables are org-isolated and FORCEd [kills: the policy dropped]', async () => {
    const rows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`select relname, relrowsecurity, relforcerowsecurity from pg_class where relname in ('diner_join_codes','diner_participants')`;
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await sql<{ tablename: string }[]>`select tablename from pg_policies where tablename in ('diner_join_codes','diner_participants')`;
    expect(pol.map((p) => p.tablename).sort()).toEqual(['diner_join_codes', 'diner_participants']);
  });

  it('the diner role reads customer.* business rules only, no other row [kills: brv_diner_customer_only dropped or widened]', async () => {
    const code = `t721brv${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    const orgId = org!.id;
    await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values
      (${orgId}, 'customer.app_enabled', 1, '2026-01-01', 'test'), (${orgId}, 'payroll.test_rule_t721', 5, '2026-01-01', 'test')`;
    const seen = await withDinerPrincipal(orgId, async (tx) => {
      const r = (await tx.execute("select key from business_rule_values order by key" as never)) as unknown as { key: string }[];
      return r.map((x) => x.key);
    });
    expect(seen).toEqual(['customer.app_enabled']);
    const other = await withDinerPrincipal(orgId, async (tx) => {
      const r = (await tx.execute("select key from business_rule_values where key = 'payroll.test_rule_t721'" as never)) as unknown as unknown[];
      return r.length;
    });
    expect(other).toBe(0);
    const pol = await sql<{ permissive: string; roles: string[]; cmd: string }[]>`select permissive, roles::text[] as roles, cmd from pg_policies where tablename = 'business_rule_values' and policyname = 'brv_diner_customer_only'`;
    expect(pol).toEqual([{ permissive: 'RESTRICTIVE', roles: [DINER_ROLE], cmd: 'SELECT' }]);
  });

  it('withDinerPrincipal switches to the role and reverts at commit [kills: a session-scoped switch]', async () => {
    const org = '00000000-0000-4000-8000-000000000721';
    const inside = await withDinerPrincipal(org, async (tx) => {
      const r = (await tx.execute('select current_user as u, current_setting(\'app.principal_kind\') as k' as never)) as unknown as { u: string; k: string }[];
      return r[0]!;
    });
    expect(inside).toEqual({ u: DINER_ROLE, k: 'diner' });
    const [after] = await sql<{ u: string }[]>`select current_user as u`;
    expect(after!.u).not.toBe(DINER_ROLE);
  });
});
