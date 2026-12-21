import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-582 - the POS tablets page as cards (T-655: now `/settings/pos-tablet`). Data layer mocked, markup asserted. T-667 S4 deleted the approval-login cards (and their lock pill);
 * what is left here is the cash-register cards.
 */
const STORE = { id: 'store-1', name: 'SharEat Lipa', code: 'LIPA' };
const H: { view: Record<string, unknown>; tills: Record<string, unknown> } = { view: {}, tills: {} };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tablets',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('../src/lib/flash', () => ({ withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('../src/lib/page-access', () => ({ requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'admin-1' }, refusal: null })) }));
vi.mock('../src/lib/store-scope', async () => ({
  // T-771 S2: the page asks storeListScope; here it is the same gate as the mocked requirePageAccess, with no store narrowing.
  storeListScope: async (route: string) => {
    const { requirePageAccess } = await import('../src/lib/page-access');
    const r = await requirePageAccess(route);
    return r.refusal ? { refusal: r.refusal } : { actor: r.actor, stores: [], all: true, storeId: undefined, storeIds: undefined };
  },
}));
vi.mock('../src/app/staff/lib', async () => ({ staffStoresFor: vi.fn(async () => [STORE]), rosterForStore: vi.fn(async () => []), withOrgPrincipal: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn({})) }));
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
vi.mock('../src/app/admin/pos-tablets/actions', () => ({ registerTabletAction: vi.fn(), revokeTabletAction: vi.fn(), clearLockAction: vi.fn(), createTillAction: vi.fn(), linkTillAction: vi.fn(), setTillPrinterAction: vi.fn(), savePresetAction: vi.fn(), retirePresetAction: vi.fn(), createChargeOptionAction: vi.fn(), updateChargeOptionAction: vi.fn(), setChargeOptionStatusAction: vi.fn(), setStoreChargeAction: vi.fn(), addTablesAction: vi.fn(), retireTableAction: vi.fn(), renameTableAction: vi.fn() }));
vi.mock('../src/app/admin/pos-tablets/lib', async (orig) => {
  const actual = await orig<typeof import('../src/app/admin/pos-tablets/lib')>();
  return { ...actual, loadTills: vi.fn(async () => H.tills), loadCopyStores: vi.fn(async () => null), loadDiscounts: vi.fn(async () => ({ presets: [], canManage: false })), loadChargeOptions: vi.fn(async () => ({ options: [], canManage: false })), loadStoreCharges: vi.fn(async () => ({ rows: [], canManage: false })), loadTables: vi.fn(async () => ({ active: [], retired: [], canManage: false })), // T-634 // T-633 // T-627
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
  H.tills = { terminals: [], freePairings: [] };
  H.view = {};
});

describe('T-582 cash registers say cash register, as cards', () => {
  it('words a person reads', async () => {
    H.tills = { terminals: [{ id: 'till-1', terminalNo: 1, pairingId: null, pairingLabel: null, receiptCopies: 1 }], freePairings: [] };
    const html = await render();
    const s = html.slice(html.indexOf('data-tills') + 'data-tills'.length); // the data-tills hook is a code name and stays
    expect(s).toContain('Cash register 1');
    expect(s).toContain('No tablet');
    expect(s).toContain('aria-label="Tablet for cash register 1"');
    expect(s).toContain('Cash register number (1 to 99)');
    expect(s.replace(/<[^>]*>/g, ' ')).not.toMatch(/\btills?\b/i); // words only: ids like till-1 are code
    expect(s.match(/aria-label="[^"]*"/g)!.join(' ')).not.toMatch(/\btills?\b/i);
  });
});
