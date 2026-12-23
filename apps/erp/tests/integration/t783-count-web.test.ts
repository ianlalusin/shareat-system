import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * T-783 - /inventory/counts/[id] and its printed sheet: one list, the same items in the same order, blind on paper.
 */
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => ({ ...(await import('../helpers/flash-jar-core')).nextNavigationMock(), useRouter: () => ({ refresh: () => {} }) }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

import { asOrg, fixture, plain, sql } from './t389-s4-common';
import { openCountSession, recordCount } from '@shareat/domain';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';

async function ctxOf(hint: string) {
  const f = await fixture(`t783-${hint}`);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
  const [room] = await sql<{ id: string }[]>`
    insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
    values (${f.orgId}, ${f.storeId}, 'KIT', 'Kitchen', ${lt!.id}, 'operating', true, ${f.admin.personId}) returning id`;
  const mk = async (name: string, status = 'active', kind = 'raw_material') =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, status, created_by)
      values (${f.orgId}, ${testItemCode()}, ${name}, ${kind}, ${kind === 'service' ? 'pcs' : 'kg'}, ${status}, ${f.admin.personId}) returning id`)[0]!.id;
  const pork = await mk('Pork Belly');
  await mk('Never Moved');
  await mk('Retired Empty', 'inactive');
  const retired = await mk('Retired Stocked', 'inactive');
  await mk('Store Rent', 'active', 'service');
  await sql`
    insert into stock_movements (org_id, store_id, location_id, item_id, moved_at, quantity, kind, source_type, source_id, created_by)
    values (${f.orgId}, ${f.storeId}, ${room!.id}, ${retired}, now(), 4, 'opening', 'opening_count', uuidv7(), ${f.admin.personId})`;
  const opened = await asOrg(f.orgId, (tx) => openCountSession(tx, f.admin, { storeId: f.storeId, locationIds: [room!.id], countedOn: '2026-08-20' }));
  if (!opened.ok) throw new Error(opened.reason);
  await asOrg(f.orgId, (tx) => recordCount(tx, f.admin, { sessionId: opened.sessionId, itemId: pork, locationId: room!.id, countedQuantity: '987.654' }));
  return { f, sessionId: opened.sessionId };
}
type Ctx = Awaited<ReturnType<typeof ctxOf>>;

async function open(ctx: Ctx, path: 'page' | 'sheet/page'): Promise<string> {
  h.actor = ctx.f.admin;
  const mod = path === 'page' ? await import('../../src/app/inventory/counts/[id]/page') : await import('../../src/app/inventory/counts/[id]/sheet/page');
  const Page = mod.default as unknown as (p: unknown) => Promise<unknown>;
  return renderToStaticMarkup((await Page({ params: Promise.resolve({ id: ctx.sessionId }), searchParams: Promise.resolve({}) })) as never);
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

describe('T-783 - the everyday count', () => {
  it('lists every active stocked item plus what the books still show, no service, no Add item, and a Print button', async () => {
    const ctx = await ctxOf('list');
    const html = await open(ctx, 'page');
    expect([...boxes(html).keys()]).toEqual(['Never Moved', 'Pork Belly', 'Retired Stocked']);
    expect(boxes(html).get('Pork Belly')).toEqual(['987.654']);
    const text = plain(html);
    expect(text).toContain('Books 4.000');
    expect(text).not.toMatch(/Add item|Review|Commit /);
    expect(text).toContain('Save all');
    expect(html).toContain(`href="/inventory/counts/${ctx.sessionId}/sheet"`);
  });

  it('the paper has the same items in the same order as the screen, no quantity, and its own Print button', async () => {
    const ctx = await ctxOf('paper');
    const screen = [...boxes(await open(ctx, 'page')).keys()];
    const html = await open(ctx, 'sheet/page');
    expect([...html.matchAll(/class="item-name">([^<]*)</g)].map((m) => m[1])).toEqual(screen);
    expect(html).not.toContain('987.654');
    expect(html).not.toContain('4.000');
    const text = plain(html);
    expect(text).toContain('August 20, 2026');
    expect(text).toContain('Kitchen (KIT)');
    expect(text).toContain('Page 1 of 1');
    expect(text).toContain('Print');
  });

  it("✗ a manager of another store gets neither the count nor its paper", async () => {
    const ctx = await ctxOf('other');
    await sql`update person_roles set role = 'manager' where person_id = ${ctx.f.admin.personId}`;
    await sql`delete from person_store_scope where person_id = ${ctx.f.admin.personId}`;
    for (const path of ['page', 'sheet/page'] as const) {
      const out = await open(ctx, path).then((html) => html, () => 'refused');
      expect(out, path).not.toContain('Pork Belly');
    }
  });
});
