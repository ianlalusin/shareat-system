/**
 * T-742 audit N3 - /pos-fixes offers only the stores where the person can approve a correction (not every store of the org).
 * Page-level, with the access helpers stubbed: the page must ask `heldStoresFor(..., ['approve_pos_correction'])`, hand ONLY those stores on,
 * and an empty list is the normal no-access card, never a fall back to "all stores".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { heldStoresFor, viewingStoreFor, listPendingApprovals } = vi.hoisted(() => ({ heldStoresFor: vi.fn(), viewingStoreFor: vi.fn(), listPendingApprovals: vi.fn() }));
vi.mock('../src/lib/held-stores', () => ({ heldStoresFor }));
vi.mock('../src/lib/viewing-store-page', () => ({ viewingStoreFor }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: (_org: string, fn: (tx: unknown) => unknown) => fn({}), listStores: () => { throw new Error('the page must not list every store'); } }));
vi.mock('../src/lib/page-access', () => ({ requirePageAccess: async () => ({ actor: { orgId: 'org', personId: 'p' }, refusal: null }), StoreNotAvailable: () => null }));
vi.mock('@shareat/domain', () => ({ findSalesReceiptByNo: vi.fn(), listDayCloses: async () => ({ closes: [] }), listPendingApprovals, listPosQuarantine: async () => [], listWalletPaymentsToCheck: async () => ({ payments: [] }) }));
vi.mock('../src/app/pos-fixes/actions', () => ({ resendV1FixAction: vi.fn(), recordTenderCorrectionFixAction: vi.fn(), checkWalletPaymentFixAction: vi.fn(), decideApprovalFixAction: vi.fn() }));

import PosFixesPage from '../src/app/pos-fixes/page';
import { StoreNotAvailable } from '../src/lib/page-access';

beforeEach(() => {
  heldStoresFor.mockReset();
  viewingStoreFor.mockReset();
  listPendingApprovals.mockReset().mockResolvedValue([]);
});

describe('T-742 audit N3 - the /pos-fixes store picker', () => {
  it('asks for the stores held under approve_pos_correction and passes only those on [kills: listStores(orgId), every store offered]', async () => {
    heldStoresFor.mockResolvedValue([{ id: 'store-a', name: 'A' }]);
    viewingStoreFor.mockResolvedValue({ storeId: 'store-a' });
    await PosFixesPage({ searchParams: Promise.resolve({ store: 'store-b' }) });
    expect(heldStoresFor).toHaveBeenCalledWith(expect.anything(), expect.anything(), ['approve_pos_correction']);
    expect(viewingStoreFor).toHaveBeenCalledWith(expect.anything(), 'store-b', [{ id: 'store-a', name: 'A' }]);
  });

  it('no store where the person can approve: the no-access card, and nothing else is read [kills: a fallback to all stores]', async () => {
    heldStoresFor.mockResolvedValue([]);
    const out = (await PosFixesPage({ searchParams: Promise.resolve({}) })) as { type: unknown };
    expect(out.type).toBe(StoreNotAvailable);
    expect(listPendingApprovals).not.toHaveBeenCalled();
  });
});
