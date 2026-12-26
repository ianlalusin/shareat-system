import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { renderToStaticMarkup } from 'react-dom/server';

/**
 * T-785 WO-31 (DEF-1104): the Supplier returns page asks which room the goods leave from. Each return here is sent with exactly the fields the rendered page offers.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../../../../tests/helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({ requireActor: vi.fn(async () => h.actor) }));
vi.mock('../../src/lib/page-access', () => ({
  requirePageAccess: async () => ({ actor: h.actor, refusal: null }),
  StoreNotAvailable: () => null,
  StoreNotOpenableHere: () => null,
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children }: { children: unknown }) => children,
}));

import { closeDb } from '@shareat/db';
import { recordGoodsPurchase } from '@shareat/domain';
import { captureRedirect, outcomeOf, resetJar } from '../../../../tests/helpers/flash-jar';
import { actorOf, asOrg, uid } from '../../../../packages/domain/tests/integration/_fixtures/t475-ap';
import { t785Fixture, TODAY } from '../../../../packages/domain/tests/integration/_fixtures/t785';
import { quantity } from '../../../../packages/domain/src/stock/quantity';
import { moveNow } from '../../../../packages/domain/src/stock/transfer-mover';
import { recordReturnAction } from '../../src/app/inventory/returns/actions';
import ReturnsPage from '../../src/app/inventory/returns/page';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** One delivery line of Pork, saved as a purchase saves it (no room), still in Receiving. */
async function world(hint: string, received = '10') {
  const f = await t785Fixture(sql, hint);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const dryId = await f.room(f.storeId, 'Dry store', 'normal', 'storage', false);
  await asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY, proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: received, purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
    }),
  );
  const move = (toLocationId: string, qty: string) =>
    asOrg(f.orgId, (tx) =>
      moveNow(tx, { orgId: f.orgId, storeId: f.storeId, fromLocationId: f.receivingId, toLocationId, lines: [{ itemId: f.porkId, quantity: quantity(qty) }], actor: { personId: f.adminId }, now: new Date() }),
    );
  /** On hand of Pork by room id. */
  const stock = async () =>
    Object.fromEntries(
      (await sql<{ r: string; q: string }[]>`
        select location_id as r, sum(quantity)::float8::text as q from stock_movements where org_id = ${f.orgId} and item_id = ${f.porkId}
        group by location_id having sum(quantity) <> 0`).map((x) => [x.r, x.q]),
    );
  const returns = async () => Number((await sql<{ n: number }[]>`select count(*)::int as n from supplier_returns where org_id = ${f.orgId}`)[0]!.n);
  return { ...f, dryId, move, stock, returns };
}
type World = Awaited<ReturnType<typeof world>>;

async function render(f: World, actor = f.admin): Promise<string> {
  h.actor = actor;
  resetJar();
  return renderToStaticMarkup((await ReturnsPage({ searchParams: Promise.resolve({ store: f.storeId }) })) as never);
}

/** The Return dialog's form: its hidden fields, and the Room choice. */
function dialog(html: string) {
  const form = [...html.matchAll(/<form[^>]*>.*?<\/form>/gs)].map((m) => m[0]).find((m) => m.includes('name="deliveryLineId"'));
  if (!form) throw new Error('the page offers no Return form');
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const hidden = Object.fromEntries(
    [...form.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => [attr(m[0], 'name')!, attr(m[0], 'value') ?? '']),
  );
  const select = /<select[^>]*name="locationId"[^>]*>(.*?)<\/select>/s.exec(form)?.[1];
  const options = [...(select ?? '').matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map((m) => ({
    value: attr(m[1]!, 'value') ?? '',
    name: m[2]!,
    selected: /\sselected(=|\s|$)/.test(m[1]!),
  }));
  return { hidden, select, rooms: options.filter((o) => o.value !== ''), chosen: options.find((o) => o.selected)?.value ?? '' };
}

async function submit(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  resetJar();
  return outcomeOf(await captureRedirect(() => recordReturnAction(fd))).flash;
}
const send = (d: ReturnType<typeof dialog>, over: Record<string, string> = {}) =>
  submit({ ...d.hidden, locationId: d.chosen, quantity: '3', reason: 'Spoiled', ...over });

describe('the Room choice', () => {
  it('a line with no room, its item in one room: that room is chosen, and the return goes out of it', async () => {
    const f = await world('wo31one');
    await f.move(f.kitchenId, '10');
    const d = dialog(await render(f));
    expect(d.rooms.map((r) => r.name)).toEqual(['Kitchen']);
    expect(d.chosen).toBe(f.kitchenId);
    expect(d.hidden).not.toHaveProperty('locationId');
    expect((await send(d)).error).toBeUndefined();
    expect(await f.stock()).toEqual({ [f.kitchenId]: '7' });
  });

  it('in two rooms: names only, nothing chosen, and the goods leave the picked one', async () => {
    const f = await world('wo31two');
    await f.move(f.kitchenId, '6');
    await f.move(f.dryId, '4');
    const d = dialog(await render(f));
    expect(d.rooms.map((r) => r.name).sort()).toEqual(['Dry store', 'Kitchen']);
    expect(d.chosen).toBe('');
    expect(d.select).not.toMatch(/\d\s*(kg|<)/);
    expect((await send(d, { locationId: f.dryId })).error).toBeUndefined();
    expect(await f.stock()).toEqual({ [f.kitchenId]: '6', [f.dryId]: '1' });
  });

  it("the line's own room is chosen first", async () => {
    const f = await world('wo31own');
    await f.move(f.kitchenId, '6');
    await f.move(f.dryId, '4');
    await sql`update delivery_lines set location_id = ${f.dryId} where item_id = ${f.porkId}`;
    expect(dialog(await render(f)).chosen).toBe(f.dryId);
  });

  it('Receiving is offered to a manager while the goods are there, and they go back from it', async () => {
    const f = await world('wo31recv');
    const d = dialog(await render(f));
    expect(d.rooms.map((r) => r.name)).toEqual(['Receiving']);
    expect((await send(d)).error).toBeUndefined();
    expect(await f.stock()).toEqual({ [f.receivingId]: '7' });
  });

  it('a blank room is refused with the sentence', async () => {
    const f = await world('wo31blank');
    await f.move(f.kitchenId, '6');
    await f.move(f.dryId, '4');
    expect((await send(dialog(await render(f)))).error).toBe('Choose the room the goods leave from.');
    expect(await f.returns()).toBe(0);
  });

  it('a room of another store is refused', async () => {
    const [f, other] = [await world('wo31store'), await world('wo31other')];
    await f.move(f.kitchenId, '10');
    const flash = await send(dialog(await render(f)), { locationId: other.kitchenId });
    expect(flash.error).toContain('does not belong to store');
    expect(flash.ok).toBeUndefined();
    expect(await f.returns()).toBe(0);
  });
});

describe('lines that cannot be returned', () => {
  it('its item in no room: "None in stock", and no Return button at all', async () => {
    const f = await world('wo31none');
    await f.use(f.porkId, '10');
    const html = await render(f);
    expect(html).toContain('None in stock');
    expect(html).not.toContain('name="deliveryLineId"');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Return/s);
  });

  it('a waiting line still shows no button, and its amount appears nowhere', async () => {
    const f = await world('wo31wait', '7319.125');
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Clerk')}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, 'record_supplier_return', ${f.adminId}, 'grant')`;
    const html = await render(f, actorOf(f.orgId, p!.id));
    expect(html).toContain('Waiting');
    expect(html).not.toContain('name="deliveryLineId"');
    expect(html).not.toContain('None in stock');
    expect(html).not.toMatch(/7,?319/);
  });
});
