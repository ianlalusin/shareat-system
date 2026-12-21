import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { M, plain, session, sql, uid, world as t435World } from './t435-fixture';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import type { Actor } from '@shareat/auth';

/**
 * T-771 S5 - pill choosers and two-store forms follow the top bar, on real Postgres.
 *
 * Part 1 (the t435 world: customer Y owes 1,000.00 at S1 and 9,500.00 at S2; admin A holds every store; manager M1 holds S1 only):
 *   /customers/<Y> with cookie = S2 shows "9,500.00 at <S2>" and no "Which store's receivables?" pill row. Red today: the page ignores the cookie
 *   (storeOptions[0] = S1 -> "1,000.00 at <S1>") and draws the pill row (Y owes at 2 stores).
 *   ?store=<S1> against cookie S2 is the one-load override, honoured via the scope helper (must stay green).
 *   M1 (S1 only), no cookie: gets S1's figure and no row.
 * Part 2 (own world: stores A, B, C; admin org-wide; manager at A+B):
 *   /prices with cookie A, admin: the copy-from window offers B and C, never A. Red today: the source select lists A too.
 *   Manager: no copy window at all (copyChoicesFor is org-wide-only; presentation, the domain still refuses) - pinned green; the contract's
 *   "B only for the manager" does not apply to a window the manager never gets.
 *   /menu/refill-rules with cookie A: the "Copy from another store" select lists B and C, never A (green today, must stay green).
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

type PageMod = { default: (props: { params?: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
async function render(load: () => Promise<unknown>, who: Actor, search: Record<string, string> = {}, params: Record<string, string> = {}): Promise<string> {
  const mod = (await load()) as PageMod;
  session.actor = who;
  const out = await mod.default({ params: Promise.resolve(params), searchParams: Promise.resolve(search) });
  return renderToStaticMarkup((await resolveAsyncTree(out as never)) as never);
}

describe('T-771 S5: /customers/<Y> follows the top bar (t435 world)', () => {
  const detail = () => import('../../src/app/customers/[customerId]/page');
  const pillRow = (html: string) => /Which store.{1,8}s receivables\?/.test(html) || /customers\/[0-9a-f-]+\?store=/.test(html);

  it("admin, cookie = S2: the header figure is S2's 9,500.00 and there is no pill row", async () => {
    const w = await t435World();
    jar.store = w.s2;
    const html = await render(detail, w.A, {}, { customerId: w.y });
    expect(plain(html)).toContain(`${M.owesS2} at ${M.s2Name}`);
    expect(pillRow(html), 'a row of store pills / ?store= links').toBe(false);
  });
  it("admin, cookie = S1: S1's 1,000.00 and no pill row", async () => {
    const w = await t435World();
    jar.store = w.s1;
    const html = await render(detail, w.A, {}, { customerId: w.y });
    expect(plain(html)).toContain(`${M.owesS1} at ${M.s1Name}`);
    expect(pillRow(html)).toBe(false);
  });
  it('admin, cookie = S2 with ?store=<S1>: the one-load override wins, through the scope helper', async () => {
    const w = await t435World();
    jar.store = w.s2;
    const html = await render(detail, w.A, { store: w.s1 }, { customerId: w.y });
    expect(plain(html)).toContain(`${M.owesS1} at ${M.s1Name}`);
  });
  it('manager at S1 only, no cookie: gets their one store and no pill row; never S2', async () => {
    const w = await t435World();
    const html = await render(detail, w.M1, {}, { customerId: w.y });
    expect(plain(html)).toContain(`${M.owesS1} at ${M.s1Name}`);
    expect(pillRow(html)).toBe(false);
    expect(plain(html)).not.toContain(M.s2Name);
  });
});

describe('T-771 S5: the copy-from choices exclude the working store (own world: A, B, C)', () => {
  interface W {
    orgId: string;
    A: string;
    B: string;
    C: string;
    names: [string, string, string];
    admin: Actor;
    mgr: Actor;
  }
  let cached: Promise<W> | null = null;
  const world = () => (cached ??= build());
  async function build(): Promise<W> {
    const code = uid('t771s5').replace(/[^A-Za-z0-9]/g, '');
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    const orgId = org!.id;
    const names: [string, string, string] = [`Aurora${code}A`, `Borealis${code}B`, `Cirrus${code}C`];
    const mk = async (n: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${c}, ${n}) returning id`)[0]!.id;
    const A = await mk(names[0], `QA${code.slice(-8)}`);
    const B = await mk(names[1], `QB${code.slice(-8)}`);
    const C = await mk(names[2], `QC${code.slice(-8)}`);
    const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
      const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
      await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
      for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
      return { personId: p!.id, orgId };
    };
    return { orgId, A, B, C, names, admin: await person('Ada Admin', 'admin', [A, B, C]), mgr: await person('Mia Manager', 'manager', [A, B]) };
  }
  /** The <option> labels of every <select> whose name is `name`. */
  const optionsOf = (html: string, name: string): string[] =>
    [...html.matchAll(/<select\b[^>]*name="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g)]
      .filter((m) => m[1] === name)
      .flatMap((m) => [...m[2]!.matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/g)].map((o) => o[1]!));

  const prices = () => import('../../src/app/prices/page');
  const refill = () => import('../../src/app/menu/refill-rules/page');

  it('/prices, admin, cookie = A: the "Copy from" choices are B and C, never A', async () => {
    const w = await world();
    jar.store = w.A;
    const opts = optionsOf(await render(prices, w.admin), 'sourceStoreId').join('|');
    expect(opts, 'a sourceStoreId select inside the copy window').not.toBe('');
    expect(opts).toContain(w.names[1]);
    expect(opts).toContain(w.names[2]);
    expect(opts).not.toContain(w.names[0]);
  });
  it('/prices, admin, cookie = B: the choices are A and C', async () => {
    const w = await world();
    jar.store = w.B;
    const opts = optionsOf(await render(prices, w.admin), 'sourceStoreId').join('|');
    expect(opts, 'a sourceStoreId select inside the copy window').not.toBe('');
    expect(opts).toContain(w.names[0]);
    expect(opts).toContain(w.names[2]);
    expect(opts).not.toContain(w.names[1]);
  });
  it('/prices, manager at A+B, cookie = A: no copy window is drawn (org-wide only), so no source select at all', async () => {
    const w = await world();
    jar.store = w.A;
    expect(optionsOf(await render(prices, w.mgr), 'sourceStoreId')).toEqual([]);
  });
  it('/menu/refill-rules, admin, cookie = A: "Copy from another store" lists B and C, never A', async () => {
    const w = await world();
    jar.store = w.A;
    const opts = optionsOf(await render(refill, w.admin), 'sourceStoreId').join('|');
    expect(opts, 'a sourceStoreId select').not.toBe('');
    expect(opts).toContain(w.names[1]);
    expect(opts).toContain(w.names[2]);
    expect(opts).not.toContain(w.names[0]);
  });
});

describe('T-771 S5 audit fixes: commissary catalogue, permissions off-scope, supplier refusal', () => {
  interface Mini {
    orgId: string;
    A: string;
    B: string;
    names: [string, string];
    admin: Actor;
    adminId: string;
    scoped: Actor;
  }
  async function mini(): Promise<Mini> {
    const code = uid('t771f').replace(/[^A-Za-z0-9]/g, '');
    const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
    const orgId = org!.id;
    const names: [string, string] = [`Delta${code}A`, `Ember${code}B`];
    const mk = async (n: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${c}, ${n}) returning id`)[0]!.id;
    const A = await mk(names[0], `FA${code.slice(-8)}`);
    const B = await mk(names[1], `FB${code.slice(-8)}`);
    const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
      const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
      await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
      for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
      return { personId: p!.id, orgId };
    };
    const admin = await person('Ada Admin', 'admin', [A, B]);
    const scoped = await person(`Sam Scoped${code}`, 'manager', [A]);
    return { orgId, A, B, names, admin, adminId: admin.personId, scoped };
  }
  const catalogue = () => import('../../src/app/commissary/catalogue/page');

  it('catalogue: the org already has a commissary at A; cookie on B shows the sentence and no commissaryStoreId input', async () => {
    const w = await mini();
    await sql`insert into commissary_links (org_id, commissary_store_id, branch_store_id, created_by) values (${w.orgId}, ${w.A}, ${w.B}, ${w.adminId})`;
    jar.store = w.B;
    const html = await render(catalogue, w.admin);
    expect(plain(html)).toContain(`${w.names[1]} is not a commissary. Pick a commissary in the top bar.`);
    expect(html).not.toContain('name="commissaryStoreId"');
    // the one-load override follows the same rule
    jar.store = w.A;
    const viaOverride = await render(catalogue, w.admin, { commissary: w.B });
    expect(plain(viaOverride)).toContain(`${w.names[1]} is not a commissary.`);
    expect(viaOverride).not.toContain('name="commissaryStoreId"');
  });
  it('catalogue: cookie on the commissary A shows the forms', async () => {
    const w = await mini();
    await sql`insert into commissary_links (org_id, commissary_store_id, branch_store_id, created_by) values (${w.orgId}, ${w.A}, ${w.B}, ${w.adminId})`;
    jar.store = w.A;
    const html = await render(catalogue, w.admin);
    expect(plain(html)).not.toContain('is not a commissary');
    expect(html).toContain('name="commissaryStoreId"');
  });
  it('catalogue: an org with no commissary at all shows the first-link form (the way to make the first one)', async () => {
    const w = await mini();
    jar.store = w.B;
    const html = await render(catalogue, w.admin);
    expect(plain(html)).toContain('No store is set up as a commissary yet');
    expect(plain(html)).toContain('Link store');
    expect(html).toContain('name="commissaryStoreId"');
    expect(html).toContain('name="branchStoreId"');
  });

  const userPage = () => import('../../src/app/admin/users/[personId]/page');
  const hereSwitches = (html: string) => [...html.matchAll(/<button[^>]*aria-label="[^"]* at this store"[^>]*>/g)].map((m) => m[0]);
  const allSwitches = (html: string) => [...html.matchAll(/<button[^>]*aria-label="[^"]* at all stores"[^>]*>/g)].map((m) => m[0]);

  it('admin/users: person scoped to A only, cookie B - the sentence, and the per-store switches are read-only', async () => {
    const w = await mini();
    jar.store = w.B;
    const html = await render(userPage, w.admin, {}, { personId: w.scoped.personId });
    expect(plain(html)).toContain(`does not work at ${w.names[1]}.`);
    const here = hereSwitches(html);
    expect(here.length, 'per-store switches are drawn').toBeGreaterThan(0);
    for (const b of here) expect(b, 'a per-store switch off-scope').toContain(' disabled=""');
    expect(allSwitches(html).some((b) => !b.includes(' disabled=""')), 'org-wide rows stay editable').toBe(true);
  });
  it('admin/users: cookie A (the person works there) - no sentence, the switches are editable', async () => {
    const w = await mini();
    jar.store = w.A;
    const html = await render(userPage, w.admin, {}, { personId: w.scoped.personId });
    expect(plain(html)).not.toContain('does not work at');
    const here = hereSwitches(html);
    expect(here.some((b) => !b.includes(' disabled=""'))).toBe(true);
  });

  it('ap/suppliers/[id]: a ?store= the viewer cannot open is the explicit refusal, not a quiet fallback to the top-bar store', async () => {
    const w = await mini();
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${w.orgId}, ${`Sup ${uid('s')}`}, ${w.adminId}) returning id`;
    jar.store = w.A;
    const supplier = () => import('../../src/app/ap/suppliers/[id]/page');
    const ok = await render(supplier, w.admin, {}, { id: sup!.id });
    expect(plain(ok)).not.toContain('This store is not available to you');
    const forged = await render(supplier, w.admin, { store: '00000000-0000-4000-8000-000000000001' }, { id: sup!.id });
    expect(plain(forged)).toContain('This store is not available to you');
  });
});
