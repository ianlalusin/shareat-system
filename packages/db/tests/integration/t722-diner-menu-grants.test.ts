/**
 * T-722 - what migration 0328 gave the diner role (shareat_diner), pinned EXACTLY, plus the new table's RLS. TEST_DATABASE_URL with a `_test` name only.
 * MUTANT INDEX: a table-level grant on menu_sold_out or menu_item_photos (the role would read who marked a day sold out, and the file behind a photo); ANY grant on stored_files or
 * table_session_lines; a write grant on a menu table; pos_day_closes widened past its three columns; the package view without its org filter; brv_diner_customer_only widened past the one
 * day-start key; menu_item_photos without ENABLE + FORCE or without its same-org FKs; the shareat_app grants on menu_item_photos widened (no UPDATE of the item id).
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
afterAll(async () => {
  await sql.end();
  await closeDb();
});

// 0333 narrowed ten of the thirteen to named columns (see t722f-diner-menu-narrow.test.ts); these three stay whole-row (the in-force functions return the table's row type; no person columns but created_by on the offers)
const MENU_TABLES = ['menu_daypart_versions', 'menu_offers', 'menu_option_offers'];
const NARROWED: Record<string, string[]> = {
  kitchen_routes: ['id', 'menu_item_id', 'org_id', 'station_id', 'store_id'],
  kitchen_stations: ['id', 'name', 'org_id', 'print_on_outage', 'sla_minutes', 'sort_order', 'status', 'store_id'],
  menu_categories: ['id', 'name', 'org_id', 'parent_id', 'sort_order', 'status'],
  menu_item_variants: ['id', 'is_default', 'label', 'menu_item_id', 'org_id', 'sort_order', 'status'],
  menu_items: ['category_id', 'description', 'diner_orderable', 'id', 'item_type', 'name', 'org_id', 'refill_is_side', 'sold_a_la_carte', 'sold_in_package_session', 'sort_order', 'status'],
  menu_option_group_links: ['id', 'max_selections', 'menu_item_id', 'min_selections', 'option_group_id', 'org_id', 'sort_order', 'status', 'variant_id'],
  menu_option_groups: ['id', 'max_selections', 'min_selections', 'name', 'org_id', 'selection_mode', 'status'],
  menu_option_link_values: ['link_id', 'option_group_id', 'option_value_id', 'org_id'],
  menu_option_values: ['id', 'name', 'option_group_id', 'org_id', 'sort_order', 'status'],
  menu_package_refills: ['id', 'org_id', 'package_variant_id', 'refill_item_id', 'status'],
};

/** T-734 (migration 0336) added the loyalty member surface; its grants are pinned exactly in packages/domain/tests/integration/t734-diner-member.test.ts. */
const T734 = (t: string): boolean => t.startsWith('loyalty_') || t === 'persons' || t === 'person_identities' || t === 'audit_log';

describe('T-722 shareat_diner grants (migration 0328)', () => {
  it('SELECT on exactly the menu catalogue and the package view at table level, nothing more [kills: a wide grant]', async () => {
    const rows = await sql<{ t: string; p: string }[]>`select table_name t, privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' order by 1, 2`;
    const t721 = new Set(['diner_join_codes', 'diner_participants']);
    const mine = rows.filter((r) => !t721.has(r.t) && !T734(r.t));
    expect(mine.map((r) => `${r.t}:${r.p}`)).toEqual([...MENU_TABLES, 'diner_session_package', 'diner_session_pacing', 'diner_bill_lines', 'diner_bill_discounts', 'diner_bill_charges', 'diner_bill_context', 'diner_request_progress', 'diner_griller_offer', 'diner_bill_loyalty', 'diner_bill_voucher'].sort().map((t) => `${t}:SELECT`));
  });

  it('column-level only on menu_sold_out (not who marked it, not why), menu_item_photos (not the file, not who), pos_day_closes (a date) [kills: staff-only columns readable]', async () => {
    const cols = await sql<{ t: string; c: string; p: string }[]>`
      select table_name t, column_name c, privilege_type p from information_schema.column_privileges
       where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name in ('menu_sold_out', 'menu_item_photos', 'pos_day_closes') order by 1, 2`;
    const by = (t: string) => cols.filter((r) => r.t === t).map((r) => r.c);
    expect(by('menu_sold_out')).toEqual(['business_date', 'cleared_at', 'id', 'menu_item_id', 'org_id', 'store_id', 'variant_id']);
    expect(by('menu_item_photos')).toEqual(['id', 'item_id', 'org_id', 'updated_at']);
    expect(by('pos_day_closes')).toEqual(['business_date', 'org_id', 'store_id']);
    expect(cols.every((r) => r.p === 'SELECT')).toBe(true);
    const tables = await sql<{ t: string }[]>`select table_name t from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name in ('menu_sold_out', 'menu_item_photos', 'pos_day_closes', 'stored_files', 'table_session_lines')`;
    expect(tables, 'no table-level grant on these').toEqual([]);
    const any = await sql<{ t: string }[]>`select distinct table_name t from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name in ('stored_files', 'table_session_lines')`;
    expect(any, 'nothing at all on stored_files, lines (persons and audit_log: T-734, pinned there)').toEqual([]);
  });

  it('0333: the ten narrowed catalogue tables are granted by NAMED columns only, never created_by / created_at / updated_at [kills: a table-level grant back]', async () => {
    const cols = await sql<{ t: string; c: string }[]>`select table_name t, column_name c from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and privilege_type = 'SELECT' and table_name = any(${Object.keys(NARROWED)}) order by 1, 2`;
    for (const [t, want] of Object.entries(NARROWED)) expect(cols.filter((r) => r.t === t).map((r) => r.c), t).toEqual(want);
  });

  it('the role has no write on any of it [kills: INSERT/UPDATE/DELETE on a menu table]', async () => {
    const writes = await sql<{ t: string; p: string }[]>`
      select table_name t, privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and privilege_type <> 'SELECT'
      union select table_name, privilege_type from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and privilege_type <> 'SELECT'`;
    expect(writes.filter((r) => !T734(r.t)).map((r) => `${r.t}:${r.p}`).sort()).toEqual(['diner_feedback:INSERT', 'diner_order_requests:INSERT', 'diner_participants:INSERT', 'diner_participants:UPDATE', 'diner_service_requests:INSERT', 'diner_service_requests:UPDATE']); // diner_order_requests: T-723 (0330); diner_feedback: T-731 (0331); diner_service_requests: T-733 (0332), UPDATE: T-738 S3 (0347)
  });

  it('stores.timezone and the three pos_day_closes columns are granted; the business-day hour is a RULE row the role may read (one key) [kills: widened policy]', async () => {
    const code = `t722p${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    const orgId = org!.id;
    await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values
      (${orgId}, 'customer.app_enabled', 1, '2026-01-01', 'test'), (${orgId}, 'pos.business_day_start_hour', 5, '2026-01-01', 'test'), (${orgId}, 'payroll.test_rule_t722', 7, '2026-01-01', 'test'), (${orgId}, 'tax.vat_percent', 12, '2026-01-01', 'test')`;
    const seen = await withDinerPrincipal(orgId, async (tx) => ((await tx.execute('select key from business_rule_values order by key' as never)) as unknown as { key: string }[]).map((r) => r.key));
    expect(seen).toEqual(['customer.app_enabled', 'pos.business_day_start_hour', 'tax.vat_percent']); // tax.vat_percent: T-733 (0331), one of the two rates the phone's bill reads
    const [pol] = await sql<{ qual: string }[]>`select qual from pg_policies where tablename = 'business_rule_values' and policyname = 'brv_diner_customer_only'`;
    expect(pol!.qual).toContain('pos.business_day_start_hour');
  });

  it('menu_item_photos is org-isolated and FORCEd, with same-org foreign keys to the item, the file and the person [kills: RLS / same-org FK dropped]', async () => {
    const [r] = await sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'menu_item_photos'`;
    expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await sql<{ policyname: string }[]>`select policyname from pg_policies where tablename = 'menu_item_photos'`;
    expect(pol.map((p) => p.policyname)).toEqual(['menu_item_photos_org_isolation']);
    const fks = await sql<{ conname: string }[]>`select conname from pg_constraint where conrelid = 'menu_item_photos'::regclass and contype = 'f' and conname like '%same_org_fk' order by 1`;
    expect(fks.map((f) => f.conname)).toEqual(['menu_item_photos_file_same_org_fk', 'menu_item_photos_item_same_org_fk', 'menu_item_photos_updated_by_same_org_fk']);
    const app = await sql<{ p: string }[]>`select privilege_type p from information_schema.table_privileges where grantee = 'shareat_app' and table_name = 'menu_item_photos' order by 1`;
    expect(app.map((a) => a.p)).toEqual(['DELETE', 'INSERT', 'SELECT']);
    const upd = await sql<{ c: string }[]>`select column_name c from information_schema.column_privileges where grantee = 'shareat_app' and table_name = 'menu_item_photos' and privilege_type = 'UPDATE' order by 1`;
    expect(upd.map((u) => u.c), 'the item id and the org can never be changed on a photo row').toEqual(['stored_file_id', 'updated_at', 'updated_by']);
  });

  it('the package view is filtered by the caller\'s org: another org\'s phone sees none of it [kills: view without the org filter]', async () => {
    const def = await sql<{ d: string }[]>`select pg_get_viewdef('diner_session_package'::regclass) d`;
    expect(def[0]!.d).toContain('app_current_org()');
    expect(def[0]!.d).toMatch(/kind\)::text = 'package'|kind = 'package'/);
    const n = await withDinerPrincipal('00000000-0000-4000-8000-000000000722', async (tx) => ((await tx.execute('select count(*)::int n from diner_session_package' as never)) as unknown as { n: number }[])[0]!.n);
    expect(n).toBe(0);
  });

  it('stored_files accepts the menu_item_photo purpose and still refuses an unknown one [kills: CHECK not widened]', async () => {
    const [c] = await sql<{ d: string }[]>`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'stored_files_purpose_check'`;
    expect(c!.d).toContain('menu_item_photo');
    expect(c!.d).toContain('punch_photo');
    expect(c!.d).not.toContain('anything_else');
  });
});
