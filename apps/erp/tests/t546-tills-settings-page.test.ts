import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-546 (planner ruling 1) - the SAME Tills section on `/settings/pos-tablet`, for a store's manager, scoped to their store. Data layer mocked, markup asserted.
 *   - a manager sees the Tills section for each store they may pair at, built from the one TillsSection component (forms come back to this page: returnTo);
 *   - a cashier (no store holds pair_pos_tablet for them) gets no Tills section, and a person the route refuses gets the refusal and nothing is loaded;
T-667 S5: the page is /settings/tablets; the One-tablet-per-store sentence is gone.
 * The write side (a manager adds a till, links it, sets the printer; another store's manager and a cashier are refused) is t546-pos-tills-actions.test.ts.
 */
const MINE = { id: 'store-1', name: 'SharEat Lipa', code: 'LIPA' };
const H: { allowed: boolean; stores: unknown[]; loadedFor: string[] } = { allowed: true, stores: [MINE], loadedFor: [] };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tablets', // T-582: Add a cash register is a FormModal, which reads the address
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('../src/lib/flash', () => ({ withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('../src/lib/page-access', () => ({
  requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'mgr-1' }, refusal: H.allowed ? null : 'REFUSED' })),
}));
vi.mock('../src/lib/store-scope', async () => ({
  // T-771 S2: the page asks storeListScope; here it is the same gate as the mocked requirePageAccess, with no store narrowing.
  storeListScope: async (route: string) => {
    const { requirePageAccess } = await import('../src/lib/page-access');
    const r = await requirePageAccess(route);
    return r.refusal ? { refusal: r.refusal } : { actor: r.actor, stores: [], all: true, storeId: undefined, storeIds: undefined };
  },
}));
vi.mock('../src/app/staff/lib', async () => ({ staffStoresFor: vi.fn(async () => H.stores), rosterForStore: vi.fn(async () => []), withOrgPrincipal: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn({})) }));
vi.mock('../src/app/expenses/lib', async () => ({ withOrgPrincipal: vi.fn(async (_org: string, fn: (tx: unknown) => unknown) => fn({})) }));
// T-676: the page also reads who is signed in and the cashier limit (fake tx here: both are stubbed).
vi.mock('@shareat/db', async (orig) => {
  const real = await orig<typeof import('@shareat/db')>();
  return { ...real, posTabletPairingsRepo: { listForStores: vi.fn(async () => []), PAIRING_IDLE_DAYS: 30 }, sessionsRepo: { ...real.sessionsRepo, listLiveCashierSessionsForStore: vi.fn(async () => []) }, posV2Repo: { ...real.posV2Repo, listPersonNames: vi.fn(async () => new Map()), getMaxCashierSessions: vi.fn(async () => undefined) } };
});
vi.mock('../src/app/settings/pos-tablet/actions', () => ({ pairPosTabletAction: vi.fn(), unpairPosTabletAction: vi.fn() }));
vi.mock('../src/app/settings/tablets/actions', () => ({ editTabletAction: vi.fn(), setTabletPosAction: vi.fn(), setCashierLimitAction: vi.fn() }));
vi.mock('../src/app/settings/tablets/link-actions', () => ({ startTabletLinkAction: vi.fn(), tabletLinkStatusAction: vi.fn(), approveTabletLinkAction: vi.fn(), declineTabletLinkAction: vi.fn() }));
vi.mock('../src/app/staff/actions', () => ({ issuePinAction: vi.fn() }));
vi.mock('../src/app/attendance/terminals/lib', () => ({ terminalsForStore: vi.fn(async () => []) }));
vi.mock('@shareat/auth', async (orig) => ({ ...(await orig<typeof import('@shareat/auth')>()), can: vi.fn(async () => false) }));
vi.mock('../src/app/admin/pos-tablets/actions', () => ({ createTillAction: vi.fn(), linkTillAction: vi.fn(), setTillPrinterAction: vi.fn() }));
vi.mock('../src/app/admin/pos-tablets/lib', async (orig) => {
  const actual = await orig<typeof import('../src/app/admin/pos-tablets/lib')>();
  return {
    ...actual,
    loadPosTablets: vi.fn(async () => ({ active: null, revoked: [], terminals: [] })), // T-655: the approval logins render on this page too
    loadTills: vi.fn(async (_actor: unknown, storeId: string) => {
      H.loadedFor.push(storeId);
      return { terminals: [{ id: 'till-1', terminalNo: 1, pairingId: null, pairingLabel: null, receiptCopies: 1 }], freePairings: [] };
    }),
  };
});

beforeAll(async () => {
  await import('../src/app/settings/tablets/page');
}, 120_000);

async function render(): Promise<string> {
  const Page = (await import('../src/app/settings/tablets/page')).default;
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve({}) })) as never);
}

beforeEach(() => {
  H.allowed = true;
  H.stores = [MINE];
  H.loadedFor = [];
});

describe('Tills on /settings/pos-tablet', () => {
  it('a manager gets the Tills section for their store, reading only that store, with forms that return to this page', async () => {
    const html = await render();
    expect(html).toContain('data-tills');
    expect(H.loadedFor).toEqual(['store-1']);
    expect(html).toContain('Cash register 1');
    expect(html).toMatch(/name="returnTo"[^>]*value="\/settings\/tablets"/);
    expect(html).not.toContain('value="/admin/pos-tablets"');
  });

  it('a person who may pair at no store (a cashier) gets no Tills section and nothing is loaded', async () => {
    H.stores = [];
    const html = await render();
    expect(html).not.toContain('data-tills');
    expect(H.loadedFor).toEqual([]);
  });

  it('a person the route refuses gets the refusal, not the page', async () => {
    H.allowed = false;
    expect(await render()).toBe('REFUSED');
    expect(H.loadedFor).toEqual([]);
  });
});
