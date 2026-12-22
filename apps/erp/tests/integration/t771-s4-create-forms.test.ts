import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { plain, session, sql, uid } from './t435-fixture';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import type { Actor } from '@shareat/auth';

/**
 * T-771 S4 - the create/record forms take the top-bar store, on real Postgres. One org: stores A and B.
 *   admin - org-wide administrator holding A and B.
 *   mgrA  - manager scoped to A only.
 *
 * Expected red today:
 *  - loans / cash-requests / staff-hire: the page still renders a store <select> that lists both stores, so "no store select" fails; and there is no hidden
 *    storeId equal to the top-bar store (loans and cash-requests carry none at all; staff/hire carries one but ALSO a `name="store"` select).
 *  - loans with cookie `all:<A>`: no disabled Add button and no "Pick one store in the top bar to add." sentence.
 * Green by design (a guard, not a driver): the forged-storeId test. createRequestAction already runs authorize(create_expense, { storeId }) on the SUBMITTED store,
 * so mgrA submitting storeId = B is refused and nothing is written; the control (storeId = A) proves the payload is otherwise valid. It must STAY green after S4.
 * Forms not driven here (ap, prepaid, liabilities, owners, money-accounts, fixed-assets/new, balance-sheet, statutory-discounts, documents/new, menu/requests,
 * payroll/rates, NewOrderForm, inbound shipment, ChannelForms): the source census t771-s4-no-form-store-select covers them.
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
  B: string;
  nameA: string;
  nameB: string;
  worker: string;
  admin: Actor;
  mgrA: Actor;
  mgrAB: Actor;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('t771s4').replace(/[^A-Za-z0-9]/g, '');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const nameA = `Aurora${code}A`;
  const nameB = `Borealis${code}B`;
  const mkStore = async (name: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${c}, ${name}) returning id`)[0]!.id;
  const A = await mkStore(nameA, `QA${code.slice(-8)}`);
  const B = await mkStore(nameB, `QB${code.slice(-8)}`);
  const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return { personId: p!.id, orgId };
  };
  const admin = await person('Ada Admin', 'admin', [A, B]);
  const mgrA = await person('Mia Manager', 'manager', [A]);
  // Scoped to A and B (so the top bar offers both) but blocked at B from the loans and documents words: B is in the header, not openable on those routes.
  const mgrAB = await person('Max Manager', 'manager', [A, B]);
  for (const capability of ['view_financial_reports', 'issue_documents']) {
    await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
      values (${orgId}, ${mgrAB.personId}, ${capability}, ${B}, 'T-771 S4 test', ${mgrAB.personId})`;
  }
  const [w] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Wendy Worker') returning id`;
  return { orgId, A, B, nameA, nameB, worker: w!.id, admin, mgrA, mgrAB };
}

type Page = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
async function render(load: () => Promise<unknown>, who: Actor, search: Record<string, string> = {}): Promise<string> {
  const mod = (await load()) as Page;
  session.actor = who;
  const out = await mod.default({ searchParams: Promise.resolve(search) });
  return renderToStaticMarkup((await resolveAsyncTree(out as never)) as never);
}
const loans = () => import('../../src/app/loans/page');
const cashRequests = () => import('../../src/app/cash-requests/page');
const staffHire = () => import('../../src/app/staff/hire/page');
const documentsNew = () => import('../../src/app/documents/new/page');

/** Hidden inputs named storeId, as their values. */
function hiddenStoreIds(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(/<input\b[^>]*>/g)) {
    const tag = m[0];
    if (!/type="hidden"/.test(tag) || !/name="storeId"/.test(tag)) continue;
    const v = /value="([^"]*)"/.exec(tag);
    out.push(v ? v[1]! : '');
  }
  return out;
}
/** Every <select>...</select> that lists a store by name. */
function storeSelects(raw: string, names: string[]): string[] {
  return [...raw.matchAll(/<select\b[\s\S]*?<\/select>/g)].map((m) => m[0]).filter((s) => names.some((n) => s.includes(n)));
}
/** Submit buttons carrying the `disabled` attribute. */
const disabledSubmits = (raw: string) => [...raw.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((t) => /type="submit"/.test(t) && /\bdisabled(=|\s|>)/.test(t));

describe('T-771 S4: a create form takes the top-bar store (cookie = A)', () => {
  const pages: [string, () => Promise<unknown>][] = [
    ['loans', loans],
    ['cash-requests', cashRequests],
    ['staff/hire', staffHire],
  ];
  for (const [label, load] of pages) {
    it(`${label}: no store select, hidden storeId = A and never B`, async () => {
      const w = await world();
      jar.store = w.A;
      const raw = await render(load, w.admin);
      expect(storeSelects(raw, [w.nameA, w.nameB]), 'a <select> that lists stores').toEqual([]);
      const ids = hiddenStoreIds(raw);
      expect(ids).toContain(w.A);
      expect(ids).not.toContain(w.B);
    });
  }

  it('loans with cookie = B: the hidden storeId follows to B', async () => {
    const w = await world();
    jar.store = w.B;
    const ids = hiddenStoreIds(await render(loans, w.admin));
    expect(ids).toContain(w.B);
    expect(ids).not.toContain(w.A);
  });
});

describe('T-771 S4: a one-store viewer gets their store, and a store held in the header but not openable here is refused', () => {
  it('cash-requests (a manager holds create_expense), the A-only manager with NO store cookie: Add is enabled, hidden storeId = A, no "Pick one store" sentence', async () => {
    const w = await world();
    const raw = await render(cashRequests, w.mgrA);
    expect(plain(raw)).not.toContain(SENTENCE);
    expect(disabledSubmits(raw)).toEqual([]);
    expect(hiddenStoreIds(raw)).toEqual([w.A]);
  });
  it('loans, a 2-store manager blocked at B, cookie = B (in the top bar, not openable on loans): the refusal naming B, no form', async () => {
    const w = await world();
    jar.store = w.B;
    const raw = await render(loans, w.mgrAB);
    expect(plain(raw)).toContain(`You can't open this page at ${w.nameB}.`);
    expect(plain(raw)).toContain('Pick another store in the top bar.');
    expect(hiddenStoreIds(raw)).toEqual([]);
    expect(raw).not.toContain('<form');
  });
  it('loans, an administrator holding A and B with cookie = A: the form works at A', async () => {
    const w = await world();
    jar.store = w.A;
    const raw = await render(loans, w.admin);
    expect(hiddenStoreIds(raw)).toEqual([w.A]);
    expect(disabledSubmits(raw)).toEqual([]);
  });
});

describe('T-771 S4: /documents/new never files a memo company-wide by default', () => {
  it('the top bar is on a store the issuer cannot issue at, and "The whole company" is not chosen: the refusal naming that store', async () => {
    const w = await world();
    jar.store = w.B;
    const raw = await render(documentsNew, w.mgrAB);
    expect(plain(raw)).toContain(`You can't open this page at ${w.nameB}.`);
    expect(raw).not.toContain('Fill it in');
  });
  it('the same issuer at A gets the page; the whole-company choice for an org-wide issuer is not refused', async () => {
    const w = await world();
    jar.store = w.A;
    expect(plain(await render(documentsNew, w.mgrAB))).not.toContain("You can't open this page");
    jar.store = w.B;
    expect(plain(await render(documentsNew, w.admin, { whole: '1' }))).not.toContain("You can't open this page");
  });
});

describe('T-771 S4: ?store= in the URL never moves a create form off the top-bar store', () => {
  it('cash-requests, cookie = A and ?store=B: the hidden storeId is A, never B', async () => {
    const w = await world();
    jar.store = w.A;
    const ids = hiddenStoreIds(await render(cashRequests, w.admin, { store: w.B }));
    expect(ids).toContain(w.A);
    expect(ids).not.toContain(w.B);
  });
});

describe('T-771 S4: "All stores" on an All-stores route disables Add', () => {
  it('loans, cookie all:<A>: Add is disabled and says why; no hidden storeId carries a store', async () => {
    const w = await world();
    jar.store = `all:${w.A}`;
    const raw = await render(loans, w.admin);
    expect(raw).toContain(SENTENCE);
    expect(disabledSubmits(raw).length, 'a disabled submit button').toBeGreaterThan(0);
    expect(hiddenStoreIds(raw).filter((v) => v !== '')).toEqual([]);
  });
  it('loans, cookie = A (one store): Add is enabled and the sentence is absent', async () => {
    const w = await world();
    jar.store = w.A;
    const raw = await render(loans, w.admin);
    expect(plain(raw)).not.toContain(SENTENCE);
    expect(disabledSubmits(raw)).toEqual([]);
  });
});

describe('T-771 S4: a forged storeId is still refused by the action (guard - green today, must stay green)', () => {
  const countAt = async (orgId: string, store: string) =>
    Number((await sql<{ n: string }[]>`select count(*)::text as n from cash_requests where org_id = ${orgId} and store_id = ${store}`)[0]!.n);
  const form = (w: World, storeId: string) => {
    const fd = new FormData();
    fd.set('storeId', storeId);
    fd.set('requestedFor', w.worker);
    fd.set('purpose', 'T-771 S4');
    fd.set('amount', '500.00');
    fd.set('on', '2026-01-10');
    return fd;
  };
  const submit = async (fd: FormData): Promise<string> => {
    const { createRequestAction } = await import('../../src/app/cash-requests/actions');
    try {
      await createRequestAction(fd);
    } catch (e) {
      return (e as { url?: string }).url ?? String(e);
    }
    return '';
  };

  it('control: the A-only manager creates a request at A', async () => {
    const w = await world();
    session.actor = w.mgrA;
    const before = await countAt(w.orgId, w.A);
    const to = await submit(form(w, w.A));
    expect(to).toMatch(/^\/cash-requests\/[^?]+/);
    expect(await countAt(w.orgId, w.A)).toBe(before + 1);
  });
  it('the A-only manager submitting storeId = B is refused and nothing is written at B', async () => {
    const w = await world();
    session.actor = w.mgrA;
    const before = await countAt(w.orgId, w.B);
    const to = await submit(form(w, w.B));
    expect(to).toMatch(/^\/cash-requests(\?|$)/); // back to the list with a flash, not on a new record
    expect(to).not.toMatch(/^\/cash-requests\/[^?]+/);
    expect(await countAt(w.orgId, w.B)).toBe(before);
  });
});
