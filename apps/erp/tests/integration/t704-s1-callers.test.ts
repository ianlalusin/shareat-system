import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-704 S1 - the callers that now ask `storesWhereAllowed` once instead of `can` per store return EXACTLY what they returned before:
 *   - `visibleStoreIds` (settlement-intake/review.ts)     - was listForOrg + `can('record_ar_collection', { storeId })` per store
 *   - `listReviewStores` (channel-settlements/review/lib) - the same loop
 *   - the dashboard's `storesOfWord` (via `makeCtx(...).storesFor`) - was `ctx.can(word, store)` per store of the pool; `ctx.can` still agrees after
 * for an administrator, a store manager scoped to one of two stores, and a person with a block at one store. Plus the statement counts before and after.
 * (`listMissingFileDays`' channel loop and `channel-settlements/page.tsx` call the same helper with the same word; their permission answer is the one proven
 * here, and `t511-s5b-fixes-lib.test.ts` pins the list built on top of it.)
 * Real Postgres, own orgs (no truncate).
 */
config({ path: '.env.local' });
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { transaction, APP_ROLE, storesRepo, type Tx } from '@shareat/db';
import { can, type Capability } from '@shareat/auth';
import { visibleStoreIds } from '../../../../packages/domain/src/settlement-intake/review';
import { makeCtx, type StoreRef } from '../../src/app/dashboard/tiles';
import { listReviewStores } from '../../src/app/channel-settlements/review/lib';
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

interface World {
  orgId: string;
  storeIds: string[];
  admin: string;
  manager: string; // scoped to the FIRST store only
  blocked: string; // an admin with a block at the first store
}

async function world(nStores: number): Promise<World> {
  const code = uid('t704c');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  const storeIds: string[] = [];
  for (let i = 0; i < nStores; i++) {
    const [st] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('ST')}, ${`Store ${String(i).padStart(2, '0')}`}) returning id`;
    storeIds.push(st!.id);
  }
  const mk = async (name: string, role: string, scope: string[]) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of scope) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return p!.id;
  };
  const admin = await mk('Admin', 'admin', storeIds);
  const manager = await mk('Manager', 'manager', [storeIds[0]!]);
  const blocked = await mk('Blocked admin', 'admin', storeIds);
  await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
            values (${orgId}, ${blocked}, 'record_ar_collection', ${storeIds[0]!}, 'blocked for the T-704 callers test', ${admin})`;
  for (const w of ['submit_sales_day', 'create_expense']) {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
              values (${orgId}, ${blocked}, ${w}, ${storeIds[0]!}, 'blocked for the T-704 callers test', ${admin})`;
  }
  return { orgId, storeIds, admin, manager, blocked };
}

let w2: World;
let w8: World;
beforeAll(async () => {
  w2 = await world(2);
  w8 = await world(8);
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

/** What the callers computed BEFORE: every store of the org, one `can` each. */
async function oldLoop(tx: Tx, w: World, personId: string, word: Capability): Promise<string[]> {
  const out: string[] = [];
  for (const s of await storesRepo.listForOrg(tx, w.orgId)) if (await can(tx, { orgId: w.orgId, personId }, word, { storeId: s.id })) out.push(s.id);
  return out;
}

const PEOPLE = ['admin', 'manager', 'blocked'] as const;

describe('T-704 S1 callers - same stores as before', () => {
  for (const p of PEOPLE) {
    it(`visibleStoreIds (${p}): same ids, same order, same names as the per-store loop`, async () => {
      for (const w of [w2, w8]) {
        await asOrg(w.orgId, async (tx) => {
          const actor = { orgId: w.orgId, personId: w[p] };
          const got = await visibleStoreIds(tx, actor);
          expect(got.ids).toEqual(await oldLoop(tx, w, w[p], 'record_ar_collection'));
          expect(got.names.size).toBe(w.storeIds.length);
        });
      }
    });

    it(`listReviewStores (${p}): same stores as the per-store loop`, async () => {
      const actor = { orgId: w2.orgId, personId: w2[p] };
      const got = await listReviewStores(actor);
      const expected = await asOrg(w2.orgId, (tx) => oldLoop(tx, w2, w2[p], 'record_ar_collection'));
      expect(got.map((s) => s.id)).toEqual(expected);
    });

    it(`dashboard storesFor (${p}): the same stores as the per-store loop, for a store word, and ctx.can agrees`, async () => {
      await asOrg(w8.orgId, async (tx) => {
        const rows = await sql<{ id: string; name: string; code: string }[]>`select id, name, code from stores where org_id = ${w8.orgId} order by name`;
        const pool: StoreRef[] = rows;
        const actor = { orgId: w8.orgId, personId: w8[p] };
        for (const word of ['submit_sales_day', 'create_expense', 'record_ar_collection'] as Capability[]) {
          const ctx = makeCtx({ tx, actor, today: '2026-12-20', stores: pool, fin: null });
          const got = await ctx.storesFor([word]);
          const loop: string[] = [];
          for (const s of pool) if (await can(tx, actor, word, { storeId: s.id })) loop.push(s.id);
          expect(got.map((s) => s.id)).toEqual(loop);
          for (const s of pool) expect(await ctx.can(word, s.id)).toBe(loop.includes(s.id));
        }
      });
    });
  }

  it('the interesting cells are real: the manager sees one of two stores, the blocked admin loses the blocked one, the admin sees both', async () => {
    await asOrg(w2.orgId, async (tx) => {
      expect((await visibleStoreIds(tx, { orgId: w2.orgId, personId: w2.admin })).ids).toEqual(w2.storeIds);
      expect((await visibleStoreIds(tx, { orgId: w2.orgId, personId: w2.manager })).ids).toEqual([w2.storeIds[0]]);
      expect((await visibleStoreIds(tx, { orgId: w2.orgId, personId: w2.blocked })).ids).toEqual([w2.storeIds[1]]);
    });
  });
});

describe('T-704 S1 callers - statement counts, visibleStoreIds with 2 and with 8 stores', () => {
  it('after: the count does not change with the number of stores; before: it grew with every store', async () => {
    const measure = async (w: World, fn: (tx: Tx) => Promise<unknown>): Promise<number> =>
      asOrg(w.orgId, async (tx) => {
        const c = queryCounter(tx);
        await fn(tx);
        const n = c.count();
        c.stop();
        return n;
      });
    const actor = (w: World) => ({ orgId: w.orgId, personId: w.manager });
    // the person's permissions needed by the new path: role, blocks, grants (a manager holds the word by role: no grant read), stores in org, scope
    const after2 = await measure(w2, (tx) => visibleStoreIds(tx, actor(w2)));
    const after8 = await measure(w8, (tx) => visibleStoreIds(tx, actor(w8)));
    const before2 = await measure(w2, (tx) => oldLoop(tx, w2, w2.manager, 'record_ar_collection'));
    const before8 = await measure(w8, (tx) => oldLoop(tx, w8, w8.manager, 'record_ar_collection'));
    console.log(`T704S1 visibleStoreIds statements (manager): after 2 stores = ${after2}, after 8 stores = ${after8}; before 2 stores = ${before2}, before 8 stores = ${before8}`);
    expect(after8).toBe(after2);
    expect(before8).toBeGreaterThan(before2);
    expect(after8).toBeLessThan(before8);
  });
});
