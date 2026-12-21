import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-505 - the approval logins (docs/tasks/505-erp-pos-tablet-links.md, tests P8 and P9). Data layer mocked, markup asserted.
 * P8: the route is mapped to `provision_clock_terminal`, sits in the Setup group right after "Clock terminals", and a person without the
 *     capability gets the refusal, not the page. P9: a store with no terminal person says what to do next and shows no register form.
 * T-655: the screen moved from `/admin/pos-tablets` (now only a permanent redirect) to ApprovalLoginsSection on `/settings/pos-tablet`; the markup tests render that page.
 * Also pinned: a locked tablet shows "Locked since" and one Clear button; an unlocked one shows "Not locked."; a store that already has an
 * active link warns "This replaces the tablet ending ...".
 */
import { ROUTE_CAPABILITY, capabilityForRoute } from '../src/lib/route-capability';
import { GROUPS } from '../src/components/nav';

const STORE = { id: 'store-1', name: 'SharEat Lipa', code: 'LIPA' };
const H: { allowed: boolean; view: Record<string, unknown> } = { allowed: true, view: {} };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tablets', // T-582: Register a tablet is a FormModal, which reads the address
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  permanentRedirect: (to: string) => { throw new Error(`permanentRedirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('../src/lib/flash', () => ({ withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('../src/lib/page-access', () => ({
  requirePageAccess: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'admin-1' }, refusal: H.allowed ? null : 'REFUSED' })),
}));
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
  return { ...actual, loadTills: vi.fn(async () => ({ terminals: [], freePairings: [] })), loadCopyStores: vi.fn(async () => null), loadDiscounts: vi.fn(async () => ({ presets: [], canManage: false })), loadChargeOptions: vi.fn(async () => ({ options: [], canManage: false })), loadStoreCharges: vi.fn(async () => ({ rows: [], canManage: false })), loadTables: vi.fn(async () => ({ active: [], retired: [], canManage: false })), // T-634 // T-633 // T-627
     }; // T-622; T-546: the Tills section has its own reader
});

beforeAll(async () => {
  await import('../src/app/settings/tablets/page');
}, 120_000);

async function render(): Promise<string> {
  const Page = (await import('../src/app/settings/tablets/page')).default;
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve({}) })) as never);
}

const link = (over: Record<string, unknown> = {}) => ({
  id: 'link-1', terminalNo: 1, deviceId: '5561b32b-3c27-42a4-b80a-193f3d0abeda', terminalPersonId: 'term-1', terminalPersonName: 'Terminal Lipa',
  createdAt: new Date('2026-11-01T01:00:00Z'), createdByName: 'Admin', revokedAt: null, revokedByName: null, ...over,
});

beforeEach(() => {
  H.allowed = true;
  H.view = { active: null, revoked: [], terminals: [{ personId: 'term-1', displayName: 'Terminal Lipa', capped: false, cappedAt: null }] };
});

describe('P8 - the route is mapped, in the nav, and gated', () => {
  it('T-655: /admin/pos-tablets keeps its old key (it is a gated redirect); the merged page keeps pair_pos_tablet', () => {
    expect(ROUTE_CAPABILITY['/admin/pos-tablets']).toBe('provision_clock_terminal');
    expect(ROUTE_CAPABILITY['/settings/pos-tablet']).toBe('pair_pos_tablet');
    expect(ROUTE_CAPABILITY['/settings/tablets']).toBe('pair_pos_tablet');
  });

  // T-587 S3 / T-655: the sidebar Setup group is three links; the screen is reached from the "POS tablets" hub row (/settings/pos-tablet). The old address only redirects.
  it('is not in the sidebar, the Settings hub links /settings/tablets, and the old address is only a permanent redirect', () => {
    expect(GROUPS.flatMap((g) => g.links).map((l) => l.href)).not.toContain('/admin/pos-tablets');
    const hub = readFileSync(join(__dirname, '../src/app/settings/page.tsx'), 'utf8');
    expect(hub).toContain('href="/settings/tablets"'); // T-667 S5: the hub row is "Tablets"
    expect(hub).not.toContain('href="/admin/pos-tablets"');
    const old = readFileSync(join(__dirname, '../src/app/admin/pos-tablets/page.tsx'), 'utf8');
    expect(old).toContain("permanentRedirect('/settings/tablets')");
    expect(old).toContain('requirePageAccess'); // gated, so a redirect tells nobody anything
  });

  it('a person without the capability gets the refusal, not the page', async () => {
    H.allowed = false;
    expect(await render()).toBe('REFUSED');
  });
});

describe('T-667 S4 - the approval logins are gone from the page', () => {
  it('no Approval logins section, no Register tablet button, no lock pill, whatever the old view held', async () => {
    H.view = { active: link(), revoked: [link({ id: 'link-0' })], terminals: [{ personId: 'term-1', displayName: 'Terminal Lipa', capped: true, cappedAt: new Date('2026-11-01T02:00:00Z') }] };
    const html = await render();
    for (const gone of ['data-approval-logins', 'Approval logins', 'Register a tablet', 'Register tablet', 'Revoke tablet link', 'Approvals locked', 'Clear the lock', 'data-no-terminal']) {
      expect(html, gone).not.toContain(gone);
    }
  });
});
