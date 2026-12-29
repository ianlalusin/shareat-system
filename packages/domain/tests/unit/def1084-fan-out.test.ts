import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  activeAdminPersonIds: vi.fn(),
  activeSuperAdminPersonIds: vi.fn(),
  grantStoreScope: vi.fn(),
  setActive: vi.fn(),
  insertStore: vi.fn(),
  getByCode: vi.fn(),
  listLocationTypes: vi.fn(),
  insertLocation: vi.fn(),
  insertLocationType: vi.fn(),
  seedStoreAccessDefaults: vi.fn(),
  seedStoreConfig: vi.fn(),
  listPositions: vi.fn(),
  anyDefaultAtStore: vi.fn(),
  countActiveAdmin: vi.fn(),
  manilaToday: vi.fn(),
}));

vi.mock('@shareat/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/auth')>();
  return { ...actual, authorize: mocks.authorize };
});

vi.mock('@shareat/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...actual,
    manilaToday: mocks.manilaToday,
    accessRepo: {
      ...actual.accessRepo,
      activeAdminPersonIds: mocks.activeAdminPersonIds,
      activeSuperAdminPersonIds: mocks.activeSuperAdminPersonIds,
      grantStoreScope: mocks.grantStoreScope,
    },
    storesRepo: {
      ...actual.storesRepo,
      setActive: mocks.setActive,
      insertStore: mocks.insertStore,
      getByCode: mocks.getByCode,
    },
    stockLocationsRepo: {
      ...actual.stockLocationsRepo,
      listLocationTypes: mocks.listLocationTypes,
      insertLocation: mocks.insertLocation,
      insertLocationType: mocks.insertLocationType,
    },
    positionDefaultsRepo: {
      ...actual.positionDefaultsRepo,
      anyDefaultAtStore: mocks.anyDefaultAtStore,
    },
    employmentRepo: {
      ...actual.employmentRepo,
      listPositions: mocks.listPositions,
    },
  };
});

import { reactivateStore } from '../../src/stores/service';

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUPER_ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const STORE_ID = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue(undefined);
  mocks.setActive.mockResolvedValue(undefined);
  mocks.activeAdminPersonIds.mockResolvedValue([ADMIN_ID]);
  mocks.activeSuperAdminPersonIds.mockResolvedValue([SUPER_ADMIN_ID, ADMIN_ID]);
  mocks.grantStoreScope.mockResolvedValue(undefined);
});

describe('DEF-1084 — fanStoreScopeToAdmins includes active super_admin of the same org', () => {
  it('reactivateStore fans fan_out scope to deduplicated active admin and super_admin ids without widening activeAdminPersonIds', async () => {
    const actor = { personId: SUPER_ADMIN_ID, orgId: ORG_ID };
    const res = await reactivateStore({} as never, actor, STORE_ID);

    expect(mocks.activeAdminPersonIds).toHaveBeenCalledWith(expect.anything(), ORG_ID);
    expect(mocks.activeSuperAdminPersonIds).toHaveBeenCalledWith(expect.anything(), ORG_ID);
    expect(res.scopedAdminIds).toEqual([ADMIN_ID, SUPER_ADMIN_ID]);
    expect(mocks.grantStoreScope).toHaveBeenCalledTimes(2);
    expect(mocks.grantStoreScope).toHaveBeenCalledWith(expect.anything(), {
      personId: ADMIN_ID,
      storeId: STORE_ID,
      grantedBy: SUPER_ADMIN_ID,
      source: 'fan_out',
    });
    expect(mocks.grantStoreScope).toHaveBeenCalledWith(expect.anything(), {
      personId: SUPER_ADMIN_ID,
      storeId: STORE_ID,
      grantedBy: SUPER_ADMIN_ID,
      source: 'fan_out',
    });
  });
});
