/**
 * T-777 S0 - copy a store's money accounts from v1, against real Postgres (TEST_DATABASE_URL). The v1 reader is injected: nothing here touches Firestore.
 * Kills: a match rule dropped or reordered, two v1 accounts sharing one v2 account, a second save writing again, a missing gate, a full account number
 * in a result or in the activity log, and a link shape the replay looks up that is never written.
 */
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

import { closeDb, masterLinksRepo, withOrgPrincipal } from '@shareat/db';
import { AuthorizationError } from '@shareat/auth';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { RefusalError } from '../../src/shared/refusal';
import { V1ErpUnavailableError } from '../../src/pos/v1-erp-feed';
import { copyV1Accounts, proposeV1Accounts, type V1Lister } from '../../src/replay';
import { accountLinkFor } from '../../src/replay/sales-day';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;

async function world(opts: { linked?: boolean } = {}) {
  const code = uid('t777');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  const store = async (name: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('S')}, ${name}, '2020-01-01') returning id`)[0]!.id;
  const storeId = await store('Lipa');
  const otherStoreId = await store('Malvar');
  const person = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id, source) values (${p!.id}, ${storeId}, 'manual')`;
    return p!.id;
  };
  const adminId = await person('Alice Admin', 'admin');
  const managerId = await person('Manny Manager', 'manager');
  const v1StoreId = uid('V1');
  if (opts.linked !== false) {
    const [ch] = await sql<{ id: string }[]>`insert into sales_channels (org_id, store_id, name, is_remitted_daily) values (${orgId}, ${storeId}, 'Walk-in', true) returning id`;
    await sql`
      insert into pos_v1_store_links (org_id, store_id, pos_store_id, pos_store_name, sales_channel_id, pos_tax_type, v1_erp_store_id, created_by)
      values (${orgId}, ${storeId}, ${uid('pos')}, 'POS store', ${ch!.id}, 'vat_inclusive', ${v1StoreId}, ${adminId})`;
  }
  const account = async (name: string) => (await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and name = ${name}`)[0]!.id;
  return {
    orgId,
    storeId,
    otherStoreId,
    v1StoreId,
    admin: { orgId, personId: adminId },
    manager: { orgId, personId: managerId },
    cashierCash: await account('Cashier cash'),
    officeCash: await account('Office cash'),
    officeOnline: await account('Office online'),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const pa = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  data: { accountName: `Holder ${id}`, providerName: `GCash ${id}`, accountNumber: '0917 123 4567', owner: 'office', isActive: true, accountCategory: 'e_wallet', ...over },
});

const FIVE = [
  pa('p1', { owner: 'cashier', accountNumber: '09170000001' }),
  pa('p2', { accountNumber: '09170000002' }),
  pa('p3', { accountNumber: '09170000003', accountCategory: 'bank', providerName: 'BPI' }),
  pa('p4', { accountNumber: '09170000004' }),
  pa('p5', { accountNumber: '09170000005', isActive: false }),
];

function lister(w: World, payment: { id: string; data: Record<string, unknown> }[] = FIVE): V1Lister {
  const cash = [
    { id: 'cash_cashier', data: { label: 'Cashier Cash' } },
    { id: 'cash_office', data: { label: 'Office Cash' } },
    { id: 'cash_staff', data: { label: 'Cash Request' } },
  ];
  return {
    async list(path: string) {
      const rows = path === `stores/${w.v1StoreId}/cashAccounts` ? cash : path === `stores/${w.v1StoreId}/paymentAccounts` ? payment : [];
      return rows.map((r) => ({ path: `${path}/${r.id}`, data: r.data }));
    },
  };
}

const propose = (w: World, l: V1Lister | null = lister(w), actor = w.admin, storeId = w.storeId) => withOrgPrincipal(w.orgId, (tx) => proposeV1Accounts(tx, actor, { storeId }, l));
const save = (w: World, choices: { key: string; to: string }[], l: V1Lister | null = lister(w), actor = w.admin, storeId = w.storeId) =>
  withOrgPrincipal(w.orgId, (tx) => copyV1Accounts(tx, actor, { storeId, choices }, l));
const links = (w: World) => withOrgPrincipal(w.orgId, (tx) => masterLinksRepo.linksFor(tx, w.orgId, 'money_account'));
const accounts = (w: World) => sql<{ id: string; name: string; instrument: string; custodian: string; notes: string | null; is_active: boolean }[]>`
  select id, name, instrument, custodian, notes, is_active from money_accounts where org_id = ${w.orgId} order by id`;
const rowOf = (p: Awaited<ReturnType<typeof propose>>, key: string) => p.rows.find((r) => r.key === key)!;
const allChoices = async (w: World) => (await propose(w)).rows.map((r) => ({ key: r.key, to: r.suggested }));
const link = (w: World, v1Id: string, v2Id: string, v1StoreId = w.v1StoreId) =>
  sql`insert into v1_master_links (org_id, entity, v1_store_id, v1_id, v2_id, created_by) values (${w.orgId}, 'money_account', ${v1StoreId}, ${v1Id}, ${v2Id}, ${w.admin.personId})`;
async function refusal(p: Promise<unknown>): Promise<string> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(RefusalError);
  return (e as RefusalError).userMessage;
}

describe('the proposal', () => {
  it('lists the two cash accounts and the five payment accounts, writes nothing, and shows only the last 4 digits', async () => {
    const w = await world();
    const before = await accounts(w);
    const p = await propose(w);
    expect(p.rows.map((r) => r.key)).toEqual(['cash__cashier', 'cash__office', 'online__p1', 'online__p2', 'online__p3', 'online__p4', 'online__p5']);
    expect(rowOf(p, 'online__p1')).toMatchObject({ name: 'GCash p1', holder: 'Holder p1', custodian: 'cashier', instrument: 'ewallet', last4: '0001', isActive: true, suggested: 'new', linkedTo: null });
    expect(rowOf(p, 'online__p3').instrument).toBe('bank');
    expect(rowOf(p, 'online__p5').isActive).toBe(false);
    expect(JSON.stringify(p)).not.toContain('0917000000');
    expect(await accounts(w)).toEqual(before);
    expect(await links(w)).toEqual([]);
  });

  it('hides a number typed into a v1 name or holder', async () => {
    const w = await world();
    const p = await propose(w, lister(w, [pa('p1', { providerName: 'GCash 0917-123-4567', accountName: 'Juan 09171234567' })]));
    expect(rowOf(p, 'online__p1')).toMatchObject({ name: 'GCash …4567', holder: 'Juan …4567' });
  });

  it('matches cash to the seeded account of the same custodian', async () => {
    const w = await world();
    const p = await propose(w);
    expect(rowOf(p, 'cash__cashier').suggested).toBe(w.cashierCash);
    expect(rowOf(p, 'cash__office').suggested).toBe(w.officeCash);
  });

  it('an exact existing link wins over the custodian and the number; a store link wins over an org one; another store account never matches', async () => {
    const w = await world();
    await link(w, 'p2', w.officeOnline);
    await link(w, 'cash__office', w.officeCash, '');
    const [foreign] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.otherStoreId} and name = 'Office online'`;
    await link(w, 'p4', foreign!.id, '');
    await sql`update money_accounts set notes = '09170000002' where id = ${w.officeOnline}`;
    const p = await propose(w);
    expect(rowOf(p, 'online__p2')).toMatchObject({ linkedTo: w.officeOnline, suggested: w.officeOnline });
    expect(rowOf(p, 'cash__office').linkedTo).toBe(w.officeCash);
    expect(rowOf(p, 'online__p4')).toMatchObject({ linkedTo: null, suggested: 'new' });
  });

  it('else matches a v2 account holding the same number, in notes, name, or the "ending" note', async () => {
    const w = await world();
    await sql`update money_accounts set notes = 'GCash no. 0917-000-0002' where id = ${w.officeOnline}`;
    const [mine] = await sql<{ id: string }[]>`insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian, notes) values (${w.orgId}, ${w.storeId}, 'Old BPI', 'bank', '1140', 'office', 'v1 number ending 0003') returning id`;
    const p = await propose(w);
    expect(rowOf(p, 'online__p2').suggested).toBe(w.officeOnline);
    expect(rowOf(p, 'online__p3').suggested).toBe(mine!.id);
    expect(rowOf(p, 'online__p1').suggested).toBe('new');
  });

  it('two v1 accounts with one number are not both offered the same v2 account', async () => {
    const w = await world();
    await sql`update money_accounts set notes = '09170000002' where id = ${w.officeOnline}`;
    const p = await propose(w, lister(w, [pa('a', { accountNumber: '09170000002' }), pa('b', { accountNumber: '09170000002' })]));
    expect([rowOf(p, 'online__a').suggested, rowOf(p, 'online__b').suggested]).toEqual([w.officeOnline, 'new']);
  });
});

describe('the save', () => {
  it('creates the missing accounts and links every id shape, so accountLinkFor finds all seven', async () => {
    const w = await world();
    const before = (await accounts(w)).length;
    const r = await save(w, await allChoices(w));
    expect(r).toEqual({ created: 5, linked: 7 });
    const after = await accounts(w);
    expect(after).toHaveLength(before + 5);
    expect(after.find((a) => a.name === 'BPI')).toMatchObject({ instrument: 'bank', custodian: 'office', notes: 'v1 number ending 0003', is_active: true });
    expect(after.find((a) => a.name === 'GCash p1')).toMatchObject({ instrument: 'ewallet', custodian: 'cashier' });
    const all = await links(w);
    const found = (id: string) => accountLinkFor(all, id, w.v1StoreId)?.v2Id;
    expect(found('cash__cashier')).toBe(w.cashierCash);
    expect(found('cashier')).toBe(w.cashierCash);
    expect(found('cash__office')).toBe(w.officeCash);
    expect(found('office')).toBe(w.officeCash);
    for (const n of [1, 2, 3, 4, 5]) {
      expect(found(`p${n}`)).toBeDefined();
      expect(found(`online__p${n}`)).toBe(found(`p${n}`));
    }
    expect(new Set([1, 2, 3, 4, 5].map((n) => found(`p${n}`))).size).toBe(5);
  });

  it('audits one entry per account, with no account number anywhere in the activity log', async () => {
    const w = await world();
    await save(w, await allChoices(w));
    const rows = await sql<{ after: Record<string, unknown>; store_id: string }[]>`select after, store_id from audit_log where org_id = ${w.orgId} and action = 'money_account.v1_copied'`;
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.store_id === w.storeId)).toBe(true);
    const [leak] = await sql<{ n: number }[]>`select count(*)::int as n from audit_log a where org_id = ${w.orgId} and to_jsonb(a)::text like '%0917%'`;
    expect(leak!.n).toBe(0);
    expect((await accounts(w)).filter((a) => (a.notes ?? '').includes('0917'))).toEqual([]);
  });

  it('a second run writes nothing', async () => {
    const w = await world();
    await save(w, await allChoices(w));
    const snap = async () => [await accounts(w), (await links(w)).length, (await sql`select id from audit_log where org_id = ${w.orgId}`).length];
    const first = await snap();
    expect(await save(w, await allChoices(w))).toEqual({ created: 0, linked: 0 });
    expect(await snap()).toEqual(first);
  });

  it('writes only the ticked accounts, and completes a missing shape of a linked one without changing the account', async () => {
    const w = await world();
    await link(w, 'p2', w.officeOnline);
    const before = await accounts(w);
    expect(await save(w, [{ key: 'online__p2', to: w.officeOnline }])).toEqual({ created: 0, linked: 1 });
    expect((await links(w)).map((l) => l.v1Id).sort()).toEqual(['online__p2', 'p2']);
    expect(await accounts(w)).toEqual(before);
  });

  it('a second wallet with the same label gets its own name', async () => {
    const w = await world();
    const l = lister(w, [pa('a', { providerName: 'GCash', accountNumber: '111112222' }), pa('b', { providerName: 'GCash', accountNumber: '111113333' })]);
    await save(w, [{ key: 'online__a', to: 'new' }, { key: 'online__b', to: 'new' }], l);
    expect((await accounts(w)).map((a) => a.name)).toEqual(expect.arrayContaining(['GCash', 'GCash 3333']));
  });

  it('refuses two v1 accounts on one v2 account, ticked together or one already linked, and writes nothing', async () => {
    const w = await world();
    const both = [{ key: 'online__p1', to: w.officeOnline }, { key: 'online__p2', to: w.officeOnline }];
    expect(await refusal(save(w, both))).toMatch(/cannot share one/);
    expect(await links(w)).toEqual([]);
    await link(w, 'p2', w.officeOnline);
    expect(await refusal(save(w, [{ key: 'online__p1', to: w.officeOnline }]))).toMatch(/cannot share one/);
    expect(await links(w)).toHaveLength(1);
  });

  it('refuses to move a link, to take another store account, a wrong kind, a second cash account, or an unknown v1 account', async () => {
    const w = await world();
    const [foreign] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${w.otherStoreId} and name = 'Office online'`;
    await link(w, 'p2', w.officeOnline);
    expect(await refusal(save(w, [{ key: 'online__p2', to: 'new' }]))).toMatch(/already linked/);
    expect(await refusal(save(w, [{ key: 'online__p1', to: foreign!.id }]))).toMatch(/another store/);
    expect(await refusal(save(w, [{ key: 'online__p1', to: w.cashierCash }]))).toMatch(/cash/i);
    expect(await refusal(save(w, [{ key: 'cash__office', to: w.cashierCash }]))).toMatch(/office cash/i);
    expect(await refusal(save(w, [{ key: 'cash__office', to: 'new' }]))).toMatch(/already has/);
    expect(await refusal(save(w, [{ key: 'online__zz', to: 'new' }]))).toMatch(/v1 no longer has/);
    expect(await links(w)).toHaveLength(1);
  });

  it('refuses a person without the right, an unlinked store, a store that is not theirs, and an unreadable v1, in plain words', async () => {
    const w = await world();
    const unlinked = await world({ linked: false });
    const down: V1Lister = {
      list: async () => {
        throw new V1ErpUnavailableError('v1 ERP list failed', "the v1 ERP couldn't be reached");
      },
    };
    await expect(propose(w, lister(w), w.manager)).rejects.toBeInstanceOf(AuthorizationError);
    await expect(save(w, [{ key: 'cash__office', to: w.officeCash }], lister(w), w.manager)).rejects.toBeInstanceOf(AuthorizationError);
    expect(await refusal(propose(w, lister(w), w.admin, w.otherStoreId))).toMatch(/not linked to a v1 store/);
    expect(await refusal(save(unlinked, [{ key: 'cash__office', to: unlinked.officeCash }]))).toMatch(/not linked to a v1 store/);
    expect(await refusal(propose(w, lister(w), w.admin, unlinked.storeId))).toMatch(/store/i);
    expect(await refusal(propose(w, null))).toMatch(/not set up/);
    expect(await refusal(propose(w, down))).toMatch(/couldn't be reached/);
    expect(await refusal(save(w, [{ key: 'cash__office', to: w.officeCash }], down))).toMatch(/couldn't be reached/);
    expect(await links(w)).toEqual([]);
  });
});
