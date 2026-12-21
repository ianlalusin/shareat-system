import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { plain, session, sql, uid } from './t435-fixture';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import type { Actor } from '@shareat/auth';

/**
 * T-771 S2 - the five settings screens with one row or card per store follow the top bar, on real Postgres.
 * Pages: /settings/face-clock, /settings/tablets, /settings/pos-link, /settings/social, /settings/ai-hub. Each is driven as a whole page.
 * One org of its own: stores A and B, a super administrator holding both, and a foreign org's store.
 *
 * Expected red today: each page lists every store whatever the top bar says, so with cookie = A the page still names B (the "only A" check fails),
 * and likewise "?store=B" still names A. The refusal check fails too: a store outside the viewer's scope is silently ignored.
 * Green today by design: the all-stores checks (every store was always listed) and the face-clock privacy notice.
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
// The old POS is never reached: its payment methods are "not answering".
vi.mock('@shareat/domain', async (orig) => {
  const real = await orig<typeof import('@shareat/domain')>();
  return {
    ...real,
    fetchPosV1PaymentMethods: async () => {
      throw new Error('POS is not answering');
    },
  };
});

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
  A: string;
  B: string;
  foreignStore: string;
  nameA: string;
  nameB: string;
  admin: Actor;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('t771s2').replace(/[^A-Za-z0-9]/g, '');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const nameA = `Aurora${code}A`;
  const nameB = `Borealis${code}B`;
  const store = async (o: string, name: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${o}, ${c}, ${name}) returning id`)[0]!.id;
  const A = await store(orgId, nameA, `A${Date.now() % 100000}`);
  const B = await store(orgId, nameB, `B${Date.now() % 100000}`);
  const [org2] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}b`}, ${`${code}b`}) returning id`;
  const foreignStore = await store(org2!.id, `Foreign${code}`, uid('FS'));
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Sam Superadmin') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, 'super_admin')`;
  for (const s of [A, B]) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
  const admin: Actor = { personId: p!.id, orgId };
  // A connected Facebook page per store (the secrets are placeholders: the page never reads them).
  for (const [s, n] of [[A, 'A'], [B, 'B']] as const) {
    await sql`insert into social_channels (org_id, store_id, platform, external_page_id, page_name, page_token_enc, app_secret_enc, verify_token_enc, created_by)
      values (${orgId}, ${s}, 'facebook', ${String(Date.now()) + (n === "A" ? "1" : "2")}, ${`Page${code}${n}`}, 'v1.placeholder.placeholder.placeholder', 'v1.placeholder.placeholder.placeholder', 'v1.placeholder.placeholder.placeholder', ${p!.id})`;
  }
  return { orgId, A, B, foreignStore, nameA, nameB, admin };
}

const REFUSAL = 'This store is not available to you.';

interface PageCase {
  route: string;
  load: () => Promise<{ default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> }>;
  /** What marks a store's row or card on the page (social also lists every store in its Connect form, which is not a row). */
  mark?: (storeName: string) => string;
}
const CASES: PageCase[] = [
  { route: '/settings/face-clock', load: () => import('../../src/app/settings/face-clock/page') as never },
  { route: '/settings/tablets', load: () => import('../../src/app/settings/tablets/page') as never },
  { route: '/settings/pos-link', load: () => import('../../src/app/settings/pos-link/page') as never },
  { route: '/settings/social', mark: (n) => `Answers for ${n}`, load: () => import('../../src/app/settings/social/page') as never },
  { route: '/settings/ai-hub', load: () => import('../../src/app/settings/ai-hub/page') as never },
];

async function render(c: PageCase, who: Actor, search: Record<string, string> = {}): Promise<string> {
  const mod = await c.load();
  session.actor = who;
  const out = await mod.default({ searchParams: Promise.resolve(search) });
  return plain(renderToStaticMarkup((await resolveAsyncTree(out as never)) as never));
}

describe.each(CASES)('$route follows the top bar', (c) => {
  const m = (n: string) => (c.mark ? c.mark(n) : n);
  it('cookie = A: only store A (never B)', async () => {
    const w = await world();
    jar.store = w.A;
    const page = await render(c, w.admin);
    expect(page).toContain(m(w.nameA));
    expect(page).not.toContain(m(w.nameB));
  });

  it('cookie all:A: a row for A and for B', async () => {
    const w = await world();
    jar.store = `all:${w.A}`;
    const page = await render(c, w.admin);
    expect(page).toContain(m(w.nameA));
    expect(page).toContain(m(w.nameB));
  });

  it('?store=B wins over cookie = A: only B', async () => {
    const w = await world();
    jar.store = w.A;
    const page = await render(c, w.admin, { store: w.B });
    expect(page).toContain(m(w.nameB));
    expect(page).not.toContain(m(w.nameA));
  });

  it('?store=all shows every store the viewer holds even with cookie = A', async () => {
    const w = await world();
    jar.store = w.A;
    const page = await render(c, w.admin, { store: 'all' });
    expect(page).toContain(m(w.nameA));
    expect(page).toContain(m(w.nameB));
  });

  it('a store the viewer does not hold is the one-sentence refusal, never a quiet fallback', async () => {
    const w = await world();
    jar.store = `all:${w.A}`;
    const page = await render(c, w.admin, { store: w.foreignStore });
    expect(page).toContain(REFUSAL);
    expect(page).not.toContain(m(w.nameA));
    expect(page).not.toContain(m(w.nameB));
  });
});

describe('/settings/face-clock keeps its org-wide pieces', () => {
  it('cookie = A: the privacy notice and camera-trial sections still render (not per store), and only A is named', async () => {
    const w = await world();
    jar.store = w.A;
    const page = await render(CASES[0]!, w.admin);
    expect(page).toContain('Privacy notice');
    expect(page).toContain('Camera trial, week by week');
    expect(page).toContain(w.nameA);
    expect(page).not.toContain(w.nameB);
  });
});

describe('/settings/ai-hub keeps its org-wide pieces', () => {
  it('cookie = A: spend, providers and caps still render; only the Stores list narrows', async () => {
    const w = await world();
    jar.store = w.A;
    const page = await render(CASES[4]!, w.admin);
    for (const text of ['This month', 'Providers and keys', 'Spending cap and limits']) expect(page).toContain(text);
    expect(page).toContain(w.nameA);
    expect(page).not.toContain(w.nameB);
  });
});

describe('All stores lists only the stores the viewer holds', () => {
  it('/settings/face-clock: a manager holding the route word at A only, cookie all:A, sees A and never B', async () => {
    const w = await world();
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'Mara Managera') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, 'manager')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${w.A})`;
    jar.store = `all:${w.A}`;
    const page = await render(CASES[0]!, { personId: p!.id, orgId: w.orgId });
    expect(page).toContain(w.nameA);
    expect(page).not.toContain(w.nameB);
  });
});
