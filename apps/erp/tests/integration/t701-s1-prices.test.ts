import { afterAll, describe, expect, it, vi } from 'vitest';
import { captureRedirect } from '../helpers/flash-jar';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';
import { cast, ensureRoute, fd, plain, rawItem, render, run, session, sql, type Cast } from './t401-s4-common';

/**
 * T-701 S1 - the one Prices page, Menu tab. The old /menu/prices redirects here keeping its query; the Menu tab needs set_menu_price (R8);
 * a manager at Lipa still cannot price Batangas through the new route; Cost and Margin come from costBasisFor.
 * Mutants: redirect drops the query / the tab; the page gate removed (the staff test); the store scope removed (the managerA test);
 * Cost read from the wrong place (the 40.00 / 60.00 test); "No cost yet" replaced by a zero (the no-cost test).
 */
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', async () => (await import('./t401-s4-common')).sessionMock());
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ACTIONS = () => import('../../src/app/prices/actions');
const PAGE = () => import('../../src/app/prices/page');
const OLD = () => import('../../src/app/menu/prices/page');

/** A variant whose one sale uses `qty` of a stock item that landed at `unitPrice` (so costBasisFor answers), or no cost at all. */
async function costedVariant(c: Cast, name: string, landed: string | null, qty = '1') {
  const it = await rawItem(c, 'a_la_carte', name);
  const [stock] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by)
    values (${c.orgId}, ${testItemCode()}, ${`Stock ${name} ${Math.random().toString(36).slice(2, 7)}`}, 'raw_material', 'kg', ${c.admin.personId}) returning id`;
  await sql`insert into menu_depletion_rules (org_id, variant_id, mode, item_id, quantity_per_sale, created_by)
            values (${c.orgId}, ${it.variantId}, 'direct', ${stock!.id}, ${qty}, ${c.admin.personId})`;
  if (landed !== null) {
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${c.orgId}, ${`Sup ${Math.random()}`}, ${c.admin.personId}) returning id`;
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
      values (${c.orgId}, ${c.storeA}, ${sup!.id}, '2026-01-20', ${landed}, ${c.admin.personId}) returning id`;
    await sql`insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
              values (${inv!.id}, 1, ${stock!.id}, '1', 'kg', '1', ${landed}, ${landed})`;
  }
  await ensureRoute(c, c.storeA, it.itemId);
  return it;
}

describe('T-701 S1: /menu/prices redirects to /prices?tab=menu', () => {
  it('keeps the store and the search', async () => {
    const c = await cast('t701-redir');
    session.actor = c.manager;
    const mod = await OLD();
    const sig = await captureRedirect(() => mod.default({ searchParams: Promise.resolve({ store: c.storeA, q: 'pork' }) } as never) as never);
    const u = new URL(sig.url, 'http://x');
    expect(u.pathname).toBe('/prices');
    expect(u.searchParams.get('tab')).toBe('menu');
    expect(u.searchParams.get('store')).toBe(c.storeA);
    expect(u.searchParams.get('q')).toBe('pork');
  });
  it('with no query it lands on the Menu tab alone', async () => {
    const c = await cast('t701-redir2');
    session.actor = c.manager;
    const mod = await OLD();
    const sig = await captureRedirect(() => mod.default({ searchParams: Promise.resolve({}) } as never) as never);
    expect(sig.url).toBe('/prices?tab=menu');
  });
});

describe('T-701 S1: who sees the Menu tab', () => {
  it('a manager sees it; staff without set_menu_price get the refusal card, not the tab', async () => {
    const c = await cast('t701-gate');
    const mgr = plain(await render(PAGE, c.manager, { search: { tab: 'menu', store: c.storeA } }));
    expect(mgr).toContain('Prices');
    const staff = await render(PAGE, c.staff, { search: { tab: 'menu', store: c.storeA } });
    const refused = plain(staff);
    expect(refused).toContain('You do not have access to this screen');
    expect(refused).toContain('This screen is for people who can set menu prices or manage price lists.');
    expect(refused).not.toContain('set_menu_price');
  });
  it('a manager at Lipa cannot price Batangas through the new route, and nothing is stored', async () => {
    const c = await cast('t701-scope');
    const v = await costedVariant(c, 'Scope', null);
    await ensureRoute(c, c.storeB, (await sql<{ menu_item_id: string }[]>`select menu_item_id from menu_item_variants where id = ${v.variantId}`)[0]!.menu_item_id);
    const out = await run(ACTIONS, 'setPriceAction', c.managerA, fd({ storeId: c.storeB, variantId: v.variantId, channel: 'store', amount: '50.00' }));
    expect(out.flash.error).toBeTruthy();
    expect(out.flash.ok).toBeUndefined();
    const rows = await sql`select 1 from menu_offers where variant_id = ${v.variantId} and store_id = ${c.storeB}`;
    expect(rows.length).toBe(0);
    const ok = await run(ACTIONS, 'setPriceAction', c.managerA, fd({ storeId: c.storeA, variantId: v.variantId, channel: 'store', amount: '50.00' }));
    expect(ok.flash.ok).toBe('Price saved.');
  });
});

describe('T-701 S1: Cost and Margin columns', () => {
  it('shows the cost from costBasisFor and the margin on the store price; "No cost yet" when there is none', async () => {
    const c = await cast('t701-cost');
    const withCost = await costedVariant(c, 'Costed Pork', '40.00');
    const noCost = await costedVariant(c, 'Uncosted Pork', null);
    for (const v of [withCost, noCost]) {
      const o = await run(ACTIONS, 'setPriceAction', c.manager, fd({ storeId: c.storeA, variantId: v.variantId, channel: 'store', amount: '100.00' }));
      expect(o.flash.ok).toBe('Price saved.');
    }
    const html = await render(PAGE, c.manager, { search: { tab: 'menu', store: c.storeA } });
    const t = plain(html);
    expect(t).toContain('Cost');
    expect(t).toContain('Margin');
    expect(t).toMatch(/Costed Pork[^]*?40\.00[^]*?60\.00 \(60\.0%\)/);
    expect(t).toMatch(/Uncosted Pork[^]*?No cost yet/);
    expect(t).not.toMatch(/Uncosted Pork[^]*?0\.00 \(100\.0%\)/);
  });
});
