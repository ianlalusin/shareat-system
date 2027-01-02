import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpCustomerData, menuItemsFromWire, REFILLS_CATEGORY } from '../http-customer-data';

/** T-722: the real CustomerData reads the live menu from /api/diner/menu and its hash from /api/diner/menu/hash; it never shows made-up data. */
const wireItem = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  name: 'Pork belly',
  description: null,
  categoryId: 'c1',
  kind: 'addon',
  side: false,
  soldOut: false,
  photoUrl: null,
  variants: [{ id: 'v1', label: null, price: '250.00', soldOut: false, optionGroups: [] }],
  ...over,
});
const WIRE = {
  categories: [
    { id: 'c1', name: 'Meats' },
    { id: 'c2', name: 'Drinks' },
  ],
  items: [wireItem({ id: 'd1', name: 'Cola', categoryId: 'c2', variants: [{ id: 'v9', label: null, price: '80.00', soldOut: false, optionGroups: [] }] }), wireItem()],
  refills: [wireItem({ id: 'r1', name: 'Rice refill', kind: 'refill', categoryId: 'c1', variants: [{ id: 'v8', label: null, price: null, soldOut: false, optionGroups: [] }] })],
} as unknown as Parameters<typeof menuItemsFromWire>[0];

afterEach(() => vi.unstubAllGlobals());

describe('T-722 the live menu on the phone', () => {
  it('cards follow the ERP category order, then a Refills section; a refill shows no price [kills: category order, refills mixed in]', () => {
    const items = menuItemsFromWire(WIRE);
    expect(items.map((i) => `${i.category}:${i.name}`)).toEqual(['Meats:Pork belly', 'Drinks:Cola', `${REFILLS_CATEGORY}:Rice refill`]);
    expect(items.find((i) => i.id === 'r1')).toMatchObject({ kind: 'refill', price: '0.00' });
  });
  it('the card price is the first size that is not sold out; an item with every size sold out stays, flagged [kills: sold-out size priced]', () => {
    const sizes = [
      { id: 'a', label: 'S', price: '100.00', soldOut: true, optionGroups: [] },
      { id: 'b', label: 'L', price: '150.00', soldOut: false, optionGroups: [] },
    ];
    const item = menuItemsFromWire({ ...WIRE, items: [wireItem({ variants: sizes })], refills: [] } as never)[0]!;
    expect(item.price).toBe('150.00');
    expect(item.variants!.map((x) => x.soldOut)).toEqual([true, false]);
    const only = [{ id: 'a', label: null, price: '99.00', soldOut: true, optionGroups: [] }];
    const all = menuItemsFromWire({ ...WIRE, items: [wireItem({ soldOut: true, variants: only })], refills: [] } as never)[0]!;
    expect(all).toMatchObject({ soldOut: true, price: '99.00' });
  });
  it('getMenu GETs /api/diner/menu with cookies, no caching, and maps the answer [kills: wrong route or method]', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, menu: WIRE }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const r = await createHttpCustomerData('').getMenu('s');
    expect(r.ok && r.value.length).toBe(3);
    expect(f.mock.calls[0]![0]).toBe('/api/diner/menu');
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' });
  });
  it('getMenuHash reads /api/diner/menu/hash [kills: hash from the wrong place]', async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, hash: 'abc' }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    expect(await createHttpCustomerData('').getMenuHash('s')).toEqual({ ok: true, value: 'abc' });
    expect(f.mock.calls[0]![0]).toBe('/api/diner/menu/hash');
  });
  it('getMenuWithHash fetches /api/diner/menu once and returns items, atomic hash, and trimmed packageName (null when absent)', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, menu: { ...WIRE, hash: 'h123', packageName: '  Unli Samgyup  ' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, menu: WIRE }), { status: 200 }));
    vi.stubGlobal('fetch', f);
    const client = createHttpCustomerData('');
    const first = await client.getMenuWithHash!('s');
    expect(first.ok && first.value.items.length).toBe(3);
    expect(first.ok && first.value.hash).toBe('h123');
    expect(first.ok && first.value.packageName).toBe('Unli Samgyup');
    const second = await client.getMenuWithHash!('s');
    expect(second.ok && second.value.hash).toBeNull();
    expect(second.ok && second.value.packageName).toBeNull();
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0]![0]).toBe('/api/diner/menu');
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' });
  });
  it('a refusal returns the server sentence and no menu; an unreachable server says so, never a fixture [kills: made-up prices]', async () => {
    const ended = 'This table code has ended. Ask your server for a new slip.';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: ended }), { status: 410 })));
    expect(await createHttpCustomerData('').getMenu('s')).toEqual({ ok: false, reason: ended, ended: true });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await createHttpCustomerData('').getMenu('s')).toEqual({ ok: false, reason: 'Could not reach the server. Check your connection and try again.' });
  });
});
