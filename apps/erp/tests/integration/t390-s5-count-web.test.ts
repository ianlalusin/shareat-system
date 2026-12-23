import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * T-390 S5 / T-783 - /opening-balances/stock-count with a room per count. DEF-630: a room's box holds THAT ROOM's figure, never
 * the store total, and saving it writes that room only.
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
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';

const page = async () => (await import('../../src/app/opening-balances/stock-count/page')).default as never;
const actions = () => import('../../src/app/opening-balances/actions');

async function countCtx(hint: string) {
  const f = await fixture(`cc5-${hint}`);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, 'STK', 'Stockroom') returning id`;
  const mkRoom = async (code: string, name: string, isDefault: boolean) =>
    (await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, role, is_default, created_by)
      values (${f.orgId}, ${f.storeId}, ${code}, ${name}, ${lt!.id}, 'operating', ${isDefault}, ${f.admin.personId}) returning id`)[0]!.id;
  const kit = await mkRoom('KIT', 'Kitchen', true);
  const frz = await mkRoom('FRZ', 'Freezer', false);
  const mkItem = async (name: string) =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by)
      values (${f.orgId}, ${testItemCode()}, ${name}, 'raw_material', 'kg', ${f.admin.personId}) returning id`)[0]!.id;
  const put = (item: string, room: string, qty: string, cost: string) =>
    sql`insert into opening_counts (org_id, store_id, location_id, item_id, quantity, unit_cost, cost_source, counted_by)
        values (${f.orgId}, ${f.storeId}, ${room}, ${item}, ${qty}, ${cost}, 'typed', ${f.admin.personId})`;
  const itemA = await mkItem('Pork Belly');
  const itemB = await mkItem('Chicken Thigh');
  await put(itemA, kit, '7.000', '10.0000');
  await put(itemA, frz, '6.000', '10.0000');
  await put(itemB, kit, '8.000', '20.0000');
  return { f, storeId: f.storeId, kit, frz, itemA, itemB };
}
type Ctx = Awaited<ReturnType<typeof countCtx>>;

async function render(ctx: Ctx, params: Record<string, string> = {}): Promise<string> {
  h.actor = ctx.f.admin;
  const Page = (await page()) as (p: unknown) => Promise<unknown>;
  const el = await Page({ params: Promise.resolve({}), searchParams: Promise.resolve({ store: ctx.storeId, ...params }) });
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

const save = async (ctx: Ctx, over: { locationId: string; itemId: string; quantity: string; unitCost?: string; costChanged?: boolean }) => {
  h.actor = ctx.f.admin;
  return (await actions()).saveOpeningBoxAction({ storeId: ctx.storeId, unitCost: '', costChanged: false, ...over });
};

describe('DEF-630 - a room box is never the two-room total', () => {
  it('Kitchen shows 7, Freezer shows 6, no view holds 13 in a box; no room = the default room', async () => {
    const ctx = await countCtx('views');
    const kit = boxes(await render(ctx, { room: ctx.kit }));
    const frz = boxes(await render(ctx, { room: ctx.frz }));
    expect(kit.get('Pork Belly')).toEqual(['7.000', '10.0000']);
    expect(frz.get('Pork Belly')).toEqual(['6.000', '10.0000']);
    expect(boxes(await render(ctx)).get('Pork Belly')).toEqual(['7.000', '10.0000']);
    expect(plain(await render(ctx, { room: ctx.frz }))).toContain('All rooms 13.000 (Kitchen 7.000, Freezer 6.000)');
  });

  it('saving the Freezer box writes the Freezer only', async () => {
    const ctx = await countCtx('e2e');
    expect((await save(ctx, { locationId: ctx.frz, itemId: ctx.itemA, quantity: '2' })).ok).toBe(true);
    const got = await sql<{ location_id: string; quantity: string }[]>`
      select location_id, quantity::text from opening_counts where org_id = ${ctx.f.orgId} and item_id = ${ctx.itemA}`;
    const by = Object.fromEntries(got.map((r) => [r.location_id, Number(r.quantity)]));
    expect(by).toEqual({ [ctx.frz]: 2, [ctx.kit]: 7 });
  });

  it('a refusal answers in words and writes nothing', async () => {
    const ctx = await countCtx('refuse');
    const answer = await save(ctx, { locationId: ctx.frz, itemId: ctx.itemA, quantity: '-3', unitCost: '12.5', costChanged: true });
    expect(answer.ok).toBe(false);
    expect(answer.reason).toMatch(/cannot be negative/i);
    expect(boxes(await render(ctx, { room: ctx.frz })).get('Pork Belly')).toEqual(['6.000', '10.0000']);
  });

  it('every active room is a tab; "Counted X of Y" is per room; the Print button goes to this room sheet', async () => {
    const ctx = await countCtx('selector');
    const html = await render(ctx, { room: ctx.frz });
    expect(html).toContain(`room=${ctx.kit}`);
    expect(html).toContain(`room=${ctx.frz}`);
    expect(plain(html)).toMatch(/Counted 1 of 2/);
    expect(plain(await render(ctx, { room: ctx.kit }))).toMatch(/Counted 2 of 2/);
    expect(html).toContain(`href="/opening-balances/stock-count/sheet?store=${ctx.storeId}&amp;room=${ctx.frz}"`);
  });

  it('locked: the boxes are read-only, the page says who and when, Unlock and no Save all', async () => {
    const ctx = await countCtx('locked');
    h.actor = ctx.f.admin;
    expect((await (await actions()).lockOpeningCountAction(ctx.storeId, [])).ok).toBe(true);
    const html = await render(ctx);
    expect(plain(html)).toMatch(/Locked by .+ on /);
    expect(plain(html)).toContain('Unlock');
    expect(plain(html)).not.toContain('Save all');
    for (const input of html.match(/<input[^>]*data-count-box[^>]*>/g)!) expect(input).toContain('readonly=""');
    expect((await save(ctx, { locationId: ctx.kit, itemId: ctx.itemA, quantity: '1' })).reason).toMatch(/locked this count/);
  });
});
