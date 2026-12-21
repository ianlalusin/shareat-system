import { afterAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';

/**
 * T-696 S3 - "Items at this store" (/items/at-store), against real PostgreSQL: the rows the page reads, the server action the ticks call
 * (session mocked to a real actor; the gates are the domain's), the readers a tick must reach (the delivery picker, a trade order line) and the page's own gate.
 * Every test names the mutant it kills (C:/shareat/t696-mut3.mjs).
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/items/at-store', useSearchParams: () => new URLSearchParams() }));
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string }, topBar: undefined as string | undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'shareat_store' && h.topBar ? { name, value: h.topBar } : undefined) }) }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ title, children }: { title?: string; children: unknown }) => createElement('main', null, createElement('h1', null, title), children as never),
}));

import { closeDb } from '@shareat/db';
import { createCustomer, createDaypart, createTradeOrder, switchVariantOn } from '@shareat/domain';
import { asOrg, attempt, cast, ensureRoute, rawItem, sql, uid, type Cast } from '../../../../packages/domain/tests/integration/_fixtures/t401-s2-menu';

import { setItemTickAction, type TickActionResult } from '../../src/app/items/at-store/actions';
import { loadItemsAtStore } from '../../src/app/items/at-store/lib';
import ItemsAtStorePage from '../../src/app/items/at-store/page';
import { deliveryFormData } from '../../src/app/inventory/deliveries/lib';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

type Who = { personId: string; orgId: string };
type Show = 'all' | 'bought' | 'retail' | 'wholesale' | 'changed';
type Status = 'active' | 'inactive' | 'all';

const code = () => `${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'A')}-${String(1 + Math.floor(Math.random() * 998)).padStart(3, '0')}`;
async function stockItem(c: Cast, o: { retail?: boolean; wholesale?: boolean; purchasable?: boolean; kind?: string; status?: string; name?: string } = {}) {
  const kind = o.kind ?? 'raw_material';
  const [r] = await sql<{ id: string; name: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, sellable_retail, sellable_wholesale, is_purchasable, status)
    values (${c.orgId}, ${code()}, ${o.name ?? uid('Stock')}, ${kind}, ${kind === 'service' ? 'pcs' : 'kg'}, ${c.admin.personId},
            ${o.retail ?? false}, ${o.wholesale ?? false}, ${o.purchasable ?? true}, ${o.status ?? 'active'}) returning id, name`;
  return { id: r!.id, name: r!.name };
}
const ovr = async (storeId: string, itemId: string) =>
  (await sql<{ is_purchasable: boolean | null; sellable_retail: boolean | null; sellable_wholesale: boolean | null }[]>`
    select is_purchasable, sellable_retail, sellable_wholesale from store_item_sellability where store_id = ${storeId} and item_id = ${itemId}`)[0];
const as = (who: Who) => {
  h.actor = who;
};
const tick = (storeId: string, itemId: string, flag: 'purchasable' | 'retail' | 'wholesale', on: boolean): Promise<TickActionResult> => setItemTickAction({ storeId, itemId, flag, on });
const sentenceOf = (r: TickActionResult): string => (r.ok ? '' : r.sentence);
const load = (who: Who, storeId: string, o: { q?: string; show?: Show; status?: Status } = {}) =>
  loadItemsAtStore(who as never, storeId, { q: o.q ?? '', show: o.show ?? 'all', status: o.status ?? 'active' });
const idsOf = async (who: Who, storeId: string, o: { show?: Show; status?: Status }) => {
  const r = await load(who, storeId, o);
  if (!r.held) throw new Error('expected a held store');
  return new Set(r.rows.map((x) => x.id));
};

describe('T-696 S3 rows - what the table reads', () => {
  it('one row per item with this store answer and the "store" marker only where it differs from the company default [kills: marker on every row / override ignored]', async () => {
    const c = await cast('s3-rows');
    const a = await stockItem(c, { retail: false, purchasable: true });
    const b = await stockItem(c, { retail: true });
    await sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${c.storeA}, ${a.id}, true, ${c.admin.personId})`;
    const atA = await load(c.manager, c.storeA);
    expect(atA.held).toBe(true);
    if (!atA.held) return;
    const ra = atA.rows.find((r) => r.id === a.id)!;
    expect(ra.ticks).toEqual({ purchasable: true, retail: true, wholesale: false });
    expect(ra.differs).toEqual({ purchasable: false, retail: true, wholesale: false });
    expect(ra.orgDefault.retail).toBe(false);
    expect(atA.rows.find((r) => r.id === b.id)!.differs).toEqual({ purchasable: false, retail: false, wholesale: false });
    const atB = await load(c.manager, c.storeB);
    if (!atB.held) throw new Error('held');
    expect(atB.rows.find((r) => r.id === a.id)!.ticks.retail).toBe(false); // the override is Lipa's alone
  });

  it('"Changed for this store" lists only items that differ here; the other chips follow this store answer [kills: Changed chip shows all rows]', async () => {
    const c = await cast('s3-chips');
    const changed = await stockItem(c, { retail: false });
    const plain = await stockItem(c, { retail: false, wholesale: true, purchasable: false });
    await sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_retail, set_by) values (${c.orgId}, ${c.storeA}, ${changed.id}, true, ${c.admin.personId})`;
    const changedIds = await idsOf(c.manager, c.storeA, { show: 'changed' });
    expect(changedIds.has(changed.id)).toBe(true);
    expect(changedIds.has(plain.id)).toBe(false);
    expect((await idsOf(c.manager, c.storeA, { show: 'retail' })).has(changed.id)).toBe(true);
    expect((await idsOf(c.manager, c.storeA, { show: 'wholesale' })).has(plain.id)).toBe(true);
    expect((await idsOf(c.manager, c.storeA, { show: 'bought' })).has(plain.id)).toBe(false);
    expect((await idsOf(c.manager, c.storeA, { show: 'all' })).has(plain.id)).toBe(true);
  });

  it('status: Active is the default, Inactive and All widen it, and a merged item is never listed [kills: merged items listed]', async () => {
    const c = await cast('s3-status');
    const active = await stockItem(c, {});
    const inactive = await stockItem(c, { status: 'inactive' });
    const keep = await stockItem(c, {});
    const merged = await stockItem(c, {});
    await sql`update items set status = 'merged', merged_into_id = ${keep.id} where id = ${merged.id}`;
    const seen = async (status: Status) => {
      const s = await idsOf(c.manager, c.storeA, { status });
      return [s.has(active.id), s.has(inactive.id), s.has(merged.id)];
    };
    expect(await seen('active')).toEqual([true, false, false]);
    expect(await seen('inactive')).toEqual([false, true, false]);
    expect(await seen('all')).toEqual([true, true, false]);
  });

  it('a service is a row marked as a service, always bought and never sold [kills: page lists a service item as tickable]', async () => {
    const c = await cast('s3-service');
    const svc = await stockItem(c, { kind: 'service', purchasable: true });
    const r = await load(c.manager, c.storeA);
    if (!r.held) throw new Error('held');
    const row = r.rows.find((x) => x.id === svc.id)!;
    expect(row.isService).toBe(true);
    expect(row.ticks).toEqual({ purchasable: true, retail: false, wholesale: false });
  });

  it('a store the person does not work at lists nothing [kills: unheld store still lists]', async () => {
    const c = await cast('s3-unheld');
    await stockItem(c, {});
    expect(await load(c.managerA, c.storeB)).toEqual({ held: false });
    expect((await load(c.managerA, c.storeA)).held).toBe(true);
    const other = await cast('s3-unheld-other');
    expect(await load(c.manager, other.storeA)).toEqual({ held: false }); // another org's store
  });

  it('search matches the name', async () => {
    const c = await cast('s3-search');
    const needle = `Zxq${uniqueStamp()}`;
    const hit = await stockItem(c, { name: `${needle} belly` });
    await stockItem(c, {});
    const r = await load(c.manager, c.storeA, { q: needle });
    if (!r.held) throw new Error('held');
    expect(r.rows.map((x) => x.id)).toEqual([hit.id]);
  });
});

describe('T-696 S3 action - what the ticks call', () => {
  it('a manager ticks at ONE store: the override is written there and nowhere else [kills: tick written for the wrong store]', async () => {
    const c = await cast('s3-act');
    const s = await stockItem(c, { retail: false });
    as(c.manager);
    expect(await tick(c.storeA, s.id, 'retail', true)).toMatchObject({ ok: true, changed: true });
    expect(await ovr(c.storeA, s.id)).toMatchObject({ sellable_retail: true });
    expect(await ovr(c.storeB, s.id)).toBeUndefined();
    expect((await tick(c.storeA, s.id, 'retail', false)).ok).toBe(true); // equal to the company default again: the override goes away
    expect(await ovr(c.storeA, s.id)).toBeUndefined();
  });

  it('untick Bought: the delivery picker at THAT store no longer offers the item, the other store still does [kills: delivery picker ignores the store tick]', async () => {
    const c = await cast('s3-ap');
    const s = await stockItem(c, { purchasable: true });
    const offered = async (storeId: string) => (await deliveryFormData(c.orgId, storeId)).items.some((i) => i.id === s.id);
    expect(await offered(c.storeA)).toBe(true);
    as(c.manager);
    expect(await tick(c.storeA, s.id, 'purchasable', false)).toMatchObject({ ok: true, message: 'Open drafts that use this item will be refused when posted.' });
    expect(await offered(c.storeA)).toBe(false);
    expect(await offered(c.storeB)).toBe(true);
    await tick(c.storeA, s.id, 'purchasable', true);
    expect(await offered(c.storeA)).toBe(true);
  });

  it('untick Sold to other stores: a trade order line for it is refused at that store [kills: the wholesale tick not reaching trade]', async () => {
    const c = await cast('s3-trade');
    const s = await stockItem(c, { wholesale: true });
    const cust = await asOrg(c.orgId, (tx) => createCustomer(tx, c.admin, { name: uid('Buyer'), customerGroup: 'wholesale' }));
    const order = () => asOrg(c.orgId, (tx) => createTradeOrder(tx, c.manager, { storeId: c.storeA, customerId: cust.id, orderDate: '2026-01-10', lines: [{ itemId: s.id, quantity: '2', rate: '100' }] }));
    expect((await attempt(order)).failed).toBe(false);
    as(c.manager);
    expect((await tick(c.storeA, s.id, 'wholesale', false)).ok).toBe(true);
    const refused = await attempt(order);
    expect(refused.failed).toBe(true);
    expect(refused.message).toMatch(/does not sell/);
  });

  it('untick Sold a la carte reports how many menu items it switched off [kills: switched-off count dropped from the result]', async () => {
    const c = await cast('s3-off');
    const s = await stockItem(c, { retail: true });
    const v = await rawItem(c, 'a_la_carte', uid('Direct'));
    await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by) values (${c.orgId}, ${v.variantId}, 'direct', ${s.id}, 1, ${c.admin.personId})`;
    const dp = await asOrg(c.orgId, (tx) => createDaypart(c.admin, { storeId: c.storeA, name: uid('All day'), days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }, tx));
    await ensureRoute(c, c.storeA, v.itemId); // T-702: no switch-on without a kitchen
    await asOrg(c.orgId, (tx) => switchVariantOn(c.superAdmin, { storeId: c.storeA, variantId: v.variantId, prices: [{ daypartId: dp.id, amount: '100.00' }] }, tx));
    as(c.superAdmin);
    expect(await tick(c.storeA, s.id, 'retail', false)).toMatchObject({ ok: true, switchedOff: 1 });
  });

  it('a service: the sell ticks and un-buying are refused in a sentence and nothing is written [kills: service tick accepted by a direct POST]', async () => {
    const c = await cast('s3-svc-act');
    const svc = await stockItem(c, { kind: 'service', purchasable: true });
    as(c.manager);
    for (const flag of ['retail', 'wholesale'] as const) {
      const r = await tick(c.storeA, svc.id, flag, true);
      expect(r.ok).toBe(false);
      expect(sentenceOf(r)).toMatch(/Services are never sold/);
    }
    expect(sentenceOf(await tick(c.storeA, svc.id, 'purchasable', false))).toMatch(/Services are always bought/);
    expect(await ovr(c.storeA, svc.id)).toBeUndefined();
  });

  it('a manager who does not hold the store is refused by a direct call and nothing is written [kills: held-store check skipped]', async () => {
    const c = await cast('s3-held-act');
    const s = await stockItem(c, { retail: false });
    as(c.managerA);
    const r = await tick(c.storeB, s.id, 'retail', true);
    expect(r.ok).toBe(false);
    expect(sentenceOf(r)).toMatch(/You don't work at this store/);
    expect(await ovr(c.storeB, s.id)).toBeUndefined();
    expect((await tick(c.storeA, s.id, 'retail', true)).ok).toBe(true); // at the store they hold it works
  });

  it('without manage_items the action is refused and writes nothing [kills: action skips manage_items]', async () => {
    const c = await cast('s3-gate-act');
    const s = await stockItem(c, { purchasable: true });
    as(c.staff);
    const r = await tick(c.storeA, s.id, 'purchasable', false);
    expect(r.ok).toBe(false);
    expect(sentenceOf(r)).not.toBe('');
    expect(await ovr(c.storeA, s.id)).toBeUndefined();
  });

  it('a malformed call is told to reload, not run', async () => {
    const c = await cast('s3-bad');
    as(c.manager);
    expect((await setItemTickAction({ storeId: 'x', itemId: 'y', flag: 'retail', on: true })).ok).toBe(false);
    expect((await setItemTickAction({ storeId: c.storeA, itemId: c.stockItemId, flag: 'nope' as never, on: true })).ok).toBe(false);
  });
});

describe('T-696 S3 page - the gate and the held store', () => {
  const render = async (sp: Record<string, string> = {}): Promise<string> => renderToStaticMarkup((await ItemsAtStorePage({ searchParams: Promise.resolve(sp) })) as never);

  it('no manage_items: the page is the refusal card and shows no items [kills: page gate dropped]', async () => {
    const c = await cast('s3-page-gate');
    const s = await stockItem(c, {});
    as(c.staff);
    const html = await render();
    expect(html).toContain('You do not have access to this screen');
    expect(html).not.toContain(s.name);
  });

  it('a manager sees their store items; asking for a store they do not work at says so and lists nothing [kills: unheld store still lists]', async () => {
    const c = await cast('s3-page-held');
    const s = await stockItem(c, {});
    as(c.managerA);
    const mine = await render({ store: c.storeA });
    expect(mine).toContain('Items at this store');
    expect(mine).toContain(s.name);
    const theirs = await render({ store: c.storeB });
    expect(theirs).toContain('This store is not available to you.');
    expect(theirs).not.toContain(s.name);
  });

  it('T-771 S1: ?store=A shows A even when the top bar is on B (the page\'s own store links carry ?store=) [kills: ?store= ignored, top-bar store shown]', async () => {
    const c = await cast('s3-page-topbar');
    const s = await stockItem(c, {});
    as(c.manager);
    h.topBar = c.storeB;
    try {
      const own = await render({ store: c.storeA });
      expect(own).toContain(s.name);
      expect(own).toContain(`store=${c.storeA}`);
      expect(own).not.toContain(`store=${c.storeB}`);
    } finally {
      h.topBar = undefined;
    }
  });
});
