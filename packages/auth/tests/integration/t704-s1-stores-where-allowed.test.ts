import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-704 S1 - `storesWhereAllowed(tx, actor, capability, storeIds)`: the SAME answer `can(tx, actor, capability, { storeId })` gives, per store, from a fixed number of statements.
 *
 * The proof: for every person x capability sample x store of a matrix that covers each role, a person-level grant, a store grant (here and at another store), a revoked grant, a role-only
 * capability a grant cannot confer, a block at one store, an org-wide block (does not block a store capability), a lifted block, a super admin holding a block (ignored), no role, a revoked
 * role, pending / suspended / ended accounts, in scope / out of scope, an INACTIVE store in scope (allowed), a store of another organisation (even with a scope row), a store id that does
 * not exist and a duplicated id, `storesWhereAllowed(...).has(store) === await can(...)`. Plus the statement count: fixed whatever the store count; none for an empty list.
 * Real Postgres, own orgs (no truncate), so it can share a database with other files.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { transaction, APP_ROLE, type Tx } from '@shareat/db';
import { can, ROLE_ONLY_CAPABILITIES, storesWhereAllowed, type Capability } from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/** Counts every statement a transaction sends to Postgres (postgres.js `unsafe` is what drizzle calls for each one). */
function queryCounter(tx: Tx): { count: () => number; stop: () => void } {
  const client = (tx as unknown as { session: { client: { unsafe: (...a: unknown[]) => unknown } } }).session.client;
  const original = client.unsafe;
  let n = 0;
  client.unsafe = function counted(this: unknown, ...a: unknown[]) {
    n += 1;
    return original.apply(client, a);
  };
  return { count: () => n, stop: () => void (client.unsafe = original) };
}

let orgA: string;
let orgB: string;
let s1: string;
let s2: string;
let sInactive: string; // in the org, INACTIVE
let sNoScope: string; // in the org, nobody has scope
let sForeign: string; // another organisation's
const sGhost = '00000000-0000-4000-8000-000000000abc'; // exists nowhere
const extra: string[] = []; // 18 more stores of the org, for the statement-count test
const who: Record<string, string> = {};

async function person(name: string, role: string | null, scope: string[], opts: { revokedRole?: boolean; status?: string } = {}): Promise<string> {
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name, account_status) values (${orgA}, ${name}, ${opts.status ?? 'active'}) returning id`;
  if (role) await sql`insert into person_roles (person_id, org_id, role, revoked_at) values (${p!.id}, ${orgA}, ${role}, ${opts.revokedRole ? new Date() : null})`;
  for (const s of scope) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
  return p!.id;
}
const grant = (personId: string, name: string, storeId: string | null, revoked = false) =>
  sql`insert into person_grants (person_id, grant_name, grant_source, store_id, revoked_at, revoke_reason) values (${personId}, ${name}, 'grant', ${storeId}, ${revoked ? new Date() : null}, ${revoked ? 'revoked for the T-704 matrix' : null})`;
const block = async (personId: string, capability: string, storeId: string | null, lifted = false) => {
  const reason = 'blocked for the T-704 matrix';
  if (lifted) {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by, lifted_by, lifted_at, lift_reason)
              values (${orgA}, ${personId}, ${capability}, ${storeId}, ${reason}, ${who.admin!}, ${who.admin!}, now(), 'lifted again')`;
  } else {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by) values (${orgA}, ${personId}, ${capability}, ${storeId}, ${reason}, ${who.admin!})`;
  }
};

const ALL_STORES = (): string[] => [s1, s2, sInactive, sNoScope, sForeign, sGhost];

beforeAll(async () => {
  const mkOrg = async (hint: string) => {
    const code = uid(`t704-${hint}`);
    const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    return o!.id;
  };
  const mkStore = async (orgId: string, active = true) => {
    const [st] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, is_active) values (${orgId}, ${uid('ST')}, 'Store', ${active}) returning id`;
    return st!.id;
  };
  orgA = await mkOrg('a');
  orgB = await mkOrg('b');
  s1 = await mkStore(orgA);
  s2 = await mkStore(orgA);
  sInactive = await mkStore(orgA, false);
  sNoScope = await mkStore(orgA);
  sForeign = await mkStore(orgB);
  for (let i = 0; i < 18; i++) extra.push(await mkStore(orgA));

  const inScope = [s1, s2, sInactive];
  who.admin = await person('Admin', 'admin', inScope);
  who.superAdmin = await person('Super', 'super_admin', inScope);
  who.superWithBlock = await person('Super with block', 'super_admin', inScope);
  who.manager = await person('Manager S1', 'manager', [s1]);
  who.managerNoScope = await person('Manager no scope', 'manager', []);
  who.managerS2Scope = await person('Manager S2 + inactive', 'manager', [s2, sInactive]);
  who.staff = await person('Staff', 'staff', [s1, s2]);
  who.staffGrant = await person('Staff person grant', 'staff', [s1, s2]);
  who.staffGrantS1 = await person('Staff grant at S1', 'staff', [s1, s2]);
  who.staffGrantS2ScopeS1 = await person('Staff grant at S2, scope S1', 'staff', [s1]);
  who.staffRevokedGrant = await person('Staff revoked grant', 'staff', [s1, s2]);
  who.staffRoleOnlyGrant = await person('Staff grant on a role-only word', 'staff', [s1, s2]);
  who.staffGrantAndBlock = await person('Staff grant + block at S1', 'staff', [s1, s2]);
  who.adminBlockS1 = await person('Admin block at S1', 'admin', inScope);
  who.adminOrgBlock = await person('Admin org-wide block row', 'admin', inScope);
  who.adminLiftedBlock = await person('Admin lifted block', 'admin', inScope);
  who.managerBlockS1 = await person('Manager block at S1', 'manager', [s1, s2]);
  who.adminForeignScope = await person('Admin with a scope row for a foreign store', 'admin', [s1]);
  who.noRole = await person('No role', null, [s1, s2]);
  who.revokedRole = await person('Revoked manager', 'manager', [s1, s2], { revokedRole: true });
  who.pending = await person('Pending admin', 'admin', [s1, s2], { status: 'pending' });
  who.suspended = await person('Suspended admin', 'admin', [s1, s2], { status: 'suspended' });
  who.ended = await person('Ended admin', 'admin', [s1, s2], { status: 'ended' });
  who.many = await person('Staff with grants over 20 stores', 'staff', [s1, s2, ...extra]);

  const CE = 'create_expense'; // store-scoped: manager and admin by role, staff only by grant
  await grant(who.staffGrant!, CE, null);
  await grant(who.staffGrantS1!, CE, s1);
  await grant(who.staffGrantS2ScopeS1!, CE, s2);
  await grant(who.staffRevokedGrant!, CE, null, true);
  await grant(who.staffRoleOnlyGrant!, 'record_ar_collection', null); // confers it normally; the role-only test below marks the word ROLE ONLY for its own duration
  await grant(who.staffGrantAndBlock!, CE, null);
  await grant(who.many!, CE, null);
  await block(who.superWithBlock!, CE, s1); // ignored: super_admin is never blocked
  await block(who.adminBlockS1!, CE, s1);
  await block(who.adminOrgBlock!, CE, null); // an org-wide row does NOT block a store-scoped capability
  await block(who.adminLiftedBlock!, CE, s1, true);
  await block(who.managerBlockS1!, CE, s1);
  await block(who.staffGrantAndBlock!, CE, s1);
  // a mis-scoped scope row for a foreign store must never authorise it (the org check catches it)
  await sql`insert into person_store_scope (person_id, store_id) values (${who.adminForeignScope!}, ${sForeign})`.catch(() => undefined);
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

/** store-scoped, not conditional: a role + grant word, a second one, and an admin-only word. (No store-scoped word is role-only today; see the dedicated test.) */
const CAPS: Capability[] = ['create_expense', 'record_ar_collection', 'set_channel_payout'];

describe('T-704 S1 storesWhereAllowed - the same answer as can(), per store', () => {
  it('the matrix is not vacuous: the fixture produces both allowed and refused answers, including the interesting cells', async () => {
    await asOrg(orgA, async (tx) => {
      const at = async (p: string, cap: Capability) => storesWhereAllowed(tx, { orgId: orgA, personId: who[p]! }, cap, ALL_STORES());
      expect([...(await at('admin', 'create_expense'))].sort()).toEqual([s1, s2, sInactive].sort()); // inactive store in scope: ALLOWED
      expect([...(await at('manager', 'create_expense'))]).toEqual([s1]);
      expect([...(await at('staff', 'create_expense'))]).toEqual([]);
      expect([...(await at('staffGrant', 'create_expense'))].sort()).toEqual([s1, s2].sort());
      expect([...(await at('staffGrantS1', 'create_expense'))]).toEqual([s1]); // a store grant holds at its own store only
      expect([...(await at('staffGrantS2ScopeS1', 'create_expense'))]).toEqual([]); // grant at S2, scope only at S1
      expect([...(await at('adminBlockS1', 'create_expense'))].sort()).toEqual([s2, sInactive].sort());
      expect([...(await at('adminOrgBlock', 'create_expense'))].sort()).toEqual([s1, s2, sInactive].sort()); // org-wide block row: no effect here
      expect([...(await at('staffGrantAndBlock', 'create_expense'))]).toEqual([s2]); // block wins over the grant at S1
      expect([...(await at('superWithBlock', 'create_expense'))].sort()).toEqual([s1, s2, sInactive].sort());
      expect([...(await at('staffRoleOnlyGrant', 'record_ar_collection'))].sort()).toEqual([s1, s2].sort()); // a grant confers it (until the word is role-only, below)
      expect([...(await at('adminForeignScope', 'create_expense'))]).toEqual([s1]);
      for (const p of ['noRole', 'revokedRole', 'pending', 'suspended', 'ended']) expect([...(await at(p, 'create_expense'))]).toEqual([]);
    });
  });

  for (const cap of CAPS) {
    it(`every person x every store: has(store) === can(...) for '${cap}'`, async () => {
      let cells = 0;
      let allowedCells = 0;
      await asOrg(orgA, async (tx) => {
        for (const [name, personId] of Object.entries(who)) {
          const actor = { orgId: orgA, personId };
          const listed = await storesWhereAllowed(tx, actor, cap, [...ALL_STORES(), s1]); // s1 twice: a duplicate id
          for (const storeId of ALL_STORES()) {
            const expected = await can(tx, actor, cap, { storeId });
            expect(listed.has(storeId), `${name} / ${cap} / ${storeId}`).toBe(expected);
            cells++;
            if (expected) allowedCells++;
          }
        }
      });
      expect(cells).toBe(Object.keys(who).length * ALL_STORES().length);
      expect(cells).toBe(144);
      expect(allowedCells).toBeGreaterThan(0);
      expect(allowedCells).toBeLessThan(cells);
    });
  }
});

describe('T-704 S1 storesWhereAllowed - a ROLE-ONLY word is never conferred by a grant', () => {
  it('with the word marked role-only, a grant confers nothing, in can() and in the helper alike', async () => {
    // no store-scoped word is role-only today, so mark one for the duration of this test (both readers ask grantsConfer() at run time)
    const roleOnly = ROLE_ONLY_CAPABILITIES as Set<Capability>; // readonly in the type, a plain Set at run time
    roleOnly.add('record_ar_collection');
    try {
      await asOrg(orgA, async (tx) => {
        const actor = { orgId: orgA, personId: who.staffRoleOnlyGrant! };
        const listed = await storesWhereAllowed(tx, actor, 'record_ar_collection', ALL_STORES());
        expect(listed.size).toBe(0);
        for (const storeId of ALL_STORES()) expect(await can(tx, actor, 'record_ar_collection', { storeId })).toBe(false);
        // an admin still holds it by role
        const admin = await storesWhereAllowed(tx, { orgId: orgA, personId: who.admin! }, 'record_ar_collection', ALL_STORES());
        expect([...admin].sort()).toEqual([s1, s2, sInactive].sort());
      });
    } finally {
      roleOnly.delete('record_ar_collection');
    }
  });
});

describe('T-704 S1 storesWhereAllowed - an account that is not active holds nothing (by value, mutation M-status)', () => {
  it('a pending, suspended or ended admin is refused at every store in can() and in the helper, while an active admin of the same role is allowed', async () => {
    await asOrg(orgA, async (tx) => {
      const active = { orgId: orgA, personId: who.admin! };
      expect(await can(tx, active, 'create_expense', { storeId: s1 })).toBe(true);
      expect([...(await storesWhereAllowed(tx, active, 'create_expense', [s1, s2]))].sort()).toEqual([s1, s2].sort());
      for (const p of ['pending', 'suspended', 'ended']) {
        const actor = { orgId: orgA, personId: who[p]! };
        expect(await can(tx, actor, 'create_expense', { storeId: s1 }), p).toBe(false);
        expect(await can(tx, actor, 'create_expense', { storeId: s2 }), p).toBe(false);
        expect([...(await storesWhereAllowed(tx, actor, 'create_expense', [s1, s2]))], p).toEqual([]);
      }
    });
  });
});

describe('T-704 S1 storesWhereAllowed - refusals and edges', () => {
  it('throws for an org-scoped and a platform-scoped capability (can never looks at the store for those)', async () => {
    await asOrg(orgA, async (tx) => {
      const actor = { orgId: orgA, personId: who.admin! };
      await expect(storesWhereAllowed(tx, actor, 'manage_users', [s1])).rejects.toThrow(/org-scoped/);
      await expect(storesWhereAllowed(tx, actor, 'close_period', [s1])).rejects.toThrow(/org-scoped/);
      await expect(storesWhereAllowed(tx, actor, 'cross_org_access', [s1])).rejects.toThrow(/platform-scoped/);
    });
  });

  it('an empty list is an empty set and sends no statement at all', async () => {
    await asOrg(orgA, async (tx) => {
      const counter = queryCounter(tx);
      expect((await storesWhereAllowed(tx, { orgId: orgA, personId: who.admin! }, 'create_expense', [])).size).toBe(0);
      expect(counter.count()).toBe(0);
      counter.stop();
    });
  });

  it('a store of another organisation reads as absent under RLS, even for an admin of that organisation with a stray scope row', async () => {
    await asOrg(orgA, async (tx) => {
      const actor = { orgId: orgA, personId: who.adminForeignScope! };
      expect((await storesWhereAllowed(tx, actor, 'create_expense', [sForeign])).size).toBe(0);
      expect(await can(tx, actor, 'create_expense', { storeId: sForeign })).toBe(false);
    });
  });
});

describe('T-704 S1 storesWhereAllowed - a FIXED number of statements', () => {
  const countFor = async (personKey: string, cap: Capability, ids: string[]): Promise<number> =>
    asOrg(orgA, async (tx) => {
      const counter = queryCounter(tx);
      await storesWhereAllowed(tx, { orgId: orgA, personId: who[personKey]! }, cap, ids);
      const n = counter.count();
      counter.stop();
      return n;
    });

  it('1 store and 20 stores cost the same number of statements (about five), for the person who needs every read', async () => {
    const twenty = [s1, s2, ...extra];
    expect(twenty).toHaveLength(20);
    const one = await countFor('many', 'create_expense', [s1]);
    const many = await countFor('many', 'create_expense', twenty);
    expect(one).toBe(5);
    expect(many).toBe(5);
  });

  it('the same holds for an admin (no grant read: the matrix allows) and for a person refused at the role', async () => {
    const twenty = [s1, s2, ...extra];
    expect(await countFor('admin', 'create_expense', twenty)).toBe(await countFor('admin', 'create_expense', [s1]));
    expect(await countFor('noRole', 'create_expense', twenty)).toBe(await countFor('noRole', 'create_expense', [s1]));
  });

  it('for contrast: the per-store loop it replaces costs more with every store', async () => {
    const perStore = async (ids: string[]): Promise<number> =>
      asOrg(orgA, async (tx) => {
        const counter = queryCounter(tx);
        for (const storeId of ids) await can(tx, { orgId: orgA, personId: who.many! }, 'create_expense', { storeId });
        const n = counter.count();
        counter.stop();
        return n;
      });
    const loop1 = await perStore([s1]);
    const loop20 = await perStore([s1, s2, ...extra]);
    const helper20 = await countFor('many', 'create_expense', [s1, s2, ...extra]);
    expect(helper20).toBe(5);
    expect(loop20).toBeGreaterThan(helper20);
    expect(loop20).toBeGreaterThan(loop1 * 5);
  });
});
