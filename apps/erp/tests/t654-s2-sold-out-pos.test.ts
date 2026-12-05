import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StoreMenuV2 } from '@shareat/domain';
import { orderableVariants, pickerCatalog, soldOutLines } from '../src/app/pos/_orders/menu-filter';
import { refillMeats } from '../src/app/pos/_refills/meats';
import { blocksVariant, markState, marksHoldingNow, postSoldOut } from '../src/app/pos/_shell/sold-out-client';
import { reducePosState, initialPosState, type PosStateBody } from '../src/app/pos/_shell/pos-state';

/**
 * T-654 S2 - the tablet's side of "Sold out today": the picker greys a marked item (the whole item or one size) while it stays on the grid; the client helper asks the server and surfaces its
 * sentence; the state poll carries the marks. The server side (refusals, state version, who may) is in packages/domain/tests/integration/t654-s2-sold-out.test.ts.
 * MUTANTS (each goes red): a whole-item mark that leaves the tile orderable; a size mark that greys every size; the client swallowing the server's sentence; the picker/refill
 * screens without the control; the route taking the store from the request; the control shown to a person who does not sell or while offline.
 */
const SRC = join(__dirname, '..', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8').split('\r\n').join('\n');

const offer = { orderable: true as const, amount: '120.00', bundleHeads: null, extraHeadAmount: null };
const off = { orderable: false as const, notOffered: 'no_offer' as const };
const variant = (id: string, label: string | null, isDefault: boolean) => ({ id, label, isDefault, sortOrder: isDefault ? 0 : 1, optionGroups: [], refillItemIds: [] as string[], channels: { store: offer, online: off } });
const MENU = {
  schemaVersion: 2,
  storeId: 's1',
  stations: [],
  notOnPos: [],
  categories: [{ id: 'c1', name: 'Mains', parentId: null, sortOrder: 0 }],
  items: [
    { id: 'pork', categoryId: 'c1', name: 'Pork belly', description: null, itemType: 'a_la_carte', soldALaCarte: true, soldInPackageSession: false, dinerOrderable: true, sortOrder: 0, stationId: null, variants: [variant('pork-s', 'Small', true), variant('pork-l', 'Large', false)] },
    { id: 'cola', categoryId: 'c1', name: 'Cola', description: null, itemType: 'a_la_carte', soldALaCarte: true, soldInPackageSession: false, dinerOrderable: true, sortOrder: 1, stationId: null, variants: [variant('cola-v', null, true)] },
  ],
} as unknown as StoreMenuV2;
const ctx = { packageOpen: false, at: new Date('2026-11-29T05:00:00Z') };
const tile = (soldOut: { menuItemId: string; variantId: string | null }[], id: string) => pickerCatalog(MENU, { ...ctx, soldOut })[0]!.items.find((i) => i.id === id)!;

describe('the picker greys what the store marked sold out', () => {
  it('with nothing marked every tile sells [control]', () => {
    expect(tile([], 'pork').orderable).toBe(true);
    expect(tile([], 'pork').label).toBeNull();
  });
  it('a whole-item mark keeps the tile on the grid, greyed "Sold out", with no orderable size; another item is untouched [kills: a mark that hides the tile or leaves it sellable]', () => {
    const pork = tile([{ menuItemId: 'pork', variantId: null }], 'pork');
    expect(pork.orderable).toBe(false);
    expect(pork.label).toBe('Sold out');
    expect(pork.soldOutToday).toBe(true);
    expect(orderableVariants(pork)).toEqual([]);
    expect(tile([{ menuItemId: 'pork', variantId: null }], 'cola').orderable).toBe(true);
  });
  it('a size mark leaves the item sellable in its other sizes and offers only those [kills: a size mark that greys every size]', () => {
    const pork = tile([{ menuItemId: 'pork', variantId: 'pork-l' }], 'pork');
    expect(pork.orderable).toBe(true);
    expect(pork.soldOutToday).toBe(false);
    expect(orderableVariants(pork).map((v) => v.id)).toEqual(['pork-s']);
    // every size marked: the tile greys
    const both = tile([{ menuItemId: 'pork', variantId: 'pork-l' }, { menuItemId: 'pork', variantId: 'pork-s' }], 'pork');
    expect(both.orderable).toBe(false);
    expect(both.label).toBe('Sold out');
  });
});

describe('markState and the client call', () => {
  it('reads whole, size or none', () => {
    const marks = [{ menuItemId: 'pork', variantId: null }, { menuItemId: 'cola', variantId: 'cola-v' }];
    expect(markState(marks, 'pork', null)).toBe('whole');
    expect(markState(marks, 'pork', 'pork-l')).toBe('whole');
    expect(markState(marks, 'cola', 'cola-v')).toBe('size');
    expect(markState(marks, 'cola', null)).toBe('size');
    expect(markState(marks, 'cola', 'other')).toBe('none');
    expect(markState([], 'pork', null)).toBe('none');
  });
  const answer = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;
  it('POSTs the item and the choice to /api/pos/sold-out and returns wrote [kills: a wrong address or body]', async () => {
    let seen: { url: string; init: RequestInit | undefined } | null = null;
    const f = (async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ ok: true, wrote: true }), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await postSoldOut(f, { menuItemId: 'pork', variantId: null, soldOut: true })).toEqual({ ok: true, wrote: true });
    expect(seen!.url).toBe('/api/pos/sold-out');
    expect(seen!.init?.method).toBe('POST');
    expect(JSON.parse(String(seen!.init?.body))).toEqual({ menuItemId: 'pork', variantId: null, soldOut: true });
  });
  it('shows the server\'s own sentence when it refuses, and a plain one when the network fails [kills: a swallowed refusal]', async () => {
    expect(await postSoldOut(answer(403, { ok: false, error: 'You do not have access to this store.' }), { menuItemId: 'a', variantId: null, soldOut: true })).toEqual({ ok: false, error: 'You do not have access to this store.' });
    const down = (async () => {
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const r = await postSoldOut(down, { menuItemId: 'a', variantId: null, soldOut: false });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/connection/);
    expect(r.ok === false && r.error).not.toMatch(/socket/);
  });
});

describe('the state poll carries the marks', () => {
  it('the last body is kept across a 304 and replaced by the next answer [kills: a poll that drops the marks]', () => {
    const body: PosStateBody = { stateVersion: 4, openStands: [], kitchenQueue: null, refillQueue: null, soldOut: [{ menuItemId: 'pork', variantId: null }] };
    const s1 = reducePosState(initialPosState, { type: 'ok', body });
    expect(s1.body?.soldOut).toEqual([{ menuItemId: 'pork', variantId: null }]);
    expect(reducePosState(s1, { type: 'not_modified' }).body?.soldOut).toEqual([{ menuItemId: 'pork', variantId: null }]);
    expect(reducePosState(s1, { type: 'ok', body: { ...body, stateVersion: 5, soldOut: [] } }).body?.soldOut).toEqual([]);
  });
});

describe('the screens and the route', () => {
  it('the route takes the store from the pairing, never the request, needs a paired tablet and a session, and is POST only [kills: a store taken from the body]', () => {
    const route = read('app/api/pos/sold-out/route.ts');
    expect(route).toContain('const pairing = await tabletPairing();');
    expect(route).toMatch(/storeId: pairing\.storeId/);
    expect(route).not.toMatch(/b\.storeId|body\.storeId|\.storeId\s*=\s*b/);
    expect(route).toContain('export async function POST');
    expect(route).not.toContain('export async function GET');
    expect(route).toContain("return fail(401, POS_UNPAIRED)");
  });
  it('the picker and the refill screen carry the control, only for a person who sells on the paired tablet online [kills: a control for everyone]', () => {
    const picker = read('app/pos/_orders/MenuPicker.tsx');
    expect(picker).toContain("pos.held?.has('record_sale')");
    expect(picker).toContain('pos.paired && pos.online');
    expect(picker).toContain('<SoldOutControl');
    expect(picker).toContain('LONG_PRESS_MS');
    expect(picker).toContain('soldOut: marks');
    const refills = read('app/pos/_refills/RefillSheet.tsx');
    expect(refills).toContain("pos.held?.has('record_sale')");
    expect(refills).toContain('<SoldOutControl');
    expect(refills).toContain('Sold out today');
    expect(refills).toMatch(/aria-pressed=\{qty > 0\} disabled=\{sold\}/); // T-670: a meat is a toggle; a sold-out meat cannot be picked
    expect(refills).toMatch(/aria-label=\{`More \$\{m\.name\}`\} disabled=\{sold \|\| qty >= sideMax\}/);
  });
  it('every control is a 48 px touch target and the panel offers the whole item and each size', () => {
    const control = read('app/pos/_shell/SoldOutControl.tsx');
    expect(control.match(/min-h-12/g)?.length).toBeGreaterThanOrEqual(2);
    expect(control).toContain('All sizes');
    expect(control).toContain('Available again');
    expect(control).toContain('Sold out today');
    expect(control).toContain('POS_STATE_REFRESH_EVENT');
  });
  it('the ERP store menu lists today\'s marks with Available again, through an action that sends no capability flag [kills: a list without a way back]', () => {
    const page = read('app/menu/stores/[storeId]/page.tsx');
    expect(page).toContain('Sold out today');
    expect(page).toContain('clearSoldOutAction');
    expect(page).toContain('Available again');
    const actions = read('app/menu/stores/[storeId]/actions.ts');
    expect(actions).toContain('clearSoldOut(tx, actor');
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// PR #400 POS audit fixes (tablet side). MUTANTS (each goes red): `soldOutLines` returning nothing or judging only the whole item; `marksHoldingNow` keeping yesterday's list (or dropping a
// list dated ahead of the clock, or an undated one); the refill pill greyed on ANY size mark (`markState`) instead of `blocksVariant`; the picker's context menu not prevented; the tile
// without room under its price for the control; the poll/snapshot date not read by the shell.
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------
describe('a cart line that goes sold out is taken off before Send, with a plain sentence', () => {
  const cart = [
    { itemId: 'pork', variantId: 'pork-s', qty: 1 },
    { itemId: 'pork', variantId: 'pork-l', qty: 1 },
    { itemId: 'cola', qty: 2 },
  ];
  it('flags the lines of a whole-item mark, only the marked size for a size mark, resolves a line with no size to the default size, and flags nothing with no marks [kills: a cart that keeps selling a sold-out line]', () => {
    expect(soldOutLines(cart, MENU, [])).toEqual([]);
    expect(soldOutLines(cart, MENU, [{ menuItemId: 'pork', variantId: null }]).map((l) => `${l.itemId}/${l.variantId}`)).toEqual(['pork/pork-s', 'pork/pork-l']);
    expect(soldOutLines(cart, MENU, [{ menuItemId: 'pork', variantId: 'pork-l' }]).map((l) => `${l.itemId}/${l.variantId}`)).toEqual(['pork/pork-l']);
    expect(soldOutLines(cart, MENU, [{ menuItemId: 'cola', variantId: 'cola-v' }]).map((l) => l.itemId)).toEqual(['cola']); // the line has no size: it is the default size
    expect(soldOutLines(cart, MENU, [{ menuItemId: 'rice', variantId: null }])).toEqual([]);
  });
  it('the picker removes them and says so in one sentence [kills: a picker that only greys the grid]', () => {
    const picker = read('app/pos/_orders/MenuPicker.tsx');
    expect(picker).toContain('soldOutLines(cart, menu, marks)');
    expect(picker).toMatch(/sold out today, so \$\{names\.length === 1 \? 'it was' : 'they were'\} taken off the order/);
    expect(picker).toMatch(/onChange\(cart\.filter\(\(l\) => !soldGone\.includes\(l\)/);
  });
});

describe('the business day rolls over on the tablet', () => {
  const marks = [{ menuItemId: 'pork', variantId: null }];
  // 2026-11-29 12:00 Manila with a 4 o'clock day start is business day 2026-11-29
  const noon = new Date('2026-11-29T12:00:00+08:00').getTime();
  it('keeps a list for today, drops a list from an earlier day, keeps one dated ahead, and trusts an undated one [kills: yesterday\'s mark greying today\'s menu]', () => {
    expect(marksHoldingNow(marks, '2026-11-29', noon, 4)).toBe(marks);
    expect(marksHoldingNow(marks, '2026-11-28', noon, 4)).toEqual([]);
    expect(marksHoldingNow(marks, '2026-11-30', noon, 4)).toBe(marks); // a Z close moved the store on early
    expect(marksHoldingNow(marks, undefined, noon, 4)).toBe(marks);
    expect(marksHoldingNow(marks, null, noon, 4)).toBe(marks);
  });
  it('uses the store\'s day-start hour: at 02:00 the day is still yesterday\'s [kills: a midnight rollover]', () => {
    const twoAm = new Date('2026-11-29T02:00:00+08:00').getTime();
    expect(marksHoldingNow(marks, '2026-11-28', twoAm, 4)).toBe(marks); // still business day 28
    expect(marksHoldingNow(marks, '2026-11-28', twoAm, 0)).toEqual([]); // a midnight day would already be the 29th
  });
  it('the shell applies it to the poll AND to the cached snapshot, and both carry the date [kills: an offline cache that greys a dish a day later]', () => {
    const shell = read('app/pos/_shell/PosShell.tsx');
    expect(shell).toMatch(/marksHoldingNow\(state\.body\.soldOut, state\.body\.soldOutDate,/);
    expect(shell).toMatch(/marksHoldingNow\(sync\.ordersSnapshot\?\.soldOut \?\? \[\], sync\.ordersSnapshot\?\.soldOutBusinessDate,/);
    const sync = read('app/pos/_shell/use-device-sync.ts');
    expect(sync).toContain('soldOutBusinessDate');
    expect(sync).toContain('businessDayStartHour');
    expect(read('app/pos/_shell/pos-state.ts')).toContain('soldOutDate');
  });
});

describe('the refill pill greys only what the server would refuse', () => {
  it('blocksVariant: the whole item, or exactly the size asked for; a mark on another size does not block [kills: any size mark greying the meat]', () => {
    const whole = [{ menuItemId: 'm', variantId: null }];
    const large = [{ menuItemId: 'm', variantId: 'v-large' }];
    expect(blocksVariant(whole, 'm', 'v-default')).toBe(true);
    expect(blocksVariant(large, 'm', 'v-large')).toBe(true);
    expect(blocksVariant(large, 'm', 'v-default')).toBe(false);
    expect(blocksVariant(large, 'm', null)).toBe(false);
    expect(blocksVariant(large, 'other', 'v-large')).toBe(false);
    expect(blocksVariant([], 'm', 'v-default')).toBe(false);
  });
  it('the meat carries its default size, and Refills judges by it, not by markState [kills: the old "any mark greys it"]', () => {
    const withRefill = {
      ...MENU,
      items: [
        ...MENU.items,
        { id: 'rice', categoryId: 'c1', name: 'Rice refill', description: null, itemType: 'refill', soldALaCarte: false, soldInPackageSession: true, dinerOrderable: false, sortOrder: 2, stationId: null, variants: [variant('rice-s', 'Small', true), variant('rice-l', 'Large', false)] },
        { id: 'pkg', categoryId: 'c1', name: 'Unli', description: null, itemType: 'package', soldALaCarte: false, soldInPackageSession: false, dinerOrderable: false, sortOrder: 3, stationId: null, variants: [{ ...variant('pkg-v', null, true), refillItemIds: ['rice'] }] },
      ],
    } as unknown as StoreMenuV2;
    expect(refillMeats(withRefill, 'pkg-v').map((m) => [m.itemId, m.defaultVariantId])).toEqual([['rice', 'rice-s']]);
    const refills = read('app/pos/_refills/RefillSheet.tsx');
    expect(refills).toContain('blocksVariant(pos.soldOut ?? [], m.itemId, m.defaultVariantId)');
    expect(refills).not.toMatch(/markState\(pos\.soldOut/);
  });
});

describe('the long press and the control on a narrow tile', () => {
  const picker = read('app/pos/_orders/MenuPicker.tsx');
  it('the browser\'s own context menu is blocked on a tile the cashier can long-press, so it cannot open over the sold-out panel [kills: a long press that opens the Android menu]', () => {
    expect(picker).toMatch(/onContextMenu=\{canMark \? \(e\) => e\.preventDefault\(\) : undefined\}/);
    expect(picker).toContain('select-none');
  });
  it('the tile keeps room under its price for the control so the two never overlap [kills: a control that covers the price]', () => {
    expect(picker).toMatch(/canMark \? 'select-none pb-14/);
    const control = read('app/pos/_shell/SoldOutControl.tsx');
    expect(control).toContain('min-h-12'); // the 48 px control that pb-14 (56 px) makes room for
  });
});
