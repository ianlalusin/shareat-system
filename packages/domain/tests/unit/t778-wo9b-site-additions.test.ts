import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteLiveStoreRow } from '@shareat/db';
import type { ProjectedStoreMenu } from '../../src/menu/project';

const mocks = vi.hoisted(() => ({
  photoFileOfItem: vi.fn(),
  signedUrl: vi.fn(),
  withSystemOrgPrincipal: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => fn({})),
}));

vi.mock('@shareat/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...actual,
    withSystemOrgPrincipal: mocks.withSystemOrgPrincipal,
    dinerMenuRepo: {
      ...actual.dinerMenuRepo,
      photoFileOfItem: mocks.photoFileOfItem,
    },
  };
});

vi.mock('../../src/files/driver', () => ({
  resolveStorageDriver: () => ({ signedUrl: mocks.signedUrl }),
}));

import { DINER_PHOTO_LINK_SECONDS } from '../../src/diner/menu-photo';
import { shopConfigFromStore, signSiteMenuPhoto, siteShopMenuAt, toPublicSiteStore } from '../../src/site';

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STORE_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ALC_PHOTO = '22222222-2222-4222-8222-222222222222';
const ITEM_ALC_NO_PHOTO = '33333333-3333-4333-8333-333333333333';
const ITEM_PKG = '44444444-4444-4444-8444-444444444444';
const ITEM_STORE_ONLY = '55555555-5555-4555-8555-555555555555';
const ITEM_OTHER_STORE = '66666666-6666-4666-8666-666666666666';

function mkStore(over: Partial<SiteLiveStoreRow> = {}): SiteLiveStoreRow {
  return {
    storeId: STORE_ID,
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
    lat: '13.946728',
    lng: '121.147722',
    contactPhone: '09171234567',
    serviceNote: 'Lipa proper',
    hasSettings: true,
    ...over,
  };
}

function mkProjected(): ProjectedStoreMenu {
  return {
    contentHash: 'h',
    nextChangeAt: null,
    menu: {
      schemaVersion: 2,
      storeId: STORE_ID,
      stations: [{ id: 'st-1', name: 'Grill', slaMinutes: 10, printOnOutage: false }],
      categories: [{ id: 'cat-1', name: 'A la carte', parentId: null, sortOrder: 1 }],
      notOnPos: [],
      items: [
        {
          id: ITEM_ALC_PHOTO,
          categoryId: 'cat-1',
          name: 'Samgyup Bento',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 1,
          stationId: 'st-1',
          variants: [
            {
              id: 'v-1',
              label: 'Regular',
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '180.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '215.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        {
          id: ITEM_ALC_NO_PHOTO,
          categoryId: 'cat-1',
          name: 'Plain Rice',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 2,
          stationId: 'st-1',
          variants: [
            {
              id: 'v-2',
              label: null,
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '40.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '50.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        {
          id: ITEM_PKG,
          categoryId: 'cat-1',
          name: 'Unli Set',
          description: null,
          itemType: 'package',
          soldALaCarte: false,
          soldInPackageSession: false,
          dinerOrderable: false,
          sortOrder: 3,
          stationId: 'st-1',
          variants: [
            {
              id: 'v-3',
              label: 'Per head',
              isDefault: true,
              sortOrder: 1,
              refillItemIds: [],
              optionGroups: [],
              channels: {
                store: { orderable: true, amount: '599.00', bundleHeads: null, extraHeadAmount: null },
                online: { orderable: true, amount: '699.00', bundleHeads: null, extraHeadAmount: null },
              },
            },
          ],
        },
        {
          id: ITEM_STORE_ONLY,
          categoryId: 'cat-1',
          name: 'Dine-in Soup',
          description: null,
          itemType: 'a_la_carte',
          soldALaCarte: true,
          soldInPackageSession: true,
          dinerOrderable: true,
          sortOrder: 4,
          stationId: 'st-1',
          variants: [
            {
              id: 'v-4',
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
      ],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.photoFileOfItem.mockResolvedValue({ storagePath: 'menu/bento.webp', contentType: 'image/webp' });
  mocks.signedUrl.mockResolvedValue('https://files.example/signed-bento');
});

describe('T-778 WO-9b Part A — public store coords, walletEnabled, and site menu photo', () => {
  it('exposes lat and lng as numbers on PublicSiteStore, or null when missing', () => {
    const now = new Date('2026-12-27T06:00:00.000Z');
    const withCoords = toPublicSiteStore(mkStore(), now);
    expect(withCoords.lat).toBe(13.946728);
    expect(withCoords.lng).toBe(121.147722);

    const withoutCoords = toPublicSiteStore(mkStore({ lat: null, lng: null }), now);
    expect(withoutCoords.lat).toBeNull();
    expect(withoutCoords.lng).toBeNull();
  });

  it('exposes walletEnabled boolean in shop config and never wallet name or number', async () => {
    const cfgOn = shopConfigFromStore(mkStore(), true);
    expect(cfgOn.walletEnabled).toBe(true);
    expect('walletName' in cfgOn).toBe(false);
    expect('walletNumber' in cfgOn).toBe(false);

    const cfgOff = shopConfigFromStore(mkStore(), false);
    expect(cfgOff.walletEnabled).toBe(false);

    const menu = await siteShopMenuAt(mkStore(), new Date(), async () => ({
      projected: mkProjected(),
      marks: [],
      photos: new Map(),
      walletEnabled: true,
    }));
    expect(menu.config.walletEnabled).toBe(true);
  });

  it('signs a photo for an online a-la-carte item in the store menu for 120s', async () => {
    const photos = new Map([
      [ITEM_ALC_PHOTO, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_PKG, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_STORE_ONLY, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_OTHER_STORE, new Date('2026-12-20T00:00:00.000Z')],
    ]);
    const load = async () => ({ projected: mkProjected(), marks: [], photos, walletEnabled: false });

    const ok = await signSiteMenuPhoto(ORG_ID, mkStore(), ITEM_ALC_PHOTO, load);
    expect(ok).toEqual({ url: 'https://files.example/signed-bento', expiresInSeconds: DINER_PHOTO_LINK_SECONDS });
    expect(DINER_PHOTO_LINK_SECONDS).toBe(120);
    expect(mocks.signedUrl).toHaveBeenCalledWith('menu/bento.webp', 120);
  });

  it('refuses (null) an item of another store, a package, an item not sold online, no photo, bad id, or closed store', async () => {
    const photos = new Map([
      [ITEM_ALC_PHOTO, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_PKG, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_STORE_ONLY, new Date('2026-12-20T00:00:00.000Z')],
      [ITEM_OTHER_STORE, new Date('2026-12-20T00:00:00.000Z')],
    ]);
    const load = async () => ({ projected: mkProjected(), marks: [], photos, walletEnabled: false });

    for (const badId of [ITEM_OTHER_STORE, ITEM_PKG, ITEM_STORE_ONLY, ITEM_ALC_NO_PHOTO, 'not-a-uuid', '']) {
      expect(await signSiteMenuPhoto(ORG_ID, mkStore(), badId, load), badId).toBeNull();
    }
    expect(await signSiteMenuPhoto(ORG_ID, mkStore({ openMode: 'closed' }), ITEM_ALC_PHOTO, load)).toBeNull();
    expect(mocks.photoFileOfItem).not.toHaveBeenCalled();
    expect(mocks.signedUrl).not.toHaveBeenCalled();
  });
});
