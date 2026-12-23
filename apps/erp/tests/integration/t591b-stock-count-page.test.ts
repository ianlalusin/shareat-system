import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * T-591 B / T-783 - /opening-balances/stock-count: every item listed with its boxes; once the books are open, figures and no boxes.
 */
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => ({ ...(await import('../helpers/flash-jar-core')).nextNavigationMock(), useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

import { fixture, plain, sql } from './t389-s4-common';
import { type Fixture } from './t389-s2-common';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';

const page = async () => (await import('../../src/app/opening-balances/stock-count/page')).default as never;

async function ctxOf(hint: string) {
  const f: Fixture = await fixture(`b591-${hint}`, { chart: true });
  const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
  const [room] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${f.orgId}, ${f.storeId}, 'KIT', 'Kitchen', ${lt!.id}, 'operating', true, ${f.admin.personId}) returning id`;
  const mk = async (name: string) =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, ${name}, 'raw_material', 'kg', ${f.admin.personId}) returning id`)[0]!.id;
  const [pork, rice] = [await mk('Pork Belly'), await mk('Rice Jasmine')];
  await mk('Chicken Thigh');
  await mk('Squid');
  const put = (item: string, qty: string, cost: string) =>
    sql`insert into opening_counts (org_id, store_id, location_id, item_id, quantity, unit_cost, cost_source, counted_by)
        values (${f.orgId}, ${f.storeId}, ${room!.id}, ${item}, ${qty}, ${cost}, 'typed', ${f.admin.personId})`;
  await put(pork, '7.000', '10.0000');
  await put(rice, '0.000', '12.5000');
  return { f, storeId: f.storeId };
}
type Ctx = Awaited<ReturnType<typeof ctxOf>>;

async function openTheBooks(ctx: Ctx): Promise<void> {
  const o = ctx.f.orgId;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${o}, '2026-11-01', '2026-11-30', 'open')`;
  const [per] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${o}`;
  const acct = async (code: string) => (await sql<{ id: string }[]>`select id from accounts where org_id = ${o} and code = ${code}`)[0]!.id;
  const cash = await acct('1110');
  const bank = await acct('1115');
  await sql.begin(async (tx) => {
    const [e] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${o}, '2026-11-01', ${per!.id}, 'opening_balance', uuidv7(), 'draft') returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, debit, credit)
      values (${e!.id}, 1, ${cash}, 1, 0), (${e!.id}, 2, ${bank}, 0, 1)`;
    await tx`update journal_entries set status = 'posted', posted_at = now() where id = ${e!.id}`;
  });
}

async function render(ctx: Ctx): Promise<string> {
  h.actor = ctx.f.admin;
  const Page = (await page()) as (p: unknown) => Promise<unknown>;
  const el = await Page({ params: Promise.resolve({}), searchParams: Promise.resolve({ store: ctx.storeId }) });
  return renderToStaticMarkup(el as never);
}

/** name -> the values of its boxes, in the order the page draws the rows. */
function boxes(html: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of html.matchAll(/<li data-count-row="[^"]*"[^>]*>([\s\S]*?)<\/li>/g)) {
    const name = /data-count-name[^>]*>([^<]*)</.exec(m[1]!)![1]!;
    out.set(name, [...m[1]!.matchAll(/<input[^>]*data-count-box[^>]*>/g)].map((i) => /value="([^"]*)"/.exec(i[0])![1]!));
  }
  return out;
}

describe('T-783 - the opening count list', () => {
  it('lists every item by name with two boxes each, blank = not counted and a typed 0 stays 0; no per-row Save or Edit', async () => {
    const ctx = await ctxOf('all');
    const html = await render(ctx);
    expect([...boxes(html).entries()]).toEqual([
      ['Chicken Thigh', ['', '']],
      ['Pork Belly', ['7.000', '10.0000']],
      ['Rice Jasmine', ['0.000', '12.5000']],
      ['Squid', ['', '']],
    ]);
    expect(plain(html)).toMatch(/Counted 2 of 4/);
    expect(plain(html)).toContain('Save all');
    expect(html).not.toMatch(/>(Edit|Save)</);
    expect(html).toContain('aria-label="Cost per kg of Chicken Thigh"');
  });

  it('after the books are opened: figures, no box, no Save all, and the date is said', async () => {
    const ctx = await ctxOf('readonly');
    await openTheBooks(ctx);
    const html = await render(ctx);
    expect(html).not.toContain('data-count-box');
    const text = plain(html);
    expect(text).toContain('The books were opened on November 1, 2026.');
    expect(text).toContain('These counts are read-only.');
    expect(text).not.toContain('Save all');
    expect(text).toMatch(/Pork Belly kg 7\.000 10\.0000 ₱70\.00/);
    expect(text).toMatch(/Squid kg Not counted —/);
  });
});
