/**
 * T-692 - the dashboard is a list of tiles (`apps/erp/src/app/dashboard/tiles.tsx`). Pure tests on the list: no database.
 *   - guard: ids are unique, every `needs` word is a real Capability, `needs ⊆ capabilitiesForRoute(href)` (a tile never shows a link that refuses)
 *   - the tile set each kind of person sees (a pure function of the held words)
 *   - refusal: a person WITHOUT the word gets `null` from `load` and the loader issues no query
 *   - a throwing loader comes back `failed`, an empty one is absent, the rest still load
 *   - own-items loaders take no person or store argument
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CAPABILITIES, type Capability } from '@shareat/auth';
import { capabilitiesForRoute } from '../src/lib/route-capability';
import { CouldNotLoad } from '../src/components/dashboard/TileCard';
import { TILES, loadTiles, makeCtx, visibleTiles, type AnyTile, type StoreRef, type TileCtx } from '../src/app/dashboard/tiles';

const A: StoreRef = { id: 'store-a', name: 'Alpha', code: 'ALP' };
const ids = (held: string[]) => visibleTiles(new Set(held)).map((t) => t.id);

describe('T-692 guard - the list itself', () => {
  it('every tile id is unique', () => {
    expect(new Set(TILES.map((t) => t.id)).size).toBe(TILES.length);
  });
  it('every `needs` word is a real capability', () => {
    for (const t of TILES) for (const c of t.needs) expect(CAPABILITIES, `${t.id}: ${c}`).toContain(c);
  });
  it('an empty `needs` is allowed only for an own-items tile', () => {
    for (const t of TILES) if (t.needs.length === 0) expect(t.scope, t.id).toBe('self');
  });
  it('needs ⊆ the words that open the tile\'s link (a tile never shows a link that refuses)', () => {
    // Named exemption (spec rule 2): the ORIGINAL money tiles keep their old gate, `view_financial_reports`, so the page does not move for the people who
    // see it today (Ian, 6 Dec); each destination refuses for itself. Every OTHER tile must pass. (Assets/Books, DEF-1012, are hidden by the loader instead.)
    const isOldGate = (t: AnyTile) => t.needs.length === 1 && t.needs[0] === 'view_financial_reports';
    const bad: string[] = [];
    for (const t of TILES) {
      if (!t.href || t.needs.length === 0 || isOldGate(t)) continue;
      const open = capabilitiesForRoute(t.href.split('?')[0]!);
      for (const c of t.needs) if (!open.includes(c)) bad.push(`${t.id}: "${c}" does not open ${t.href}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('T-692 - who sees which tile (a pure function of the words held)', () => {
  const ORIGINAL = ['sales', 'position', 'channels', 'rightnow', 'stores', 'wait-findings'];
  it('the owner/manager money tiles come first, in their original order', () => {
    const got = ids(['view_financial_reports']);
    expect(got.slice(0, ORIGINAL.length)).toEqual(ORIGINAL);
    expect(got).not.toContain('govpay');
    expect(ids(['view_financial_reports', 'remit_statutory'])).toContain('govpay');
  });
  it('plain staff (no word) see own items only', () => {
    expect(ids([])).toEqual(['me-clock', 'me-week', 'me-leave', 'me-requests']);
  });
  it('a cashier sees the cashier tiles and none of the money, manager or government tiles', () => {
    const got = ids(['record_sale', 'submit_sales_day', 'record_till_count', 'confirm_receipt', 'record_stock_movement']);
    for (const id of ['cash-sales', 'cash-day', 'cash-till', 'cash-tables', 'cash-mine', 'cash-receive', 'floor-log']) expect(got, id).toContain(id);
    for (const id of ['sales', 'position', 'channels', 'rightnow', 'stores', 'govpay', 'mgr-waiting', 'mgr-shift', 'mgr-remit']) expect(got, id).not.toContain(id);
  });
  it('a server has the head-count and refill tiles, not the kitchen queue; a cook has the kitchen queue only', () => {
    const server = ids(['request_pos_refill', 'confirm_pos_heads']);
    expect(server).toEqual(expect.arrayContaining(['floor-refills', 'floor-tables']));
    expect(server).not.toContain('floor-kitchen');
    const cook = ids(['serve_pos_ticket', 'record_wastage']);
    expect(cook).toContain('floor-kitchen');
    expect(cook).not.toContain('floor-refills');
    expect(cook).not.toContain('floor-tables');
  });
  it('a hand-granted word adds exactly its tile', () => {
    const base = ids(['record_sale']);
    expect(ids(['record_sale', 'approve_expense'])).toEqual(expect.arrayContaining([...base, 'mgr-waiting']));
    expect(base).not.toContain('mgr-waiting');
  });
  it('the Assets/Books gate is the loader\'s (view_trial_balance), the position tile itself needs only view_financial_reports', () => {
    expect(TILES.find((t) => t.id === 'position')!.needs).toEqual(['view_financial_reports']);
  });
});

/** A transaction that fails the test on any use: a refused loader must not touch it. */
function untouchableTx() {
  const used = vi.fn();
  const tx = new Proxy({}, { get: (_t, prop) => { used(String(prop)); throw new Error(`query attempted: ${String(prop)}`); } });
  return { tx: tx as never, used };
}

function ctxFor(held: Set<string>, over: Partial<{ fin: TileCtx['fin'] }> = {}) {
  const { tx, used } = untouchableTx();
  const can = vi.fn(async (_tx: unknown, _actor: unknown, cap: string) => held.has(cap));
  const ctx = makeCtx({
    tx, actor: { orgId: 'org', personId: 'p-1' } as never, today: '2026-12-07', stores: [A],
    fin: over.fin === undefined ? { storeId: null, stores: [A], fromDate: '2026-12-01', toDate: '2026-12-07', preset: null } : over.fin,
    can: can as never,
  });
  return { ctx, used };
}

describe('T-692 refusal - a loader called for a person WITHOUT the word returns null and runs no query', () => {
  for (const t of TILES as readonly AnyTile[]) {
    if (t.needs.length === 0) continue;
    it(`${t.id}`, async () => {
      const { ctx, used } = ctxFor(new Set<string>());
      const out = await (t as unknown as { load(c: TileCtx): Promise<unknown> }).load(ctx);
      expect(out).toBeNull();
      expect(used).not.toHaveBeenCalled();
    });
  }
  it('a person holding a different word still gets null from a tile whose words they lack (cashier, no approvals)', async () => {
    const { ctx, used } = ctxFor(new Set(['record_sale']));
    const waiting = TILES.find((t) => t.id === 'mgr-waiting') as unknown as { load(c: TileCtx): Promise<unknown> };
    expect(await waiting.load(ctx)).toBeNull();
    expect(used).not.toHaveBeenCalled();
  });
  it('the financial tiles refuse a person with no `fin` scope even if `can` would say yes', async () => {
    const { ctx, used } = ctxFor(new Set(['view_financial_reports']), { fin: null });
    for (const id of ['sales', 'position', 'channels', 'rightnow', 'stores', 'usage']) {
      const t = TILES.find((x) => x.id === id) as unknown as { load(c: TileCtx): Promise<unknown> };
      expect(await t.load(ctx), id).toBeNull();
    }
    expect(used).not.toHaveBeenCalled();
  });
});

describe('T-692 - loading', () => {
  const fake = (id: string, load: () => Promise<unknown>) => ({ id, needs: [], scope: 'self', href: null, band: 'me', title: id, load, Render: () => null }) as unknown as AnyTile;
  const base = () => {
    const tx: Record<string, unknown> = { transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
    return { ...ctxFor(new Set()).ctx, tx: tx as never };
  };

  it('a throwing loader is `failed`, a null one is absent, the others load; list order is kept', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = await loadTiles(base(), [fake('one', async () => ({ n: 1 })), fake('boom', async () => { throw new Error('x'); }), fake('none', async () => null), fake('two', async () => ({ n: 2 }))]);
    spy.mockRestore();
    expect(out.map((o) => `${o.tile.id}:${o.failed ? 'failed' : 'ok'}`)).toEqual(['one:ok', 'boom:failed', 'two:ok']);
  });
  it('"Could not load" is one quiet card, not a stack trace', () => {
    const html = renderToStaticMarkup(CouldNotLoad({ id: 'boom', kicker: 'Boom' }) as never);
    expect(html).toMatch(/could not load/i);
    expect(html).not.toMatch(/error:|at \w+ \(/i);
  });
  it('two tiles that share a read run it once', async () => {
    const { ctx } = ctxFor(new Set());
    const run = vi.fn(async () => 5);
    await Promise.all([ctx.once('k', run), ctx.once('k', run)]);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('T-692 own data - an own-items tile has no person or store parameter', () => {
  it('every `scope: self` loader takes only the context (the person comes from the session)', () => {
    const self = (TILES as readonly AnyTile[]).filter((t) => t.scope === 'self');
    expect(self.map((t) => t.id)).toEqual(['me-clock', 'me-week', 'me-leave', 'me-requests']);
    for (const t of self) expect((t as unknown as { load: (...a: unknown[]) => unknown }).load.length, t.id).toBe(1);
  });
  it('an own-items tile is absent for a login with no employment (it runs the employment read and stops)', async () => {
    const calls: string[] = [];
    const tx: Record<string, unknown> = { transaction: async (fn: (t: unknown) => unknown) => fn(tx), execute: async (q: unknown) => { calls.push(String(q)); return []; } };
    const { ctx } = ctxFor(new Set());
    const out = await loadTiles({ ...ctx, tx: tx as never }, (TILES as readonly AnyTile[]).filter((t) => t.scope === 'self'));
    expect(out).toEqual([]);
  });
});

export type { Capability };
