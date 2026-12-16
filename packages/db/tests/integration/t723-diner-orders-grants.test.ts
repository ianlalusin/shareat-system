import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-723 (migration 0330) - what the diner role may do with order requests, pinned exactly. docs/tasks/723-diner-orders.md ruling 2.
 * Fails on: a wide grant (UPDATE, DELETE, decided_by or confirmed_line_ids readable, a grant on the lines table), the own-participant policies dropped, the shape CHECK dropped,
 * the state_version trigger function callable, the side-limit rule widened to other keys, the pacing view without its org filter.
 */
const url = process.env.TEST_DATABASE_URL!;
process.env.DATABASE_URL = url;

import { closeDb, DINER_ROLE } from '../../src';

const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await sql.end();
  await closeDb();
});

describe('T-723 shareat_diner on diner_order_requests (migration 0330)', () => {
  it('SELECT and INSERT by column, no UPDATE, no DELETE, never decided_by or confirmed_line_ids [kills: a wide grant]', async () => {
    const cols = await sql<{ c: string; p: string }[]>`select column_name c, privilege_type p from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name = 'diner_order_requests' order by 2, 1`;
    const by = (p: string) => cols.filter((r) => r.p === p).map((r) => r.c).sort();
    expect(by('SELECT')).toEqual(['created_at', 'decided_at', 'decline_reason', 'expires_at', 'id', 'kind', 'lines', 'org_id', 'participant_id', 'session_id', 'status', 'store_id']);
    expect(by('INSERT')).toEqual(['expires_at', 'id', 'kind', 'lines', 'org_id', 'participant_id', 'session_id', 'store_id']);
    expect(by('UPDATE')).toEqual([]);
    expect(by('DELETE')).toEqual([]);
    const tableLevel = await sql`select 1 from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_name = 'diner_order_requests'`;
    expect(tableLevel, 'no table-level grant').toHaveLength(0);
  });

  it('the pacing view is the only way to the package and refill lines; the lines table stays out of reach [kills: a grant on table_session_lines]', async () => {
    const lines = await sql`select 1 from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_name = 'table_session_lines'`;
    expect(lines).toHaveLength(0);
    const view = await sql<{ p: string }[]>`select privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_name = 'diner_session_pacing'`;
    expect(view.map((r) => r.p)).toEqual(['SELECT']);
    const [d] = await sql<{ d: string }[]>`select pg_get_viewdef('diner_session_pacing'::regclass) d`;
    expect(d!.d).toContain('app_current_org()');
    expect(d!.d).toContain("'open'");
    expect(d!.d, 'pinned to the bound participant\'s own table').toContain('app.diner_participant');
    const cols = await sql<{ c: string }[]>`select column_name c from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_name = 'pos_stores' and column_name like 'refill%' order by 1`;
    expect(cols.map((r) => r.c)).toEqual(['refill_cooldown_seconds', 'refill_first_serving_minutes', 'refill_kitchen_minutes']);
  });

  it('the table is org-isolated and FORCEd, with two RESTRICTIVE diner-only policies [kills: own-participant policies dropped]', async () => {
    const [r] = await sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'diner_order_requests'`;
    expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await sql<{ policyname: string; permissive: string; roles: string[]; cmd: string }[]>`select policyname, permissive, roles::text[] as roles, cmd from pg_policies where tablename = 'diner_order_requests' order by 1`;
    expect(pol.map((p) => `${p.policyname}:${p.permissive}:${p.cmd}:${p.roles.join()}`)).toEqual([
      'diner_order_requests_org_isolation:PERMISSIVE:ALL:public',
      'diner_order_requests_own_insert:RESTRICTIVE:INSERT:shareat_diner',
      'diner_order_requests_own_read:RESTRICTIVE:SELECT:shareat_diner',
    ]);
  });

  it('the decision shape CHECK holds: a decided row names who and why; a pending row names neither [kills: CHECK dropped]', async () => {
    const [c] = await sql<{ d: string }[]>`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'diner_order_requests_decision_shape_check'`;
    expect(c!.d).toContain('confirmed_line_ids');
    expect(c!.d).toContain('decline_reason');
    const same = await sql<{ conname: string }[]>`select conname from pg_constraint where conrelid = 'diner_order_requests'::regclass and contype = 'f' and conname like '%same_%' order by 1`;
    expect(same.map((x) => x.conname)).toEqual(['diner_order_requests_decided_by_same_org_fk', 'diner_order_requests_participant_same_org_fk', 'diner_order_requests_session_same_store_fk', 'diner_order_requests_store_id_same_org_fk']);
  });

  it('the state_version trigger function is SECURITY DEFINER with a pinned search_path and no EXECUTE for the diner role or PUBLIC [kills: a callable definer function]', async () => {
    const [p] = await sql<{ prosecdef: boolean; cfg: string[] | null; acl: string | null }[]>`select prosecdef, proconfig as cfg, proacl::text as acl from pg_proc where proname = 'diner_order_requests_bump_state'`;
    expect(p!.prosecdef).toBe(true);
    expect(p!.cfg).toEqual(['search_path=public, pg_temp']);
    const [can] = await sql<{ a: boolean; b: boolean }[]>`select has_function_privilege(${DINER_ROLE}, 'diner_order_requests_bump_state()', 'EXECUTE') a, has_function_privilege('shareat_app', 'diner_order_requests_bump_state()', 'EXECUTE') b`;
    expect(can).toEqual({ a: false, b: false });
  });

  it('the policy on business rules admits the customer.* rules plus a short list of named keys: T-722 hours, T-723 side limit, T-733 the two bill rates [kills: widened policy]', async () => {
    const [pol] = await sql<{ qual: string }[]>`select qual from pg_policies where tablename = 'business_rule_values' and policyname = 'brv_diner_customer_only'`;
    expect(pol!.qual).toContain('pos.business_day_start_hour');
    expect(pol!.qual).toContain('pos.refill_side_max');
    expect(pol!.qual.match(/'[a-z_]+\.[a-z_]+'/g)).toHaveLength(4); // T-733 added tax.vat_percent and pos.senior_pwd_discount_percent (its own grants test names them)
  });
});
