import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { plain, session, sql, uid } from './t435-fixture';
import type { Actor } from '@shareat/auth';

/**
 * T-771 S1 - `storePageScope` never silently shows a different store than the top bar. Real Postgres. One org: stores A and B. `viewer` is an administrator
 * (org-wide, so the top bar offers A and B) who holds the /expenses words at A but is blocked from every one of them at B (T-688 per-person block).
 * `solo` is a manager scoped to A only. `soloBlocked` is an administrator in a second org with ONE store, blocked from every /expenses word there.
 */
const jar = vi.hoisted(() => ({ store: undefined as string | undefined }));
vi.mock('next/headers', async () => {
  const core = await import('../helpers/flash-jar-core');
  return {
    headers: async () => new Headers(),
    cookies: async () => {
      const flash = core.currentJar();
      return new Proxy(flash as object, {
        get: (target, prop, receiver) =>
          prop === 'get'
            ? (name: string) => (name === 'shareat_store' ? (jar.store !== undefined ? { name, value: jar.store } : undefined) : flash.get(name))
            : Reflect.get(target, prop, receiver),
      });
    },
  };
});
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', async () => (await import('./t435-fixture')).sessionMock());

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});
beforeEach(() => {
  jar.store = undefined;
});

const ROUTE = '/expenses';
const WORDS = ['create_expense', 'edit_own_expense', 'approve_expense'];
const PICK = 'Pick another store in the top bar.';

interface World {
  A: string;
  B: string;
  soloStore: string;
  viewer: Actor;
  solo: Actor;
  soloBlocked: Actor;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('t771s1');
  const mkOrg = async (c: string) => (await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${c}`}, ${c}) returning id`)[0]!.id;
  const mkStore = async (org: string, name: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${org}, ${uid('S').slice(0, 20)}, ${name}) returning id`)[0]!.id;
  const orgId = await mkOrg(code);
  const A = await mkStore(orgId, 'Alpha Aardvark');
  const B = await mkStore(orgId, 'Bravo Badger');
  const org2 = await mkOrg(`${code}b`);
  const soloStore = await mkStore(org2, 'Solo Sparrow');
  const person = async (org: string, name: string, role: string, stores: string[]): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${org}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${org}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return { personId: p!.id, orgId: org };
  };
  const viewer = await person(orgId, 'Vera Viewer', 'admin', [A, B]);
  const solo = await person(orgId, 'Sol Solo', 'manager', [A]);
  const soloBlocked = await person(org2, 'Sue Soloblocked', 'admin', [soloStore]);
  const block = async (org: string, who: Actor, store: string) => {
    for (const capability of WORDS) {
      await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
        values (${org}, ${who.personId}, ${capability}, ${store}, 'T-771 S1 test', ${who.personId})`;
    }
  };
  await block(orgId, viewer, B);
  await block(org2, soloBlocked, soloStore);
  return { A, B, soloStore, viewer, solo, soloBlocked };
}

const html = (node: unknown) => plain(renderToStaticMarkup(node as never));
async function scope(who: Actor, requested: string | undefined) {
  const { storePageScope } = await import('../../src/lib/store-scope');
  session.actor = who;
  return storePageScope(ROUTE, requested);
}

describe('storePageScope - the page shows the top-bar store or says why not', () => {
  it('cookie = B (not held on this route), no ?store= -> refusal naming B with the pick line (today: silently A)', async () => {
    const w = await world();
    jar.store = w.B;
    const s = await scope(w.viewer, undefined);
    expect('refusal' in s, 'a refusal, not a silent switch').toBe(true);
    if ('refusal' in s) {
      const text = html(s.refusal);
      expect(text).toContain("You can't open this page at Bravo Badger.");
      expect(text).toContain(PICK);
    }
  });
  it('cookie = A -> storeId A', async () => {
    const w = await world();
    jar.store = w.A;
    const s = await scope(w.viewer, undefined);
    expect('refusal' in s ? null : s.storeId).toBe(w.A);
  });
  it('?store=B (not held) -> the unchanged refusal', async () => {
    const w = await world();
    jar.store = w.A;
    const s = await scope(w.viewer, w.B);
    expect('refusal' in s).toBe(true);
    if ('refusal' in s) expect(html(s.refusal)).toContain('This store is not available to you.');
  });
  it('a one-store viewer with an empty cookie -> storeId A', async () => {
    const w = await world();
    const s = await scope(w.solo, undefined);
    expect('refusal' in s ? null : s.storeId).toBe(w.A);
  });
  it('a viewer whose header list has ONE store: the refusal names the store and has no "Pick another store" line', async () => {
    const w = await world();
    const s = await scope(w.soloBlocked, undefined);
    expect('refusal' in s, 'refusal').toBe(true);
    if ('refusal' in s) {
      const text = html(s.refusal);
      expect(text).toContain("You can't open this page at Solo Sparrow.");
      expect(text).not.toContain('Pick another store');
    }
  });
});
