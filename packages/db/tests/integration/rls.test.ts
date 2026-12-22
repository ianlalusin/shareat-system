import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import postgres from 'postgres';

/**
 * T-120 — org isolation, proven against real PostgreSQL with two organizations seeded.
 *
 * The measure of success: **delete a `WHERE org_id` clause from any query and nothing leaks.**
 * Invariant 5 is that test, and it is the reason this feature exists rather than a coding
 * convention.
 */
config({ path: '../../../.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} — name must contain "_test".`);
}

import { APP_ROLE, RLS_REGISTRY } from '../../src/rls/registry';
// T-231 — relative import: the barrel line is the orchestrator's to apply at integration.
import { withOrgPrincipal } from '../../src/rls/principal';
import { transaction } from '../../src/client';
import { sql as dsql } from 'drizzle-orm';
import { getTableColumns, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import * as accessSchema from '../../schema/access';

const sql = postgres(url, { max: 3 });

let orgA: string;
let orgB: string;
let alice: string;
let bob: string;

/** One transaction, acting as the app role with `org` as the principal. */
async function asOrg<T>(org: string | null, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  // The cast is postgres.js's `UnwrapPromiseArray` return type, which does not reduce to a
  // plain T for a generic caller. Narrowed here once rather than at every call site.
  return (await sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${APP_ROLE}`);
    if (org !== null) await tx`select set_config('app.org_id', ${org}, true)`;
    return (await fn(tx)) as never;
  })) as T;
}

beforeEach(async () => {
  await sql`
    truncate table person_grants, person_store_scope, person_roles,
      journal_lines, journal_entries, audit_log, fiscal_periods,
      accounts, person_identities, persons, stores, organizations restart identity cascade
  `;
  const [a] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Org A','org-a') returning id`;
  const [b] = await sql<{ id: string }[]>`insert into organizations (name, code) values ('Org B','org-b') returning id`;
  orgA = a!.id;
  orgB = b!.id;
  await sql`insert into stores (org_id, code, name) values
    (${orgA}, 'A1', 'A One'), (${orgA}, 'A2', 'A Two'), (${orgB}, 'B1', 'B One')`;
  const [aliceRow] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgA}, 'Alice') returning id`;
  const [bobRow] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgB}, 'Bob') returning id`;
  alice = aliceRow!.id;
  bob = bobRow!.id;
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('T-120 — RLS org isolation', () => {
  it('invariant 4 — staff of org A see only org A rows', async () => {
    const n = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from stores`)[0]!.c);
    expect(n).toBe(2);
    const m = await asOrg(orgB, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from stores`)[0]!.c);
    expect(m).toBe(1);
  });

  it('⭐ invariant 5 — a query with NO org filter still returns only the principal’s rows', async () => {
    // This is the whole point. The forgotten filter is harmless because the filter was never
    // what was protecting anything.
    const rows = await asOrg(orgA, async (tx) => tx<{ code: string }[]>`select code from stores order by code`);
    expect(rows.map((r) => r.code)).toEqual(['A1', 'A2']);
  });

  it('invariant 6 — org A cannot INSERT a row carrying org B’s id', async () => {
    await expect(
      asOrg(orgA, async (tx) => tx`insert into stores (org_id, code, name) values (${orgB}, 'X', 'Smuggled')`),
    ).rejects.toThrow(/row-level security/i);
    // And nothing was written.
    const [r] = await sql<{ c: number }[]>`select count(*)::int c from stores where code = 'X'`;
    expect(r!.c).toBe(0);
  });

  it('invariant 7 — org B rows are unreachable for UPDATE and DELETE, not merely hidden', async () => {
    const updated = await asOrg(orgA, async (tx) => tx`update stores set name = 'Hijacked' where code = 'B1'`);
    expect(updated.count).toBe(0);
    const deleted = await asOrg(orgA, async (tx) => tx`delete from stores where code = 'B1'`);
    expect(deleted.count).toBe(0);
    const [still] = await sql<{ name: string }[]>`select name from stores where code = 'B1'`;
    expect(still!.name).toBe('B One');
  });

  it('⭐ invariant 8 — NO principal returns ZERO rows, never everything', async () => {
    // Default deny falls out of NULL semantics: current_setting(..., true) is NULL when unset,
    // and every comparison against NULL is NULL. The failure direction is a broken feature,
    // not a leak.
    const n = await asOrg(null, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from stores`)[0]!.c);
    expect(n).toBe(0);
  });

  it('invariant 9 — FORCE ROW LEVEL SECURITY is on for every RLS table', async () => {
    // A table's owner bypasses RLS by DEFAULT. Without FORCE, the role that created the
    // tables ignores every policy while all of these tests still pass — the most commonly
    // missed step in a Postgres RLS setup, and silent when missed.
    // T-402: a partitioned table is relkind 'p', and a partition (relispartition) is its parent for this census -
    // every partition's own RLS/grant/policy state is asserted by t402-s1a-storage.test.ts invariant 12c.
    const rows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      select relname, relrowsecurity, relforcerowsecurity
      from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
        and not relispartition
        and relname not like '%drizzle%'
    `;
    const notEnabled = rows.filter((r) => !r.relrowsecurity).map((r) => r.relname);
    const notForced = rows.filter((r) => r.relrowsecurity && !r.relforcerowsecurity).map((r) => r.relname);
    expect(notEnabled, `RLS not enabled: ${notEnabled.join(', ')}`).toEqual([]);
    expect(notForced, `RLS enabled but NOT forced — the owner still bypasses: ${notForced.join(', ')}`).toEqual([]);
  });

  it('invariant 10 — the system principal (the owner) still sees everything', async () => {
    // Otherwise the migrator, the ETL and the audit all break.
    const [r] = await sql<{ c: number }[]>`select count(*)::int c from stores`;
    expect(r!.c).toBe(3);
  });

  it('journal_lines is scoped through its entry, with no org_id of its own', async () => {
    const [cash] = await sql<{ id: string }[]>`
      insert into accounts (org_id, code, name, type, normal_balance, is_postable)
      values (${orgB}, '1110', 'Cash', 'asset', 'debit', true) returning id
    `;
    const [period] = await sql<{ id: string }[]>`
      insert into fiscal_periods (org_id, starts_on, ends_on, status)
      values (${orgB}, '2026-01-01', '2026-01-31', 'open') returning id
    `;
    await sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`
        insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, idempotency_key, status)
        values (${orgB}, '2026-01-15', ${period!.id}, 'x', 'y', 'k-b', 'draft') returning id
      `;
      await tx`insert into journal_lines (entry_id, line_no, account_id, debit, credit)
               values (${e!.id}, 1, ${cash!.id}, '5.00', '0'), (${e!.id}, 2, ${cash!.id}, '0', '5.00')`;
    });

    // Org A must not see org B's lines even though journal_lines carries no org_id.
    const seen = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from journal_lines`)[0]!.c);
    expect(seen).toBe(0);
    const own = await asOrg(orgB, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from journal_lines`)[0]!.c);
    expect(own).toBe(2);
  });

  it('system_only tables are invisible to a tenant', async () => {
    await sql`insert into etl_runs (source_system, mode, status) values ('erp_v1','capture','succeeded')`;
    const seen = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from etl_runs`)[0]!.c);
    expect(seen, 'captured production PII must be invisible to every tenant').toBe(0);
  });

  it('⭐ invariants 11 and 12 — the principal does not survive onto the next transaction', async () => {
    // A pooled connection outlives a request. If the role or the GUC were session-scoped, the
    // next request would run under the previous user's identity: silent, intermittent, and a
    // breach rather than a bug. Two sequential transactions, same pool.
    const first = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from stores`)[0]!.c);
    expect(first).toBe(2);

    // A transaction that THROWS must also leave nothing behind.
    await expect(
      asOrg(orgB, async (tx) => {
        await tx`select 1`;
        throw new Error('deliberate');
      }),
    ).rejects.toThrow('deliberate');

    const after = await asOrg(null, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from stores`)[0]!.c);
    expect(after, 'no principal set — must be 0, not org B leftovers').toBe(0);

    // And the owner connection is unaffected by any of it.
    const [owner] = await sql<{ c: number }[]>`select count(*)::int c from stores`;
    expect(owner!.c).toBe(3);
  });

  describe('T-121 invariant 13 — org A cannot read org B\'s roles, grants or scope', () => {
    // person_roles is org_column (carries org_id directly); person_store_scope and
    // person_grants are derived through the person they name (registry.ts). Both
    // mechanisms are exercised here, against the same two-org fixture the rest of this
    // file already seeds.
    beforeEach(async () => {
      await sql`insert into person_roles (person_id, org_id, role) values (${alice}, ${orgA}, 'manager'), (${bob}, ${orgB}, 'admin')`;
      const [storeA1] = await sql<{ id: string }[]>`select id from stores where org_id = ${orgA} and code = 'A1'`;
      const [storeB1] = await sql<{ id: string }[]>`select id from stores where org_id = ${orgB} and code = 'B1'`;
      await sql`insert into person_store_scope (person_id, store_id) values (${alice}, ${storeA1!.id}), (${bob}, ${storeB1!.id})`;
      await sql`insert into person_grants (person_id, grant_name) values (${alice}, 'manage_users'), (${bob}, 'manage_price_lists')`;
    });

    it('person_roles — org A sees only Alice\'s role, never Bob\'s', async () => {
      const rows = await asOrg(orgA, async (tx) => tx<{ role: string }[]>`select role from person_roles`);
      expect(rows.map((r) => r.role)).toEqual(['manager']);
      const seen = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_roles where org_id = ${orgB}`)[0]!.c);
      expect(seen, 'org B\'s role row must be unreachable even by an explicit org_id filter').toBe(0);
    });

    it('person_store_scope — derived via person, org A cannot see Bob\'s store scope', async () => {
      const seen = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_store_scope`)[0]!.c);
      expect(seen).toBe(1); // Alice's row only
      const ownedByBob = await asOrg(orgA, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_store_scope where person_id = ${bob}`)[0]!.c);
      expect(ownedByBob, 'even an explicit person_id filter for Bob returns nothing under org A\'s principal').toBe(0);
    });

    it('person_grants — derived via person, org A cannot see Bob\'s grants', async () => {
      const rows = await asOrg(orgA, async (tx) => tx<{ grant_name: string }[]>`select grant_name from person_grants`);
      expect(rows.map((r) => r.grant_name)).toEqual(['manage_users']);
    });

    it('org B, symmetrically, cannot see org A\'s roles, scope or grants', async () => {
      const roles = await asOrg(orgB, async (tx) => tx<{ role: string }[]>`select role from person_roles`);
      expect(roles.map((r) => r.role)).toEqual(['admin']);
      const scope = await asOrg(orgB, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_store_scope`)[0]!.c);
      expect(scope).toBe(1);
      const grants = await asOrg(orgB, async (tx) => tx<{ grant_name: string }[]>`select grant_name from person_grants`);
      expect(grants.map((g) => g.grant_name)).toEqual(['manage_price_lists']);
    });

    it('no principal set — zero rows from all three tables, same default-deny as every other org-scoped table', async () => {
      const roles = await asOrg(null, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_roles`)[0]!.c);
      const scope = await asOrg(null, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_store_scope`)[0]!.c);
      const grants = await asOrg(null, async (tx) => (await tx<{ c: number }[]>`select count(*)::int c from person_grants`)[0]!.c);
      expect([roles, scope, grants]).toEqual([0, 0, 0]);
    });

    it('the owner (system principal) still sees both orgs\' rows — the migrator and audit must not break', async () => {
      const [roles] = await sql<{ c: number }[]>`select count(*)::int c from person_roles`;
      const [scope] = await sql<{ c: number }[]>`select count(*)::int c from person_store_scope`;
      const [grants] = await sql<{ c: number }[]>`select count(*)::int c from person_grants`;
      expect([roles!.c, scope!.c, grants!.c]).toEqual([2, 2, 2]);
    });
  });
});

/**
 * DEF-077 — every org-scoped policy must read the org through `app_current_org()`, never a raw
 * `current_setting('app.org_id', true)::uuid`.
 *
 * ⭐ **Why this is a whole describe block and not one more line in the invariant-11 test above.**
 * That test already exercises the exact failing scenario — two sequential transactions on a
 * pooled connection, then a third with no principal — and it passed the entire time six tables
 * were broken, because it asserts against `stores` alone. The invariant was proven for ONE
 * hand-picked table instead of every table that has a policy. Both tests below are enumerated
 * from the live catalogue, so a table added later is covered without anyone remembering to add
 * it — the same "derived, never hand-compared" discipline `capability-matrix.test.ts` applies to
 * the matrix.
 *
 * ⚠️ The mechanism, because it is not obvious: `set_config('app.org_id', $1, true)` is `SET
 * LOCAL` on a CUSTOM GUC. When that transaction ends, PostgreSQL resets the GUC to the empty
 * string — **not** to unset/NULL. `app_current_org()` exists to guard exactly that
 * (`NULLIF(current_setting('app.org_id', true), '')::uuid`). A raw cast instead sees `''` and
 * raises `22P02`, so the policy ERRORS where it should quietly deny. It fails closed, so it was
 * never a data leak — but it is a live 500 on any request that sets no org of its own
 * (`principal.ts`'s customer branch) landing on a connection a staff request used first.
 */
describe('DEF-077 — org policies read the org through app_current_org(), never a raw cast', () => {
  it('⭐ no policy anywhere uses the raw current_setting cast — enumerated, so it cannot come back', async () => {
    const policies = await sql<{ tablename: string; policyname: string; expr: string }[]>`
      select tablename, policyname, coalesce(qual::text, '') || ' ' || coalesce(with_check::text, '') as expr
      from pg_policies where schemaname = 'public'
    `;
    expect(policies.length, 'no policies found — wrong database?').toBeGreaterThan(0);

    const raw = policies
      .filter((p) => /current_setting\('app\.org_id'/.test(p.expr))
      .map((p) => `${p.tablename}.${p.policyname}`)
      .sort();

    expect(raw, 'these policies throw 22P02 instead of denying — use app_current_org()').toEqual([]);
  });

  it('⭐ a no-principal write is REFUSED (42501), never a cast error (22P02), on a reused connection', async () => {
    // A dedicated max:1 pool is the point: the bug is invisible on a fresh connection, because
    // an untouched custom GUC reads as NULL and the raw cast is happy. It only appears once a
    // real principal has been set and reset on that same connection. A fresh-connection probe,
    // or a superuser one (`postgres` has rolbypassrls), both falsely show this as absent.
    const pooled = postgres(url!, { max: 1 });
    try {
      const org = '00000000-0000-0000-0000-000000000009';
      await pooled.begin(async (tx) => {
        await tx`select set_config('app.org_id', ${org}, true)`;
      });

      let code = 'NO ERROR — the write was allowed with no principal, which is worse';
      try {
        await pooled.begin(async (tx) => {
          await tx.unsafe(`set local role ${APP_ROLE}`);
          await tx`insert into price_lists (org_id, name) values (${org}, 'DEF-077 probe')`;
        });
      } catch (e) {
        code = (e as { code?: string }).code ?? String(e);
      }

      expect(code, 'a policy that throws is a 500 where a denial belongs').not.toBe('22P02');
      expect(code).toBe('42501');
    } finally {
      await pooled.end({ timeout: 5 });
    }
  });
});

/**
 * T-221 / DEF-183 — a person-keyed ACCESS table must prove the PERSON belongs to the org,
 * not merely that the row is LABELLED with it.
 *
 * ⭐ **Why this is its own describe block.** The T-121 invariant-13 block above already proves
 * org A cannot *read* org B's role rows, and it passes both before and after this fix — reading
 * was never the hole. The hole was a **write**: a row carrying org A's `org_id` and org B's
 * `person_id` satisfies `org_id = app_current_org()` perfectly, and its FK to `persons` is
 * satisfied too, because that person genuinely exists. Only an inserting test can tell the two
 * policy shapes apart, which is exactly how DEF-183 was found — a T-219 test that expected a
 * refusal reported *"promise resolved instead of rejecting."*
 *
 * Every refusal here asserts the **SQLSTATE**, never merely that the promise rejected: a
 * constraint violation, a typo'd column name and a policy denial all reject, and only `42501`
 * is this feature working. Same distinction DEF-077's tests make a few lines above.
 */
describe('T-221 / DEF-183 — person_roles refuses a cross-org role WRITE, not just a read', () => {
  /** Runs `fn` and returns the SQLSTATE it failed with, or a loud string if it succeeded. */
  async function sqlstateOf(fn: () => Promise<unknown>): Promise<string> {
    try {
      await fn();
      return 'NO ERROR — the write was ALLOWED, which is DEF-183 itself';
    } catch (e) {
      return (e as { code?: string }).code ?? String(e);
    }
  }

  it('⭐ invariant 1 — org A cannot give org B’s person a role in org A', async () => {
    // The DEF-183 row exactly: this org's label, another org's subject.
    const code = await sqlstateOf(() =>
      asOrg(orgA, (tx) => tx`insert into person_roles (person_id, org_id, role) values (${bob}, ${orgA}, 'admin')`),
    );
    expect(code, 'the row names org B’s person — the person-org EXISTS clause must refuse it').toBe('42501');
  });

  it('⭐ invariant 2 — the MIRROR is refused too: org A’s person given a role in org B', async () => {
    // Kept deliberately: this is why the fix ANDs the two conjuncts instead of replacing the
    // org_id check with the EXISTS. Dropping org_id would admit this row, and a privilege
    // grant pointing OUT of the tenant is worse than the dead row DEF-183 described.
    const code = await sqlstateOf(() =>
      asOrg(orgA, (tx) => tx`insert into person_roles (person_id, org_id, role) values (${alice}, ${orgB}, 'admin')`),
    );
    expect(code, 'the row is labelled with org B — the org_id conjunct must refuse it').toBe('42501');
  });

  it('invariant 3 — the LEGITIMATE row is unaffected: same org for person and label', async () => {
    // A refusal test that passes because everything is refused proves nothing. This is the
    // other half of the assertion.
    await asOrg(orgA, (tx) => tx`insert into person_roles (person_id, org_id, role) values (${alice}, ${orgA}, 'manager')`);
    const rows = await asOrg(orgA, async (tx) => tx<{ role: string }[]>`select role from person_roles`);
    expect(rows.map((r) => r.role)).toEqual(['manager']);
  });

  it('invariant 2b — UPDATE cannot walk a legitimate row across the org boundary either', async () => {
    // FOR ALL covers UPDATE, but WITH CHECK is what stops the row being MOVED. A policy that
    // only fixed INSERT would pass invariants 1-3 and still leak here.
    await asOrg(orgA, (tx) => tx`insert into person_roles (person_id, org_id, role) values (${alice}, ${orgA}, 'manager')`);
    const code = await sqlstateOf(() =>
      asOrg(orgA, (tx) => tx`update person_roles set person_id = ${bob} where org_id = ${orgA}`),
    );
    expect(code, 'repointing the row at org B’s person must be refused by WITH CHECK').toBe('42501');
  });

  it('invariant 7 — the system principal still sees every org’s rows (the migrator and audit must not break)', async () => {
    await sql`insert into person_roles (person_id, org_id, role) values (${alice}, ${orgA}, 'manager'), (${bob}, ${orgB}, 'admin')`;
    const [row] = await sql<{ c: number }[]>`select count(*)::int c from person_roles`;
    expect(row!.c).toBe(2);
  });
});

/**
 * T-221 — the generalisable half, and the reason DEF-183's register row is written at length.
 *
 * ⛔ **The hazard it names:** *"whoever adds a FOURTH access table will copy whichever policy
 * they happen to open first."* A comment cannot stop that; an enumeration can. This derives the
 * table list from the SCHEMA rather than a hand-kept list, so a fourth access table added to
 * `schema/access.ts` is covered the day it is added and nobody has to remember this rule.
 *
 * ⚠️ **Honest about its edge:** a person-keyed access table added to a DIFFERENT schema file is
 * not caught by the file-derived half — the registry's `personKeyedAccess` marker is what carries
 * the rule there, and a marker can be forgotten. This narrows the hazard; it does not eliminate it.
 */
describe('T-221 — every person-keyed access table uses the via_person form', () => {
  /** Tables from `schema/access.ts` that key on a person, plus anything the registry marks. */
  function personKeyedAccessTables(): string[] {
    // Narrowed by `if` rather than by a `v is PgTable` predicate: the values of a schema module
    // are each a CONCRETE PgTableWithColumns<…>, and the generic PgTable<TableConfig> is not
    // assignable back to them, so an explicit predicate is a TS2677. Same loop shape as
    // tests/unit/rls-registry.test.ts, which is the reason that one is written as a loop too.
    const fromFile: string[] = [];
    for (const value of Object.values(accessSchema)) {
      if (!is(value, PgTable)) continue;
      const keyedOnPerson = Object.values(getTableColumns(value)).some((c) => c.name === 'person_id');
      if (keyedOnPerson) fromFile.push(getTableName(value));
    }
    const fromRegistry = Object.entries(RLS_REGISTRY)
      .filter(([, e]) => e.personKeyedAccess === true)
      .map(([name]) => name);
    return [...new Set([...fromFile, ...fromRegistry])].sort();
  }

  it('the enumeration finds tables at all', () => {
    // Without this floor a broken enumeration makes the assertion below pass vacuously — the
    // one failure mode a coverage guard must never have (same reasoning as the RLS registry's
    // own floor test in tests/unit/rls-registry.test.ts).
    const tables = personKeyedAccessTables();
    expect(tables.length).toBeGreaterThanOrEqual(4);
    expect(tables).toEqual(expect.arrayContaining(['person_grants', 'person_identities', 'person_roles', 'person_store_scope']));
  });

  it('⭐ each one proves the PERSON’s org in BOTH qual and with_check — enumerated, so it cannot come back', async () => {
    const tables = personKeyedAccessTables();
    const policies = await sql<{ tablename: string; policyname: string; cmd: string; roles: string; qual: string; wc: string }[]>`
      select tablename, policyname, cmd, roles::text as roles, coalesce(qual::text, '') as qual, coalesce(with_check::text, '') as wc
      from pg_policies where schemaname = 'public' and tablename = any(${sql.array(tables)}) and permissive = 'PERMISSIVE'
    `;
    expect(policies.length, 'no policies found for the access tables — wrong database?').toBeGreaterThan(0);

    // The clause that makes it the via_person form: a subquery on `persons` tying this row's
    // person to the current org. Matched structurally rather than by exact text, because the
    // parenthesisation pg_policies renders back is not the text the migration wrote.
    const provesPersonOrg = (expr: string): boolean =>
      /FROM persons/i.test(expr) && /person_id/.test(expr) && /p\.org_id = app_current_org\(\)/.test(expr);

    // Only PERMISSIVE policies grant rows (they are OR-ed); a RESTRICTIVE one, such as 0336's diner scope, can only narrow them.
    const offenders: string[] = [];
    for (const t of tables) {
      const own = policies.filter((x) => x.tablename === t);
      if (!own.some((x) => x.cmd === 'ALL' && x.roles === '{public}')) {
        offenders.push(`${t} — person-keyed access table with NO permissive FOR ALL policy for every role`);
      }
      for (const p of own) {
        if (p.cmd !== 'INSERT' && !provesPersonOrg(p.qual)) offenders.push(`${t}.${p.policyname} — USING does not prove the person's org`);
        if (p.cmd !== 'SELECT' && p.cmd !== 'DELETE' && !provesPersonOrg(p.wc)) offenders.push(`${t}.${p.policyname} — WITH CHECK does not prove the person's org`);
      }
    }

    expect(
      offenders,
      offenders.length === 0
        ? ''
        : `These person-keyed access tables do not use the via_person form (DEF-183):\n  ${offenders.join('\n  ')}\n\n` +
            'An `org_id = app_current_org()` policy answers "is this row LABELLED with my org?".\n' +
            'A person-keyed access table must also answer "does this row\'s SUBJECT belong to my org?":\n' +
            '  EXISTS (SELECT 1 FROM persons p WHERE p.id = <table>.person_id AND p.org_id = app_current_org())\n' +
            'in BOTH USING and WITH CHECK. See migration 0129 for the shape, and DEF-183 for why the\n' +
            'two forms are not interchangeable even though both end in `= app_current_org()`.',
    ).toEqual([]);
  });
});

/**
 * T-354 / DEF-487 (R7) — every table the RLS registry marks with `actorPersonColumn` must prove,
 * in its INSERT (or ALL) policy's WITH CHECK, that the named column's person belongs to the
 * current org (the DEF-183 pattern, applied to an ACTOR column rather than a subject column).
 *
 * `actorPersonColumn` does not exist on `RlsEntry` yet (BUILDER adds it in T-354) — read it
 * dynamically so this file still typechecks before that lands; X1 today reads an EMPTY list, not
 * a type error (Orchestrator amendment M3).
 */
describe('T-354 — every actor-marked table\'s INSERT policy proves the actor\'s org', () => {
  function actorMarkedTables(): { table: string; column: string }[] {
    const out: { table: string; column: string }[] = [];
    for (const [table, entry] of Object.entries(RLS_REGISTRY)) {
      const column = (entry as { actorPersonColumn?: string }).actorPersonColumn;
      if (typeof column === 'string' && column.length > 0) out.push({ table, column });
    }
    return out;
  }

  it('X1 — the marker floor: at least one entry, including audit_log — was red today: 0 entries, the field does not exist on RlsEntry yet', () => {
    const tables = actorMarkedTables();
    expect(tables.length, 'no table carries actorPersonColumn yet').toBeGreaterThanOrEqual(1);
    expect(tables.map((t) => t.table)).toEqual(expect.arrayContaining(['audit_log']));
  });

  it('X2 — each marked table\'s INSERT/ALL policy WITH CHECK proves the actor column\'s person is in app_current_org() — was red today: as X1, the enumeration is empty so this assertion is vacuous', async () => {
    const tables = actorMarkedTables();
    // Guards against the enumeration silently going empty again and this test passing vacuously.
    expect(tables.length, 'actorMarkedTables() must be non-empty for this assertion to mean anything').toBeGreaterThanOrEqual(1);

    const names = tables.map((t) => t.table);
    const policies = await sql<{ tablename: string; policyname: string; cmd: string; wc: string }[]>`
      select tablename, policyname, cmd, coalesce(with_check::text, '') as wc
      from pg_policies where schemaname = 'public' and tablename = any(${sql.array(names)})
    `;
    expect(policies.length, 'no policies found for the actor-marked tables — wrong database?').toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const { table, column } of tables) {
      const candidates = policies.filter((p) => p.tablename === table && (p.cmd === 'INSERT' || p.cmd === '*'));
      if (candidates.length === 0) {
        offenders.push(`${table} — no INSERT or ALL policy at all`);
        continue;
      }
      const provesActorOrg = (expr: string): boolean =>
        /FROM persons/i.test(expr) && expr.includes(column) && /p\.org_id = app_current_org\(\)/.test(expr);
      const ok = candidates.some((p) => provesActorOrg(p.wc));
      if (!ok) offenders.push(`${table} — INSERT/ALL WITH CHECK does not prove ${column}'s person is in app_current_org()`);
    }

    expect(
      offenders,
      offenders.length === 0
        ? ''
        : `These actor-marked tables do not prove the actor's org in WITH CHECK (DEF-487 R7):\n  ${offenders.join('\n  ')}`,
    ).toEqual([]);
  });
});

/**
 * T-231 slice 2 / DEF-211 — the ONE Drizzle-shaped principal helper.
 *
 * ⭐ Imported by RELATIVE PATH on purpose: the barrel line in `packages/db/src/index.ts` is the
 * orchestrator's to apply at integration (that file is another lane's this cycle), so these
 * assertions must not depend on it existing yet.
 *
 * ⚠️ These run against the LANE database via `transaction()`, which reads `DATABASE_URL` —
 * `it.mjs` points both that and `TEST_DATABASE_URL` at the same lane DB, so the helper and the
 * probes below are looking at one database.
 */
describe('T-231 — withOrgPrincipal: one round trip, and it does not outlive its transaction', () => {
  it('arms RLS — inside it, the principal sees only its own org', async () => {
    const seen = await withOrgPrincipal(orgA, async (tx) => {
      const rows = await tx.execute(
        dsql`select current_user as who, (select count(*)::int from stores) as visible`,
      );
      return (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows)[0] as {
        who: string;
        visible: number;
      };
    });
    expect(seen.who, 'the helper must switch role, or every policy is bypassed').toBe(APP_ROLE);
    // Org A owns 2 of the 3 stores the fixture seeds; org B's third must be invisible.
    expect(seen.visible).toBe(2);
  });

  it('a cross-org INSERT under it is REFUSED with 42501 — not a cast error, not a silent pass', async () => {
    // ⛔ 22P02 (invalid uuid) would mean the GUC never took and the policy is comparing garbage;
    // a pass would mean WITH CHECK is missing. Only 42501 proves the policy itself refused.
    const err = await withOrgPrincipal(orgA, async (tx) => {
      try {
        await tx.execute(
          dsql`insert into stores (org_id, code, name) values (${orgB}, 'T231X', 'Cross-org')`,
        );
        return null;
      } catch (e) {
        return e as { code?: string; cause?: { code?: string } };
      }
    }).catch((e: { code?: string; cause?: { code?: string } }) => e);
    const code = err?.code ?? err?.cause?.code;
    expect(code, 'a cross-org write must be refused by the POLICY').toBe('42501');
  });

  it('⭐ the principal does not survive onto the next transaction on the same pooled connection', async () => {
    // This is the assertion that matters most, and it is why every setting is transaction-scoped.
    // A session-scoped SET would serve the NEXT request under the PREVIOUS user's identity —
    // silent, intermittent, and exactly the cross-tenant leak RLS exists to prevent.
    await withOrgPrincipal(orgA, async (tx) => {
      await tx.execute(dsql`select 1`);
    });

    const after = await transaction(async (tx) => {
      const rows = await tx.execute(
        dsql`select current_user as who, app_current_org() is null as org_is_null`,
      );
      return (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows)[0] as {
        who: string;
        org_is_null: boolean;
      };
    });
    expect(after.who, 'the role leaked out of its transaction').not.toBe(APP_ROLE);
    expect(after.org_is_null, 'app.org_id leaked onto the next transaction').toBe(true);
  });
});
