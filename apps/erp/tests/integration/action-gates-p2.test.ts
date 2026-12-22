import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { plain, session, sql, uid } from './t435-fixture';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import type { Actor } from '@shareat/auth';

/**
 * Action gates p2 - the finance pages' gates must not hide the T-771 S4 "All stores" disabled Add, and SettleForm offers only what the viewer holds.
 *   admin - org-wide administrator holding A and B.
 *   noCap - manager scoped to A, blocked at A from approve_expense and record_statutory_discount (and nothing else).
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
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});
beforeEach(() => {
  jar.store = undefined;
});

const SENTENCE = 'Pick one store in the top bar to add.';

interface World {
  orgId: string;
  A: string;
  admin: Actor;
  noCap: Actor;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('gp2').replace(/[^A-Za-z0-9]/g, '');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (name: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${c}, ${name}) returning id`)[0]!.id;
  const A = await mkStore(`Aurora${code}A`, `QA${code.slice(-8)}`);
  const B = await mkStore(`Borealis${code}B`, `QB${code.slice(-8)}`);
  const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return { personId: p!.id, orgId };
  };
  const admin = await person('Ada Admin', 'admin', [A, B]);
  const noCap = await person('Nia NoCap', 'manager', [A]);
  for (const capability of ['approve_expense', 'record_statutory_discount']) {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
      values (${orgId}, ${noCap.personId}, ${capability}, ${A}, 'action gates p2 test', ${noCap.personId})`;
  }
  return { orgId, A, admin, noCap };
}

type Page = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
async function render(load: () => Promise<unknown>, who: Actor, search: Record<string, string> = {}): Promise<string> {
  const mod = (await load()) as Page;
  session.actor = who;
  const out = await mod.default({ searchParams: Promise.resolve(search) });
  return renderToStaticMarkup((await resolveAsyncTree(out as never)) as never);
}
const disabledSubmits = (raw: string) => [...raw.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((t) => /type="submit"/.test(t) && /\bdisabled(=|\s|>)/.test(t));

const PAGES: [string, () => Promise<unknown>, string][] = [
  ['liabilities', () => import('../../src/app/liabilities/page'), 'Record obligation'],
  ['statutory-discounts', () => import('../../src/app/statutory-discounts/page'), 'Add record'],
  ['owners', () => import('../../src/app/owners/page'), 'Record owner'],
];

describe('action gates p2: "All stores" keeps the disabled Add on store-scoped create forms', () => {
  for (const [label, load, trigger] of PAGES) {
    it(`${label}, admin, cookie all:<A>: the Add trigger renders, submit disabled, sentence present`, async () => {
      const w = await world();
      jar.store = `all:${w.A}`;
      const raw = await render(load, w.admin);
      expect(plain(raw)).toContain(trigger);
      expect(raw).toContain(SENTENCE);
      expect(disabledSubmits(raw).length, 'a disabled submit button').toBeGreaterThan(0);
    });
  }
  for (const [label, load, trigger] of PAGES.slice(0, 2)) {
    it(`${label}, one store chosen, viewer lacking the capability: no Add`, async () => {
      const w = await world();
      jar.store = w.A;
      const raw = await render(load, w.noCap);
      expect(plain(raw)).not.toContain(trigger);
      expect(raw).not.toContain(SENTENCE);
    });
  }
});

describe('action gates p2: SettleForm offers only the branches the viewer holds', () => {
  const settle = async (canCash: boolean, canApprove: boolean) => {
    const { SettleForm } = await import('../../src/app/owners/[id]/SettleForm');
    return renderToStaticMarkup(createElement(SettleForm, { ownerId: 'o', requestId: 'r', defaultAmount: '1.00', today: '2026-01-01', accounts: [], canCash, canApprove }));
  };
  it('only transfer_funds: cash only', async () => {
    const raw = await settle(true, false);
    expect(raw).toContain('value="cash"');
    expect(raw).not.toContain('value="pay"');
    expect(raw).not.toContain('value="writeoff"');
  });
  it('only approve_expense: pay + writeoff, no cash', async () => {
    const raw = await settle(false, true);
    expect(raw).not.toContain('value="cash"');
    expect(raw).toContain('value="pay"');
    expect(raw).toContain('value="writeoff"');
  });
});
