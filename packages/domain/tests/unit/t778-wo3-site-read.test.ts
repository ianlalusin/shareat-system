import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { SiteLiveStoreRow } from '@shareat/db';
import type { ProjectedStoreMenu } from '../../src/menu/project';
import {
  buildPackagesFeedFromProjection,
  buildShopMenuFromProjection,
  filterLiveSiteStores,
  haversineKm,
  isStoreOpenNow,
  isWithinRadiusKm,
  priceQuoteFromShopMenu,
  shopConfigFromStore,
  siteShopMenuAt,
  type SiteShopMenu,
} from '../../src/site';

function mkStoreRow(over: Partial<SiteLiveStoreRow> = {}): SiteLiveStoreRow {
  return {
    storeId: '11111111-1111-4111-8111-111111111111',
    code: 'LIPA',
    name: 'Lipa',
    timezone: 'Asia/Manila',
    liveFrom: '2026-12-01',
    openMode: 'open',
    opensAt: '10:00:00',
    closesAt: '22:00:00',
    pickupOn: true,
    deliveryOn: true,
    deliveryFee: '50.00',
    deliveryRadiusKm: null,
    minOrder: null,
    prepMinutes: 30,
    lat: '13.941100',
    lng: '121.163100',
    contactPhone: '09171234567',
    serviceNote: 'Lipa city proper',
    hasSettings: true,
    ...over,
  };
}

function mkProjectedMenu(): ProjectedStoreMenu {
  return {
    contentHash: 'hash',
    nextChangeAt: null,
    menu: {
      schemaVersion: 2,
      storeId: '11111111-1111-4111-8111-111111111111',
      stations: [{ id: 'st-1', name: 'Grill', slaMinutes: 10, printOnOutage: false }],
      categories: [
        { id: 'cat-pkg', name: 'Packages', parentId: null, sortOrder: 1 },
        { id: 'cat-alc', name: 'A la carte', parentId: null, sortOrder: 2 },
        { id: 'cat-ref', name: 'Refills', parentId: null, sortOrder: 3 },
      ],
      notOnPos: [],
      items: [
        // 1. Package (must NEVER appear in shop menu; MUST appear in packages feed on store channel).
        {
          id: 'item-pkg',
          categoryId: 'cat-pkg',
          name: 'Unli Samgyup',
          description: 'All you can eat',
          itemType: 'package',
          soldALaCarte: false,
          soldInPackageSession: false,
          dinerOrderable: false,
          sortOrder: 1,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-pkg-head',
              label: 'Per head',
              isDefault: true,
              sortOrder: 1,
              refillItemIds: ['item-refill'],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '599.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '699.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
            {
              id: 'var-pkg-bundle',
              label: 'Group of 4',
              isDefault: false,
              sortOrder: 2,
              refillItemIds: ['item-refill'],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '2200.00', bundleHeads: 4, extraHeadAmount: '550.00' },
                online: { orderable: false, notOffered: 'no_offer' },
              },
            },
          ],
        },
        // 2. Refill (must NEVER appear in shop menu or packages feed).
        {
          id: 'item-refill',
          categoryId: 'cat-ref',
          name: 'Pork Refill',
          description: null,
          itemType: 'refill',
          soldALaCarte: false,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 1,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-refill',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '0.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '50.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        // 3. A-la-carte with BOTH store and online price + required option group with online value -> MUST appear with ONLINE price.
        {
          id: 'item-bento',
          categoryId: 'cat-alc',
          name: 'Samgyup Bento',
          description: 'Pork belly rice bowl',
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 1,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-bento-reg',
              label: 'Regular',
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [
                {
                  id: 'grp-dip',
                  name: 'Dip',
                  selectionMode: 'single',
                  minSelections: 1,
                  maxSelections: 1,
                  values: [
                    {
                      id: 'opt-cheese',
                      name: 'Cheese',
                      sortOrder: 1,
                      channels: {
                        store: { orderable: true, priceDelta: '10.00' },
                        online: { orderable: true, priceDelta: '15.00' },
                      },
                    },
                    {
                      id: 'opt-store-only-dip',
                      name: 'House Dip (dine-in)',
                      sortOrder: 2,
                      channels: {
                        store: { orderable: true, priceDelta: '0.00' },
                        online: { orderable: false, notOffered: 'no_offer' },
                      },
                    },
                  ],
                },
              ],
              channels: {
                store: { orderable: true, amount: '180.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '215.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        // 4. A-la-carte store-only (no online offer) -> MUST be excluded.
        {
          id: 'item-store-only',
          categoryId: 'cat-alc',
          name: 'Dine-in Soup',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 2,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-soup',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '120.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: false, notOffered: 'no_offer' },
              },
            },
          ],
        },
        // 5. A-la-carte withdrawn online -> MUST be excluded.
        {
          id: 'item-withdrawn',
          categoryId: 'cat-alc',
          name: 'Withdrawn Wings',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 3,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-wings',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '190.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: false, notOffered: 'withdrawn' },
              },
            },
          ],
        },
        // 6. A-la-carte whose required option group has NO online-offered value -> MUST be dropped.
        {
          id: 'item-missing-req-opt',
          categoryId: 'cat-alc',
          name: 'Unlisted Required Dip Meal',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 4,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-unlisted-req',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [
                {
                  id: 'grp-req-none',
                  name: 'Required Sauce',
                  selectionMode: 'single',
                  minSelections: 1,
                  maxSelections: 1,
                  values: [
                    {
                      id: 'opt-none-online',
                      name: 'Sauce A',
                      sortOrder: 1,
                      channels: {
                        store: { orderable: true, priceDelta: '0.00' },
                        online: { orderable: false, notOffered: 'no_offer' },
                      },
                    },
                  ],
                },
              ],
              channels: {
                store: { orderable: true, amount: '200.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '240.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        // 7. A-la-carte sold out today -> MUST stay in list with soldOut: true.
        {
          id: 'item-soldout',
          categoryId: 'cat-alc',
          name: 'Beef Ramyun',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 5,
          stationId: 'st-1',
          variants: [
            {
              id: 'var-ramyun',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '160.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '195.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
      ],
    },
  };
}

describe('T-778 WO-3 — store open-now & live_from filter', () => {
  it('open_mode: no row = closed, open = open, closed = closed, auto checks Manila hours including overnight', () => {
    // 2026-12-23 14:30 Manila = 06:30 UTC
    const afternoonManila = new Date('2026-12-23T06:30:00.000Z');
    // 2026-12-23 23:30 Manila = 15:30 UTC
    const lateNightManila = new Date('2026-12-23T15:30:00.000Z');
    // 2026-12-24 01:15 Manila = 2026-12-23 17:15 UTC
    const afterMidnightManila = new Date('2026-12-23T17:15:00.000Z');
    // 2026-12-24 03:00 Manila = 2026-12-23 19:00 UTC
    const earlyMorningManila = new Date('2026-12-23T19:00:00.000Z');

    expect(isStoreOpenNow({ hasSettings: false, openMode: null, opensAt: null, closesAt: null }, afternoonManila)).toBe(false);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'open', opensAt: null, closesAt: null }, afternoonManila)).toBe(true);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'closed', opensAt: '00:00', closesAt: '23:59' }, afternoonManila)).toBe(false);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: null, closesAt: null }, afternoonManila)).toBe(false);

    // Same-day window 10:00..22:00 Manila
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '10:00:00', closesAt: '22:00:00' }, afternoonManila)).toBe(true);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '10:00:00', closesAt: '22:00:00' }, lateNightManila)).toBe(false);

    // Overnight window 17:00..02:00 Manila
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '17:00:00', closesAt: '02:00:00' }, afternoonManila)).toBe(false);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '17:00:00', closesAt: '02:00:00' }, lateNightManila)).toBe(true);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '17:00:00', closesAt: '02:00:00' }, afterMidnightManila)).toBe(true);
    expect(isStoreOpenNow({ hasSettings: true, openMode: 'auto', opensAt: '17:00:00', closesAt: '02:00:00' }, earlyMorningManila)).toBe(false);
  });

  it('stores list flips automatically with live_from and never exposes wallet fields', () => {
    const lipa = mkStoreRow({ code: 'LIPA', liveFrom: '2026-12-23' });
    const malvar = mkStoreRow({ storeId: '22222222-2222-4222-8222-222222222222', code: 'MALVAR', name: 'Malvar', liveFrom: '2026-12-24' });
    // 2026-12-23 12:00 Manila
    const dec23 = new Date('2026-12-23T04:00:00.000Z');
    // 2026-12-24 12:00 Manila
    const dec24 = new Date('2026-12-24T04:00:00.000Z');

    const on23 = filterLiveSiteStores([lipa, malvar], dec23);
    expect(on23.map((s) => s.code)).toEqual(['LIPA']);
    expect('walletName' in on23[0]!).toBe(false);
    expect('walletNumber' in on23[0]!).toBe(false);

    const on24 = filterLiveSiteStores([lipa, malvar], dec24);
    expect(on24.map((s) => s.code)).toEqual(['LIPA', 'MALVAR']);
  });
});

describe('T-778 WO-3 — shop menu & packages feed projection', () => {
  it('shop menu includes only online-offered a-la-carte items with online prices, drops packages/refills/store-only/withdrawn/unlisted-required-group, and flags sold-out', () => {
    const photoAt = new Date('2026-12-20T00:00:00.000Z');
    const { categories, items } = buildShopMenuFromProjection(
      mkProjectedMenu(),
      [{ menuItemId: 'item-soldout', variantId: null }],
      new Map([['item-bento', photoAt]]),
    );

    expect(items.map((i) => i.id)).toEqual(['item-bento', 'item-soldout']);
    expect(categories.map((c) => c.id)).toEqual(['cat-alc']);

    const bento = items[0]!;
    expect(bento.soldOut).toBe(false);
    expect(bento.photoVersion).toBe(String(photoAt.getTime()));
    expect(bento.variants[0]!.price).toBe('215.00'); // online price, NOT 180.00 store price
    expect(bento.variants[0]!.optionGroups[0]!.values).toEqual([
      { id: 'opt-cheese', name: 'Cheese', priceDelta: '15.00' }, // online delta, NOT store-only dip
    ]);

    const ramyun = items[1]!;
    expect(ramyun.soldOut).toBe(true);
    expect(ramyun.variants[0]!.soldOut).toBe(true);
    expect(ramyun.variants[0]!.price).toBe('195.00');
  });

  it('packages feed reads only package items on the store channel (per-head and bundle)', () => {
    const feed = buildPackagesFeedFromProjection(mkProjectedMenu());
    expect(feed).toHaveLength(1);
    expect(feed[0]!.name).toBe('Unli Samgyup');
    expect(feed[0]!.variants).toEqual([
      { id: 'var-pkg-head', label: 'Per head', isDefault: true, pricingMode: 'per_head', price: '599.00', bundleHeads: null, extraHeadAmount: null, hours: [] },
      { id: 'var-pkg-bundle', label: 'Group of 4', isDefault: false, pricingMode: 'bundle', price: '2200.00', bundleHeads: 4, extraHeadAmount: '550.00', hours: [] },
    ]);
  });

  it('a package sold only at certain hours keeps its store price outside them, with its hours', () => {
    const projected = mkProjectedMenu();
    const variant = projected.menu.items[0]!.variants[0]!;
    const priced = (amount: string) => ({ orderable: true as const, amount, bundleHeads: null, extraHeadAmount: null });
    const none = { orderable: false as const, notOffered: 'no_offer' as const };
    variant.channels.store = { orderable: false, notOffered: 'outside_hours', availableFrom: '11:00' };
    variant.slots = [
      { daypartId: 'dp-dinner', store: priced('699.00'), online: none },
      { daypartId: 'dp-lunch', store: priced('499.00'), online: none },
    ];
    projected.menu.hours = {
      timeZone: 'Asia/Manila',
      dayparts: [
        { id: 'dp-dinner', days: [5, 6], start: '17:00', end: '22:00' },
        { id: 'dp-lunch', days: [1, 2], start: '11:00', end: '14:00' },
      ],
    };

    const daypartNames = new Map([['dp-lunch', 'Lunch'], ['dp-dinner', 'Dinner']]);
    const head = buildPackagesFeedFromProjection({ ...projected, daypartNames })[0]!.variants[0]!;
    expect(buildPackagesFeedFromProjection(projected)[0]!.variants[0]!.hours.map((h) => h.name)).toEqual(["", ""]);
    expect(head.price).toBe('499.00');
    expect(head.hours).toEqual([
      { name: 'Lunch', days: [1, 2], start: '11:00', end: '14:00', price: '499.00' },
      { name: 'Dinner', days: [5, 6], start: '17:00', end: '22:00', price: '699.00' },
    ]);
  });

  it('drops a dish not sold a la carte and one with no kitchen station', () => {
    const projected = mkProjectedMenu();
    projected.menu.items.find((i) => i.id === 'item-bento')!.soldALaCarte = false;
    projected.menu.items.find((i) => i.id === 'item-soldout')!.stationId = null;
    expect(buildShopMenuFromProjection(projected, [], new Map()).items).toEqual([]);
  });

  it('a closed store is answered empty without loading its menu', async () => {
    const load = vi.fn(async () => ({ projected: mkProjectedMenu(), marks: [], photos: new Map<string, Date>() }));
    const shut = await siteShopMenuAt(mkStoreRow({ openMode: 'closed' }), new Date(), load);
    expect(shut).toMatchObject({ open: false, categories: [], items: [] });
    expect(load).not.toHaveBeenCalled();

    const open = await siteShopMenuAt(mkStoreRow({ openMode: 'open' }), new Date(), load);
    expect(open.items.length).toBeGreaterThan(0);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('T-778 WO-3 — server quote pricing and guards', () => {
  function mkShopMenu(storeOver: Partial<SiteLiveStoreRow> = {}, open = true): SiteShopMenu {
    const store = mkStoreRow(storeOver);
    const { categories, items } = buildShopMenuFromProjection(
      mkProjectedMenu(),
      [{ menuItemId: 'item-soldout', variantId: null }],
      new Map(),
    );
    return {
      ok: true,
      open,
      storeId: store.storeId,
      storeCode: store.code,
      storeName: store.name,
      currency: 'PHP',
      hash: 'h',
      categories,
      items,
      config: shopConfigFromStore(store),
    };
  }

  it('prices from online offers + option deltas + server delivery fee; skips null minOrder and null radius', () => {
    const menu = mkShopMenu({ deliveryFee: '50.00', minOrder: null, deliveryRadiusKm: null });
    const q = priceQuoteFromShopMenu(menu, { lat: 13.9411, lng: 121.1631 }, {
      fulfilment: 'delivery',
      lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 2, optionValueIds: ['opt-cheese'] }],
    });
    // (215.00 + 15.00) * 2 = 460.00 + 50.00 fee = 510.00
    expect(q.subtotal).toBe('460.00');
    expect(q.deliveryFee).toBe('50.00');
    expect(q.total).toBe('510.00');
    expect(q.distanceKm).toBeNull();
  });

  it('refuses closed store, sold-out item, package item, missing required option, below minOrder, missing pin when radius set, and outside radius', () => {
    const openMenu = mkShopMenu({ deliveryFee: '50.00', minOrder: '300.00', deliveryRadiusKm: '5.00' });
    const closedMenu = mkShopMenu({}, false);
    const lipa = { lat: 13.9411, lng: 121.1631 };

    const expectUserRefusal = (fn: () => unknown, pattern: RegExp) => {
      try {
        fn();
        expect.fail(`expected refusal matching ${pattern}`);
      } catch (err) {
        const msg = (err as { userMessage?: string; message?: string }).userMessage ?? (err as Error).message;
        expect(msg).toMatch(pattern);
      }
    };

    // Closed
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(closedMenu, lipa, {
          fulfilment: 'pickup',
          lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 1, optionValueIds: ['opt-cheese'] }],
        }),
      /closed/i,
    );

    // Package item refused
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'pickup',
          lines: [{ menuItemId: 'item-pkg', variantId: 'var-pkg-head', quantity: 1 }],
        }),
      /not available/i,
    );

    // Sold out refused
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'pickup',
          lines: [{ menuItemId: 'item-soldout', variantId: 'var-ramyun', quantity: 1 }],
        }),
      /sold out/i,
    );

    // Missing required option refused
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'pickup',
          lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 2, optionValueIds: [] }],
        }),
      /Dip/i,
    );

    // Below minOrder (230.00 < 300.00) refused
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'pickup',
          lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 1, optionValueIds: ['opt-cheese'] }],
        }),
      /Minimum order/i,
    );

    // Delivery with radius set but NO customer pin -> refused asking for pin
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'delivery',
          lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 2, optionValueIds: ['opt-cheese'] }],
        }),
      /pin/i,
    );

    // Delivery outside 5 km radius (Manila ~75 km away) -> refused
    expectUserRefusal(
      () =>
        priceQuoteFromShopMenu(openMenu, lipa, {
          fulfilment: 'delivery',
          lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 2, optionValueIds: ['opt-cheese'] }],
          geoLat: 14.5995,
          geoLng: 120.9842,
        }),
      /outside/i,
    );

    // Delivery inside 5 km radius (~1.1 km away) -> accepted
    const ok = priceQuoteFromShopMenu(openMenu, lipa, {
      fulfilment: 'delivery',
      lines: [{ menuItemId: 'item-bento', variantId: 'var-bento-reg', quantity: 2, optionValueIds: ['opt-cheese'] }],
      geoLat: 13.95,
      geoLng: 121.165,
    });
    expect(ok.total).toBe('510.00');
    expect(ok.distanceKm).toBeGreaterThan(0);
    expect(ok.distanceKm!).toBeLessThan(5);
    expect(haversineKm(lipa, lipa)).toBe(0);
    expect(isWithinRadiusKm(4.99, '5.00')).toBe(true);
    expect(isWithinRadiusKm(5.01, '5.00')).toBe(false);
    expect(isWithinRadiusKm(5, '5.00')).toBe(true);
    expect(isWithinRadiusKm(5.004, '5.00')).toBe(false);
  });
});

describe('T-778 WO-3 — migration 0362 static shape guard', () => {
  const sql = readFileSync(path.resolve(__dirname, '../../../db/migrations/0362_site_store_settings.sql'), 'utf8');

  it('starts with lock_timeout, carries exact finite checks, delivery/radius checks, RLS, restricted shareat_site grant without updated_by, and security_barrier view without wallet', () => {
    expect(sql.replace(/^(--[^\n]*\n|\s)+/, '')).toMatch(/^SET LOCAL lock_timeout = '5s';/);
    for (const col of ['delivery_fee', 'delivery_radius_km', 'min_order', 'lat', 'lng']) {
      expect(sql).toContain(`"site_store_settings_${col}_finite_check" CHECK ("${col}" > '-Infinity'::numeric AND "${col}" < 'Infinity'::numeric)`);
    }
    expect(sql).toContain('site_store_settings_delivery_requires_fee_check');
    expect(sql).toContain('site_store_settings_radius_requires_coords_check');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY "site_store_settings_site_own_store" ON "site_store_settings" AS RESTRICTIVE FOR SELECT TO "shareat_site"');

    // shareat_site grant must not include updated_by
    const siteGrant = /GRANT SELECT \(([\s\S]*?)\) ON "site_store_settings" TO "shareat_site";/.exec(sql);
    expect(siteGrant).not.toBeNull();
    expect(siteGrant![1]).not.toContain('updated_by');

    // site_live_stores view must be security_barrier and never expose wallet_name, wallet_number, or updated_by
    const viewBlock = /CREATE VIEW "site_live_stores" WITH \(security_barrier\) AS([\s\S]*?);/.exec(sql);
    expect(viewBlock).not.toBeNull();
    expect(viewBlock![1]).not.toContain('wallet_name');
    expect(viewBlock![1]).not.toContain('wallet_number');
    expect(viewBlock![1]).not.toContain('updated_by');
  });
});
