import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-733 (migration 0332) - what the diner role may do with service requests and the bill views, pinned exactly. docs/tasks/733-diner-status-bill-requests.md.
 * Fails on: a wide grant (UPDATE, DELETE, handled_by or charge_id readable, a grant on a bill table), the own-table / own-participant policies dropped, the one-open-call index dropped,
 * a CHECK dropped, the state_version trigger function callable, a view without its org or participant filter, the rate policy widened past the two bill rates.
 */
const url = process.env.TEST_DATABASE_URL!;
process.env.DATABASE_URL = url;

import { closeDb, DINER_ROLE } from '../../src';

const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await sql.end();
  await closeDb();
});

const VIEWS = ['diner_bill_lines', 'diner_bill_discounts', 'diner_bill_charges', 'diner_bill_context', 'diner_request_progress', 'diner_griller_offer'];

describe('T-733 shareat_diner on diner_service_requests (migration 0332)', () => {
  it('SELECT and INSERT by column, UPDATE only status + handled_at (T-738 S3 cancel), no DELETE, never handled_by, charge_id or closed_reason [kills: a wide grant]', async () => {
    const cols = await sql<{ c: string; p: string }[]>`select column_name c, privilege_type p from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_schema = 'public' and table_name = 'diner_service_requests' order by 2, 1`;
    const by = (p: string) => cols.filter((r) => r.p === p).map((r) => r.c).sort();
    expect(by('SELECT')).toEqual(['created_at', 'decline_reason', 'handled_at', 'id', 'kind', 'org_id', 'participant_id', 'reason', 'session_id', 'status', 'store_id']);
    expect(by('INSERT')).toEqual(['id', 'kind', 'org_id', 'participant_id', 'reason', 'session_id', 'store_id']);
    expect(by('UPDATE')).toEqual(['handled_at', 'status']); // 0347: the diner takes its own open bill request back, nothing else
    expect(by('DELETE')).toEqual([]);
    const tableLevel = await sql`select 1 from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_name = 'diner_service_requests'`;
    expect(tableLevel, 'no table-level grant').toHaveLength(0);
  });

  it('the app role answers requests by column only: UPDATE status, handled_by, handled_at, decline_reason, charge_id; never INSERT or DELETE [kills: a wide staff grant]', async () => {
    const cols = await sql<{ c: string; p: string }[]>`select column_name c, privilege_type p from information_schema.column_privileges where grantee = 'shareat_app' and table_schema = 'public' and table_name = 'diner_service_requests' and privilege_type = 'UPDATE' order by 1`;
    expect(cols.map((r) => r.c)).toEqual(['charge_id', 'closed_reason', 'decline_reason', 'handled_at', 'handled_by', 'status']);
    const t = await sql<{ p: string }[]>`select privilege_type p from information_schema.table_privileges where grantee = 'shareat_app' and table_name = 'diner_service_requests' order by 1`;
    expect(t.map((r) => r.p)).not.toContain('DELETE');
    expect(t.map((r) => r.p)).toContain('SELECT');
  });

  it('the table is org-isolated and FORCEd, with three RESTRICTIVE diner-only policies (read, insert, T-738 cancel) [kills: own-table / own-participant / own-cancel policies dropped]', async () => {
    const [r] = await sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`select relrowsecurity, relforcerowsecurity from pg_class where relname = 'diner_service_requests'`;
    expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = await sql<{ policyname: string; permissive: string; roles: string[]; cmd: string }[]>`select policyname, permissive, roles::text[] as roles, cmd from pg_policies where tablename = 'diner_service_requests' order by 1`;
    expect(pol.map((p) => `${p.policyname}:${p.permissive}:${p.cmd}:${p.roles.join()}`)).toEqual([
      'diner_service_requests_org_isolation:PERMISSIVE:ALL:public',
      'diner_service_requests_own_cancel:RESTRICTIVE:UPDATE:shareat_diner',
      'diner_service_requests_own_insert:RESTRICTIVE:INSERT:shareat_diner',
      'diner_service_requests_own_table_read:RESTRICTIVE:SELECT:shareat_diner',
    ]);
  });

  it('one open call per table (partial unique index) and the shape CHECKs hold [kills: index or CHECK dropped]', async () => {
    const [i] = await sql<{ d: string }[]>`select indexdef d from pg_indexes where indexname = 'diner_service_requests_one_open_call_key'`;
    expect(i!.d).toContain('UNIQUE');
    expect(i!.d).toContain("kind = 'call_staff'");
    expect(i!.d).toContain("status = 'open'");
    const names = await sql<{ conname: string }[]>`select conname from pg_constraint where conrelid = 'diner_service_requests'::regclass and contype = 'c' order by 1`;
    const [b] = await sql<{ d: string }[]>`select indexdef d from pg_indexes where indexname = 'diner_service_requests_one_open_bill_key'`; // 0347
    expect(b!.d).toContain('UNIQUE');
    expect(b!.d).toContain("kind = 'bill_request'");
    expect(b!.d).toContain("status = 'open'");
    expect(names.map((x) => x.conname)).toEqual(['diner_service_requests_decision_shape_check', 'diner_service_requests_kind_check', 'diner_service_requests_kind_status_check', 'diner_service_requests_reason_check', 'diner_service_requests_status_check']);
    const same = await sql<{ conname: string }[]>`select conname from pg_constraint where conrelid = 'diner_service_requests'::regclass and contype = 'f' and conname like '%same_%' order by 1`;
    expect(same.map((x) => x.conname)).toEqual(['diner_service_requests_charge_same_org_fk', 'diner_service_requests_handled_by_same_org_fk', 'diner_service_requests_participant_same_org_fk', 'diner_service_requests_session_same_store_fk', 'diner_service_requests_store_id_same_org_fk']);
  });

  it('the state_version trigger function is SECURITY DEFINER with a pinned search_path and no EXECUTE for the diner role or PUBLIC [kills: a callable definer function]', async () => {
    const [p] = await sql<{ prosecdef: boolean; cfg: string[] | null }[]>`select prosecdef, proconfig as cfg from pg_proc where proname = 'diner_service_requests_bump_state'`;
    expect(p!.prosecdef).toBe(true);
    expect(p!.cfg).toEqual(['search_path=public, pg_temp']);
    const [can] = await sql<{ a: boolean; b: boolean }[]>`select has_function_privilege(${DINER_ROLE}, 'diner_service_requests_bump_state()', 'EXECUTE') a, has_function_privilege('shareat_app', 'diner_service_requests_bump_state()', 'EXECUTE') b`;
    expect(can).toEqual({ a: false, b: false });
  });
});

describe('T-738 S3 (migration 0347) the bill request', () => {
  it('a cancel moves the POS state through its own trigger, and the diner audit policies admit exactly the two bill-request actions [kills: a missing bump, a widened audit policy]', async () => {
    const trg = await sql<{ tgname: string }[]>`select tgname from pg_trigger where tgrelid = 'diner_service_requests'::regclass and not tgisinternal order by 1`;
    expect(trg.map((t) => t.tgname)).toEqual(['diner_service_requests_bump_state_cancel_trg', 'diner_service_requests_bump_state_trg']);
    const [ins] = await sql<{ w: string }[]>`select with_check w from pg_policies where tablename = 'audit_log' and policyname = 'audit_log_diner_insert'`;
    expect(ins!.w).toContain("'diner_bill_request.requested'");
    expect(ins!.w).toContain("'diner_bill_request.cancelled'");
    const [own] = await sql<{ q: string }[]>`select qual q from pg_policies where tablename = 'audit_log' and policyname = 'audit_log_diner_own_tx'`;
    expect(own!.q).toContain('diner_bill_request.%');
  });
});

describe('T-733 the diner views and rules', () => {
  it('the diner role has SELECT on the six views and no grant on any bill table [kills: a grant on table_session_lines / discounts / charges]', async () => {
    const v = await sql<{ t: string; p: string }[]>`select table_name t, privilege_type p from information_schema.table_privileges where grantee = ${DINER_ROLE} and table_name = any(${VIEWS}) order by 1`;
    expect(v).toEqual(VIEWS.map((t) => ({ t, p: 'SELECT' })).sort((a, b) => a.t.localeCompare(b.t)));
    const tables = await sql`select 1 from information_schema.column_privileges where grantee = ${DINER_ROLE} and table_name in ('table_session_lines', 'table_session_line_discounts', 'table_session_charges', 'organizations', 'charge_options', 'pos_charge_presets')`;
    expect(tables).toHaveLength(0);
  });

  it('every view filters by the transaction org and by the live participant setting [kills: a view without its filter]', async () => {
    for (const view of VIEWS) {
      const [d] = await sql<{ d: string }[]>`select pg_get_viewdef(${view}::regclass) d`;
      expect(d!.d, view).toContain('app_current_org()');
      expect(d!.d, view).toContain('app.diner_participant');
    }
    for (const view of [...VIEWS, 'diner_bill_loyalty', 'diner_bill_voucher']) {
      const [d] = await sql<{ d: string }[]>`select pg_get_viewdef(${view}::regclass) d`;
      expect(d!.d, `${view} requires a live participant`).toContain('revoked_at IS NULL');
    }
  });

  it('the policy on business rules admits the customer.* rules plus exactly four named keys [kills: widened policy]', async () => {
    const [pol] = await sql<{ qual: string }[]>`select qual from pg_policies where tablename = 'business_rule_values' and policyname = 'brv_diner_customer_only'`;
    for (const key of ['pos.business_day_start_hour', 'pos.refill_side_max', 'tax.vat_percent', 'pos.senior_pwd_discount_percent']) expect(pol!.qual).toContain(key);
    expect(pol!.qual.match(/'[a-z_]+\.[a-z_]+'/g)).toHaveLength(4);
    expect(pol!.qual).toContain('customer.%');
  });
});
