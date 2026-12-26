/**
 * T-777 S6 slice 2 - who asked: v1 names a cash request's asker by login uid. Real Postgres; every name and document is made up.
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, withOrgPrincipal, type Tx } from '@shareat/db';
import { compareAdvanceBalances, linkRequester, listRequesters, type V1Doc } from '../../src/replay';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

async function world() {
  const code = uid('t777s6b');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open')`;
  const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, 'Lipa', '2020-01-01') returning id`;
  const storeId = s!.id;
  const person = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Test Admin', 'admin');
  const annaId = await person('Test Anna', 'manager');
  await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${orgId}, 'person', '', 'V1ANNA', ${annaId}, ${adminId})`;
  return { orgId, storeId, adminId, annaId, v1Store: uid('V1') };
}
type World = Awaited<ReturnType<typeof world>>;

const request = (w: World, id: string, over: Record<string, unknown>): V1Doc => ({
  path: `stores/${w.v1Store}/cashRequests/${id}`,
  data: { id, storeId: w.v1Store, dayKey: '2026-01-05', requesterUid: 'loginAnna', requesterName: 'Test Anna', ...over },
});
const lister = (docs: V1Doc[]) => ({
  list: async () => [],
  sampleFieldType: async () => 'string' as const,
  listByField: async (path: string, field: string, from: string, to: string) => docs.filter((d) => d.path.startsWith(`${path}/`) && String(d.data[field]) >= from && String(d.data[field]) <= to),
});
const store = (w: World) => ({ storeId: w.storeId, name: 'Lipa', v1StoreId: w.v1Store });
const as = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(w.orgId, fn);
const askers = (w: World, docs: V1Doc[]) => as(w, (tx) => listRequesters(tx, w.orgId, store(w), '2026-01-01', '2026-01-31', lister(docs)));
const link = (w: World, login: string, personId: string, operator = w.adminId) =>
  as(w, (tx) => linkRequester(tx, { orgId: w.orgId, personId: operator }, { uid: login, personId }));

describe('T-777 S6: the askers of the cash requests', () => {
  it('lists each asker once with their count and link, never guessing from the name', async () => {
    const w = await world();
    const docs = [request(w, 'R1', {}), request(w, 'R2', {}), request(w, 'R3', { requesterUid: 'loginBo', requesterName: 'Test Bo' }), request(w, 'OLD', { dayKey: '2025-12-30' })];
    expect(await askers(w, docs)).toEqual([
      { uid: 'loginAnna', name: 'Test Anna', requests: 2, linkedTo: null },
      { uid: 'loginBo', name: 'Test Bo', requests: 1, linkedTo: null },
    ]);
    await link(w, 'loginAnna', w.annaId);
    expect((await askers(w, docs))[0]).toEqual({ uid: 'loginAnna', name: 'Test Anna', requests: 2, linkedTo: { personId: w.annaId, name: 'Test Anna' } });
  });

  it('writes one link with an audit row, never overwrites, and needs run_legacy_replay', async () => {
    const w = await world();
    await expect(link(w, 'loginAnna', w.annaId, w.annaId)).rejects.toThrow();
    await link(w, 'loginAnna', w.annaId);
    await expect(link(w, 'loginAnna', w.adminId)).rejects.toThrow(/already linked/);
    await expect(link(w, 'loginBo', crypto.randomUUID())).rejects.toThrow(/person/);
    const rows = await sql<{ v2: string }[]>`select v2_id as v2 from v1_master_links where org_id = ${w.orgId} and v1_id = 'loginAnna'`;
    expect(rows).toEqual([{ v2: w.annaId }]);
    const audits = await sql<{ actor: string }[]>`select actor_person_id as actor from audit_log where org_id = ${w.orgId} and action = 'replay.requester_linked'`;
    expect(audits).toEqual([{ actor: w.adminId }]);
  });

  it("a login that equals another store's staff id is not linked here, and can still be linked", async () => {
    const w = await world();
    await sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'person', ${uid('V1OTHER')}, 'loginAnna', ${w.adminId}, ${w.adminId})`;
    const docs = [request(w, 'R1', {})];
    expect((await askers(w, docs))[0]).toMatchObject({ uid: 'loginAnna', linkedTo: null });
    await link(w, 'loginAnna', w.annaId);
    expect((await askers(w, docs))[0]).toMatchObject({ linkedTo: { personId: w.annaId, name: 'Test Anna' } });
  });

  it('a second link for one person does not count them twice in the advance balance check', async () => {
    const w = await world();
    await link(w, 'loginAnna', w.annaId);
    const advance: V1Doc = {
      path: `stores/${w.v1Store}/salaryAdvances/A1`,
      data: { id: 'A1', staffId: 'V1ANNA', staffName: 'Test Anna', txType: 'salary_advance', dayKey: '2026-01-05', totalAmount: 70, payments: [{ method: 'cash', amount: 70 }] },
    };
    const report = await as(w, (tx) => compareAdvanceBalances(tx, w.orgId, store(w), '2026-01-31', lister([advance])));
    expect(report).toEqual({ agree: 0, differ: [{ name: 'Test Anna', v1: '70.00', v2: '0.00', difference: '-70.00', open: 0 }] });
  });
});
