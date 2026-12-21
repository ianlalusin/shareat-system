import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { asOrg, plain, session, sql, uid } from './t435-fixture';
import type { Actor } from '@shareat/auth';

/**
 * T-764 slice 1 - the store scope behind "All stores", on real Postgres. One org of its own: three open stores X, Y, Z; an administrator (org-wide);
 * a manager scoped to X and Y only; an administrator blocked at X on the finance words (T-688); and a second org with a store of its own.
 *
 * Mutants (each run red then restored): storeListScope ignoring the cookie; `all` not narrowing to a store; the manager's list not limited to X and Y;
 * storeIds built without listStoreIds (a blocked store leaks); `all:<id>` handed back unchecked; storePageScope / viewingStoreId returning 'all';
 * reportScope's non-org-wide viewer given a total; the action taking `all` as a store.
 */
const jar = vi.hoisted(() => ({ store: undefined as string | undefined }));
// The flash jar of the T-380 harness, with the top bar's cookie answered from `jar`.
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

interface World {
  orgId: string;
  X: string;
  Y: string;
  Z: string;
  foreignStore: string;
  admin: Actor;
  manager: Actor;
  blockedAdmin: Actor;
  codes: Record<string, string>;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('t764');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const store = async (o: string, name: string, c: string) => {
    const [s] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${o}, ${c}, ${name}) returning id`;
    return s!.id;
  };
  const codes = { X: `X${Date.now() % 100000}`, Y: `Y${Date.now() % 100000}`, Z: `Z${Date.now() % 100000}` };
  const X = await store(orgId, 'Alpha Xray', codes.X);
  const Y = await store(orgId, 'Bravo Yankee', codes.Y);
  const Z = await store(orgId, 'Charlie Zulu', codes.Z);
  const [org2] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}b`}, ${`${code}b`}) returning id`;
  const foreignStore = await store(org2!.id, 'Foreign Branch', uid('FS'));
  const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return { personId: p!.id, orgId };
  };
  const admin = await person('Adrian Allstores', 'admin', [X, Y, Z]);
  const manager = await person('Marta Twostores', 'manager', [X, Y]);
  const blockedAdmin = await person('Blaise Blockedatx', 'admin', [X, Y, Z]);
  for (const capability of ['view_financial_reports']) {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
      values (${orgId}, ${blockedAdmin.personId}, ${capability}, ${X}, 'blocked for the T-764 test', ${admin.personId})`;
  }
  return { orgId, X, Y, Z, foreignStore, admin, manager, blockedAdmin, codes };
}

const REFUSAL = 'This store is not available to you.';
const html = (node: unknown) => plain(renderToStaticMarkup(node as never));

describe('storeListScope - which stores a list may show', () => {
  async function scope(who: Actor, requested: string | undefined, route = '/expenses') {
    const { storeListScope } = await import('../../src/lib/store-scope');
    session.actor = who;
    return storeListScope(route, requested);
  }

  it('an administrator who never chose: every store (not store-limited)', async () => {
    const w = await world();
    const s = await scope(w.admin, undefined);
    expect('refusal' in s).toBe(false);
    if ('refusal' in s) return;
    expect(s.all).toBe(true);
    expect(s.storeId).toBeUndefined();
    expect(s.storeIds).toBeUndefined();
    expect(s.stores.map((x) => x.id).sort()).toEqual([w.X, w.Y, w.Z].sort());
  });

  it('the remembered All stores keeps all; a remembered single store narrows to exactly that store [kills: cookie ignored]', async () => {
    const w = await world();
    jar.store = `all:${w.Y}`;
    const all = await scope(w.admin, undefined);
    if ('refusal' in all) throw new Error('refused');
    expect(all.all).toBe(true);
    expect(all.storeIds).toBeUndefined();
    jar.store = w.Y;
    const one = await scope(w.admin, undefined);
    if ('refusal' in one) throw new Error('refused');
    expect(one.all).toBe(false);
    expect(one.storeId).toBe(w.Y);
    expect(one.storeIds).toEqual([w.Y]);
  });

  it('?store=<id> wins over the cookie, ?store=all wins over a single store cookie [kills: cookie beats URL]', async () => {
    const w = await world();
    jar.store = `all:${w.Y}`;
    const one = await scope(w.admin, w.X);
    if ('refusal' in one) throw new Error('refused');
    expect(one.storeIds).toEqual([w.X]);
    jar.store = w.Y;
    const all = await scope(w.admin, 'all');
    if ('refusal' in all) throw new Error('refused');
    expect(all.all).toBe(true);
    expect(all.storeIds).toBeUndefined();
  });

  it('a manager scoped to two of three stores: All stores = those two, never the third [kills: org-wide ids for a manager]', async () => {
    const w = await world();
    jar.store = `all:${w.X}`;
    const s = await scope(w.manager, undefined);
    if ('refusal' in s) throw new Error('refused');
    expect(s.all).toBe(true);
    expect([...(s.storeIds ?? [])].sort()).toEqual([w.X, w.Y].sort());
    expect(s.storeIds).not.toContain(w.Z);
    expect(s.stores.map((x) => x.id)).not.toContain(w.Z);
  });

  it('a store the viewer does not hold on this route is the one-sentence refusal, never a quiet fallback; so is `all:<id>` and rubbish', async () => {
    const w = await world();
    for (const requested of [w.Z, w.foreignStore, 'all:' + w.X, 'all:', 'zzz', 'ALL']) {
      const s = await scope(w.manager, requested);
      expect('refusal' in s, requested).toBe(true);
      if ('refusal' in s) expect(html(s.refusal)).toContain(REFUSAL);
    }
  });

  it('an administrator blocked at X on the finance words does not get X in All stores (T-688), and may not ask for it', async () => {
    const w = await world();
    const s = await scope(w.blockedAdmin, undefined, '/liabilities');
    if ('refusal' in s) throw new Error('refused');
    expect(s.all).toBe(true);
    expect([...(s.storeIds ?? [])].sort()).toEqual([w.Y, w.Z].sort());
    expect(s.stores.map((x) => x.id)).not.toContain(w.X);
    const asked = await scope(w.blockedAdmin, w.X, '/liabilities');
    expect('refusal' in asked).toBe(true);
  });

  it('the store inside all:<id> is untrusted: foreign, outside the scope, garbage or empty fall back quietly to All stores, never an error and never that id [audit B]', async () => {
    const w = await world();
    for (const value of [`all:${w.foreignStore}`, `all:${w.Z}`, 'all:zzz', 'all:', 'all']) {
      jar.store = value;
      const s = await scope(w.manager, undefined);
      if ('refusal' in s) throw new Error(`refused for ${value}`);
      expect(s.all, value).toBe(true);
      expect([...(s.storeIds ?? [])].sort(), value).toEqual([w.X, w.Y].sort());
    }
  });

  it('a remembered single store that has left the viewer\'s scope falls back quietly to the default (every store on a list), as today', async () => {
    const w = await world();
    for (const value of [w.Z, w.foreignStore, 'rubbish']) {
      jar.store = value;
      const s = await scope(w.manager, undefined);
      if ('refusal' in s) throw new Error(`refused for ${value}`);
      expect(s.all, value).toBe(true);
      expect([...(s.storeIds ?? [])].sort(), value).toEqual([w.X, w.Y].sort());
    }
  });
});

describe('the one-store scopes never answer "all"', () => {
  it('storePageScope: the remembered All stores gives the last single store when held, else the default; ?store=all and all:<id> are refused [audit A]', async () => {
    const w = await world();
    const { storePageScope } = await import('../../src/lib/store-scope');
    session.actor = w.manager;
    jar.store = `all:${w.Y}`;
    const held = await storePageScope('/expenses', undefined);
    expect('refusal' in held ? null : held.storeId).toBe(w.Y);
    for (const value of [`all:${w.Z}`, `all:${w.foreignStore}`, 'all:zzz', 'all:']) {
      jar.store = value;
      const s = await storePageScope('/expenses', undefined);
      expect('refusal' in s ? null : s.storeId, value).toBe(w.X);
    }
    jar.store = undefined;
    for (const requested of ['all', `all:${w.X}`, 'all:']) {
      const s = await storePageScope('/expenses', requested);
      expect('refusal' in s, requested).toBe(true);
      if ('refusal' in s) expect(html(s.refusal)).toContain(REFUSAL);
    }
  });

  it('viewingStoreId: All stores gives the last single store, else none (T-771 S1: never stores[0]); `all` in the URL is never an id [audit A, B]', async () => {
    const w = await world();
    const { viewingStoreId } = await import('../../src/lib/viewing-store');
    const stores = [{ id: w.X }, { id: w.Y }];
    jar.store = `all:${w.Y}`;
    expect(await viewingStoreId(undefined, stores)).toBe(w.Y);
    expect(await viewingStoreId('all', stores)).toBe(w.Y);
    expect(await viewingStoreId(`all:${w.X}`, stores)).toBe(w.Y);
    jar.store = `all:${w.Z}`;
    expect(await viewingStoreId(undefined, stores)).toBeUndefined();
    jar.store = `all:${w.foreignStore}`;
    expect(await viewingStoreId(undefined, stores)).toBeUndefined();
    jar.store = 'all:';
    expect(await viewingStoreId('all', stores)).toBe(w.X);
  });
});

describe('reportScope - the dashboard and the reports', () => {
  async function report(who: Actor, requested: string | undefined, followTopBar: boolean) {
    const { reportScope } = await import('../../src/app/reports/lib');
    session.actor = who;
    const s = await reportScope('/reports/income-statement', 'view_financial_reports', requested, followTopBar ? { followTopBar: true } : {});
    if ('refusal' in s) throw new Error('refused');
    return s;
  }

  it('an org-wide viewer: all = no store; a remembered All stores with no ?store= = no store; a remembered single store = that store; an explicit empty ?store= is not overridden', async () => {
    const w = await world();
    expect((await report(w.admin, 'all', false)).storeId).toBeUndefined();
    jar.store = `all:${w.Y}`;
    expect((await report(w.admin, undefined, true)).storeId).toBeUndefined();
    jar.store = w.Y;
    expect((await report(w.admin, undefined, true)).storeId).toBe(w.Y);
    expect((await report(w.admin, '', true)).storeId, 'a filter form that chose All stores').toBeUndefined();
    expect((await report(w.admin, w.X, true)).storeId).toBe(w.X);
    expect((await report(w.admin, undefined, false)).storeId, 'a caller that does not follow the top bar').toBeUndefined();
  });

  it('a viewer who is not org-wide never gets a total: all = the last single store they hold, else their first store (the old rule)', async () => {
    const w = await world();
    expect((await report(w.manager, 'all', false)).storeId).toBe(w.X);
    expect((await report(w.manager, undefined, false)).storeId).toBe(w.X);
    jar.store = `all:${w.Y}`;
    expect((await report(w.manager, undefined, true)).storeId).toBe(w.Y);
    expect((await report(w.manager, 'all', true)).storeId).toBe(w.Y);
    jar.store = `all:${w.foreignStore}`;
    expect((await report(w.manager, undefined, true)).storeId).toBe(w.X);
    jar.store = `all:${w.Z}`;
    expect((await report(w.manager, undefined, true)).storeId).toBe(w.X);
  });
});

describe('pages follow the top bar - rows from several stores with their store named, or only the chosen store', () => {
  async function seedExpenses(w: World) {
    const [cat] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category) values (${w.orgId}, 'OPEX', ${uid('Cat')}) returning id`;
    const mark = uid('MARK').replace(/[^A-Za-z0-9]/g, '');
    const [supplier] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${w.orgId}, ${uid('Sup')}, ${w.admin.personId}) returning id`;
    const rows: Record<string, string> = {};
    for (const [key, store] of [['X', w.X], ['Y', w.Y], ['Z', w.Z]] as const) {
      rows[key] = `${mark}${key}`;
      const [file] = await sql<{ id: string }[]>`
        insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
        values (${w.orgId}, ${store}, 'receipt_photo', ${`orgs/${w.orgId}/stores/${store}/receipt_photo/${uid('r')}.jpg`}, 'image/jpeg', 1024, ${uid('sum')}, ${w.admin.personId}) returning id`;
      const [inv] = await sql<{ id: string }[]>`
        insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, receipt_file_id, verified_by, verified_at, created_by,
                                       attested_supplier, attested_invoice, attested_items, attested_price)
        values (${w.orgId}, ${store}, ${supplier!.id}, (now() at time zone 'Asia/Manila')::date, '99999999.00', 'verified', ${file!.id}, ${w.manager.personId}, now(), ${w.admin.personId}, true, true, true, true) returning id`;
      await sql`insert into expenses (org_id, store_id, business_date, total_amount, category_id, supplier_id, supplier_invoice_id, particulars, status, created_by)
        values (${w.orgId}, ${store}, (now() at time zone 'Asia/Manila')::date, 12.00, ${cat!.id}, ${supplier!.id}, ${inv!.id}, ${rows[key]!}, 'draft', ${w.admin.personId})`;
    }
    return rows;
  }
  async function expensesPage(who: Actor, search: Record<string, string> = {}) {
    const mod = await import('../../src/app/expenses/page');
    session.actor = who;
    return html(await mod.default({ searchParams: Promise.resolve(search) }));
  }

  it('/expenses: All stores shows every store\'s rows each with its store code; a remembered single store shows only that store', async () => {
    const w = await world();
    const rows = await seedExpenses(w);
    jar.store = `all:${w.Z}`;
    const all = await expensesPage(w.admin);
    for (const key of ['X', 'Y', 'Z']) expect(all, key).toContain(rows[key]!);
    for (const code of Object.values(w.codes)) expect(all).toContain(code);
    jar.store = w.Y;
    const one = await expensesPage(w.admin);
    expect(one).toContain(rows.Y!);
    expect(one).not.toContain(rows.X!);
    expect(one).not.toContain(rows.Z!);
    const url = await expensesPage(w.admin, { store: w.X });
    expect(url).toContain(rows.X!);
    expect(url).not.toContain(rows.Y!);
  });

  it('/expenses: a manager scoped to X and Y sees X and Y in All stores and nothing of Z; asking for Z is the refusal', async () => {
    const w = await world();
    const rows = await seedExpenses(w);
    jar.store = `all:${w.X}`;
    const all = await expensesPage(w.manager);
    expect(all).toContain(rows.X!);
    expect(all).toContain(rows.Y!);
    expect(all).not.toContain(rows.Z!);
    expect(await expensesPage(w.manager, { store: w.Z })).toContain(REFUSAL);
    expect(await expensesPage(w.manager, { store: 'all:' + w.X })).toContain(REFUSAL);
  });

  it('/liabilities: All stores shows both stores\' obligations with the store code; the blocked administrator sees none of X; one store narrows', async () => {
    const w = await world();
    const mark = uid('LIAB').replace(/[^A-Za-z0-9]/g, '');
    for (const [key, store] of [['X', w.X], ['Y', w.Y], ['Z', w.Z]] as const) {
      await sql`insert into liabilities (org_id, store_id, name, created_by) values (${w.orgId}, ${store}, ${mark + key}, ${w.admin.personId})`;
    }
    const mod = await import('../../src/app/liabilities/page');
    const page = async (who: Actor, search: Record<string, string> = {}) => {
      session.actor = who;
      return html(await mod.default({ searchParams: Promise.resolve(search) }));
    };
    jar.store = `all:${w.X}`;
    const all = await page(w.admin);
    for (const key of ['X', 'Y', 'Z']) expect(all, key).toContain(mark + key);
    const blocked = await page(w.blockedAdmin);
    expect(blocked).toContain(mark + 'Y');
    expect(blocked).toContain(mark + 'Z');
    expect(blocked).not.toContain(mark + 'X');
    jar.store = w.Z;
    const one = await page(w.admin);
    expect(one).toContain(mark + 'Z');
    expect(one).not.toContain(mark + 'X');
    expect(one).not.toContain(mark + 'Y');
  });
});

describe('a server action that takes a store id refuses one that is not a uuid [audit A]', () => {
  it('createLiabilityAction with store `all`, `all:<id>`, empty: an error flash and no row; with a real store id it still works', async () => {
    const w = await world();
    const { captureRedirect, outcomeOf, resetJar } = await import('../helpers/flash-jar');
    const { createLiabilityAction } = await import('../../src/app/liabilities/actions');
    const run = async (storeId: string, name: string) => {
      const fd = new FormData();
      fd.set('storeId', storeId);
      fd.set('name', name);
      fd.set('category', 'other');
      resetJar();
      session.actor = w.admin;
      return outcomeOf(await captureRedirect(() => createLiabilityAction(fd)));
    };
    const name = uid('ACT').replace(/[^A-Za-z0-9]/g, '');
    for (const bad of ['all', `all:${w.X}`, '']) {
      const out = await run(bad, name);
      expect(out.flash.error, bad).toMatch(/Choose a store/);
    }
    expect(await sql`select 1 from liabilities where org_id = ${w.orgId} and name = ${name}`).toHaveLength(0);
    const ok = await run(w.X, name);
    expect(ok.flash.error).toBeUndefined();
    expect(await sql`select 1 from liabilities where org_id = ${w.orgId} and name = ${name}`).toHaveLength(1);
  });
});

void asOrg;
