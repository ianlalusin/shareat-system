import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { plain, session, sql, uid } from './t435-fixture';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import { toBusinessDate } from '@shareat/core/datetime';
import type { Actor } from '@shareat/auth';

/**
 * T-771 S3 - report and list filters follow the top bar, on real Postgres. One org: stores A and B.
 *   admin    - org-wide administrator holding A and B.
 *   manager  - manager scoped to A and B but blocked from view_financial_reports at B (the top bar offers B; the report cannot open there).
 *   mgrA     - manager scoped to A only (the top bar offers only A).
 *   adminA   - administrator whose scope rows cover A only (the top bar offers A and B because the role is org-wide; /menu lists only A).
 *
 * Expected red today:
 *  - sales-days: the page reads the store from ?store= only, so with cookie = B it still lists A's day (and the select lists both stores).
 *  - sales-rollup: it follows the cookie already, but still renders the in-page store select (names both stores): "no store select" fails.
 *  - manager at B: followTopBar either throws a denial (B is in the scope rows) or shows A, instead of the S1 refusal.
 *  - menu: with cookie = B (not in /menu's list) it falls back to stores[0] and shows A instead of the refusal.
 *  - stock-count sheet: it ignores the cookie and shows stores[0].
 * Green by design: the all-stores check, and mgrA with cookie = B (the top bar itself shows A there, so A is honest).
 * Pages NOT driven here (the census test t771-s3-no-store-filters covers them): reports expense-items, dual-run, pos-data, pos-reconciliation,
 * journal-lines, sales-days/receipts, fixed-assets, documents, payroll/statutory-payments, channel-settlements/review, statutory-discounts,
 * the dashboard RangeForm and the report filter components - each needs its own ledger / POS / document fixtures and shares the same two helpers.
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

interface World {
  A: string;
  B: string;
  nameA: string;
  nameB: string;
  codeA: string;
  codeB: string;
  dayA: string;
  dayB: string;
  admin: Actor;
  manager: Actor;
  mgrA: Actor;
  adminA: Actor;
}
let cached: Promise<World> | null = null;
const world = () => (cached ??= build());

async function build(): Promise<World> {
  const code = uid('t771s3').replace(/[^A-Za-z0-9]/g, '');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const nameA = `Aurora${code}A`;
  const nameB = `Borealis${code}B`;
  const codeA = `QA${code.slice(-8)}`;
  const codeB = `QB${code.slice(-8)}`;
  const mkStore = async (name: string, c: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${c}, ${name}) returning id`)[0]!.id;
  const A = await mkStore(nameA, codeA);
  const B = await mkStore(nameB, codeB);
  const person = async (name: string, role: string, stores: string[]): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    for (const s of stores) await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${s})`;
    return { personId: p!.id, orgId };
  };
  const admin = await person('Ada Admin', 'admin', [A, B]);
  const manager = await person('Mona Manager', 'manager', [A, B]);
  const mgrA = await person('Mia Manager', 'manager', [A]);
  const adminA = await person('Abe Adminscoped', 'admin', [A]);
  await sql`insert into person_capability_blocks (org_id, person_id, capability, store_id, reason, blocked_by)
    values (${orgId}, ${manager.personId}, 'view_financial_reports', ${B}, 'T-771 S3 test', ${admin.personId})`;
  // One open sales day per store, on distinct days of this month (A older, so the "oldest unverified" banner names A's whenever A is in view).
  const month = toBusinessDate().slice(0, 7);
  const dayA = `${month}-01`;
  const dayB = `${month}-02`;
  for (const [s, d] of [[A, dayA], [B, dayB]] as const) {
    await sql`insert into sales_days (org_id, store_id, business_date, total_sales, unli_sales, ala_carte_sales, cash_collected, created_by)
      values (${orgId}, ${s}, ${d}, 1000, 600, 400, 1000, ${admin.personId})`;
  }
  return { A, B, nameA, nameB, codeA, codeB, dayA, dayB, admin, manager, mgrA, adminA };
}

type Page = { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown> };
async function render(load: () => Promise<unknown>, who: Actor, search: Record<string, string> = {}): Promise<{ raw: string; text: string }> {
  const mod = (await load()) as Page;
  session.actor = who;
  const out = await mod.default({ searchParams: Promise.resolve(search) });
  const raw = renderToStaticMarkup((await resolveAsyncTree(out as never)) as never);
  return { raw, text: plain(raw) };
}
const salesDays = () => import('../../src/app/sales-days/page');
const rollup = () => import('../../src/app/reports/sales-rollup/page');
const menu = () => import('../../src/app/menu/page');
const sheet = () => import('../../src/app/opening-balances/stock-count/sheet/page');
const longDate = async (d: string) => {
  const { formatBusinessDayLong, parseBusinessDate } = await import('@shareat/core/datetime');
  return formatBusinessDayLong(parseBusinessDate(d));
};

describe('/sales-days follows the top bar', () => {
  it("cookie = B: only B's day, no store select", async () => {
    const w = await world();
    jar.store = w.B;
    const { raw, text } = await render(salesDays, w.admin);
    expect(text).toContain(await longDate(w.dayB));
    expect(text).not.toContain(await longDate(w.dayA));
    expect(raw).not.toMatch(/<select[^>]*name="store"/);
  });
  it("cookie = B, ?store=A: only A's day (the URL overrides for one load)", async () => {
    const w = await world();
    jar.store = w.B;
    const { text } = await render(salesDays, w.admin, { store: w.A });
    expect(text).toContain(await longDate(w.dayA));
    expect(text).not.toContain(await longDate(w.dayB));
  });
  it('cookie all:A: both days (green: All stores was always the default)', async () => {
    const w = await world();
    jar.store = `all:${w.A}`;
    const { text } = await render(salesDays, w.admin);
    expect(text).toContain(await longDate(w.dayA));
    expect(text).toContain(await longDate(w.dayB));
  });
  it('the New sales day link carries the top-bar store', async () => {
    const w = await world();
    jar.store = w.B;
    const { raw } = await render(salesDays, w.admin);
    expect(raw).toContain(`/sales-days/new?store=${w.B}`);
  });
});

describe('/reports/sales-rollup (reportScope followTopBar) follows the top bar', () => {
  it('cookie = B: names B, never A, renders no store select, and its CSV link carries B', async () => {
    const w = await world();
    jar.store = w.B;
    const { raw, text } = await render(rollup, w.admin);
    expect(text).toContain(`${w.nameB} (${w.codeB})`);
    expect(text).not.toContain(w.nameA);
    expect(raw).not.toMatch(/<select[^>]*name="store"/);
    expect(raw).toContain(`/reports/sales-rollup/export?store=${w.B}`);
  });
  it('cookie = B, ?store=A: A wins for one load', async () => {
    const w = await world();
    jar.store = w.B;
    const { text, raw } = await render(rollup, w.admin, { store: w.A });
    expect(text).toContain(`${w.nameA} (${w.codeA})`);
    expect(text).not.toContain(w.nameB);
    expect(raw).toContain(`/reports/sales-rollup/export?store=${w.A}`);
  });
  it('the filter form keeps its date and grouping fields', async () => {
    const w = await world();
    jar.store = w.B;
    const { raw } = await render(rollup, w.admin);
    for (const field of ['name="from"', 'name="to"', 'name="groupBy"']) expect(raw).toContain(field);
  });
  it('cookie all:A for an org-wide admin: All stores and no store in the CSV link (green)', async () => {
    const w = await world();
    jar.store = `all:${w.A}`;
    const { raw, text } = await render(rollup, w.admin);
    expect(text).toContain('All stores');
    expect(raw).not.toContain('export?store=');
  });
});

describe('reports/lib followTopBar never shows a store other than the top bar (S1 audit)', () => {
  it("a manager blocked from the report at B, cookie = B: the refusal naming B, not A's figures", async () => {
    const w = await world();
    jar.store = w.B;
    const { text } = await render(rollup, w.manager);
    expect(text).toContain(`You can't open this page at ${w.nameB}.`);
    expect(text).toContain('Pick another store in the top bar.');
    expect(text).not.toContain(`${w.nameA} (${w.codeA})`);
  });
  it("the same manager with cookie = A: A's report", async () => {
    const w = await world();
    jar.store = w.A;
    const { text } = await render(rollup, w.manager);
    expect(text).toContain(`${w.nameA} (${w.codeA})`);
  });
  it('a manager scoped to A only with a stale cookie = B: the top bar itself shows A, so A (green)', async () => {
    const w = await world();
    jar.store = w.B;
    const { text } = await render(rollup, w.mgrA);
    expect(text).toContain(`${w.nameA} (${w.codeA})`);
    expect(text).not.toContain(w.nameB);
  });
});

describe('menu page: the top-bar store or the refusal, never stores[0]', () => {
  it('an administrator whose scope rows cover A only, cookie = B: refusal naming B, no menu for A', async () => {
    const w = await world();
    jar.store = w.B;
    const { text } = await render(menu, w.adminA);
    expect(text).toContain(`You can't open this page at ${w.nameB}.`);
    expect(text).not.toContain(w.nameA);
  });
});

describe('stock-count sheet: the top-bar store, not stores[0]', () => {
  it('cookie = B: the sheet is for B (its back link carries B)', async () => {
    const w = await world();
    jar.store = w.B;
    const { raw } = await render(sheet, w.admin);
    expect(raw).toContain(`stock-count?store=${w.B}`);
    expect(raw).not.toContain(`stock-count?store=${w.A}`);
  });
  it('?store=A wins over cookie = B', async () => {
    const w = await world();
    jar.store = w.B;
    const { raw } = await render(sheet, w.admin, { store: w.A });
    expect(raw).toContain(`stock-count?store=${w.A}`);
  });
});
