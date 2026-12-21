import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-546 R4 (TESTER, written FIRST) - the Tills section (T-655: now rendered by `/settings/pos-tablet`). docs/tasks/546-pos-terminal-printer-settings.md R4, R5 "Screen".
 * Data layer mocked, markup asserted. ASSUMED API:
 *   apps/erp/src/app/admin/pos-tablets/lib.ts   loadTills(actor, storeId) -> { terminals: [{ id, terminalNo, pairingId, pairingLabel, receiptCopies }], freePairings: [{ id, label }] }
 *   apps/erp/src/app/admin/pos-tablets/actions.ts   createTillAction, linkTillAction, setTillPrinterAction (form actions; the integration file runs them for real)
 * The section (`data-tills`) sits under the existing pairings list; a person without the capability still gets the refusal, not the page.
 */
const STORE = { id: 'store-1', name: 'SharEat Lipa', code: 'LIPA' };
const H: { allowed: boolean; tills: Record<string, unknown>; calls: number } = { allowed: true, tills: {}, calls: 0 };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tablets', // T-582: Add a cash register is a FormModal, which reads the address
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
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
vi.mock('../src/app/admin/pos-tablets/actions', () => ({
  registerTabletAction: vi.fn(), revokeTabletAction: vi.fn(), clearLockAction: vi.fn(), createTillAction: vi.fn(), linkTillAction: vi.fn(), setTillPrinterAction: vi.fn(), savePresetAction: vi.fn(), retirePresetAction: vi.fn(), createChargeOptionAction: vi.fn(), updateChargeOptionAction: vi.fn(), setChargeOptionStatusAction: vi.fn(), setStoreChargeAction: vi.fn(), addTablesAction: vi.fn(), retireTableAction: vi.fn(), renameTableAction: vi.fn(),
}));
vi.mock('../src/app/admin/pos-tablets/lib', async (orig) => {
  const actual = await orig<typeof import('../src/app/admin/pos-tablets/lib')>();
  return {
    ...actual,
    loadPosTablets: vi.fn(async () => ({ active: null, revoked: [], terminals: [] })),
    loadCopyStores: vi.fn(async () => null), // T-611 S3
    loadDiscounts: vi.fn(async () => ({ presets: [], canManage: false })), loadChargeOptions: vi.fn(async () => ({ options: [], canManage: false })), loadStoreCharges: vi.fn(async () => ({ rows: [], canManage: false })), loadTables: vi.fn(async () => ({ active: [], retired: [], canManage: false })), // T-634 // T-633 // T-627
     // T-622
    loadTills: vi.fn(async () => {
      H.calls += 1;
      return H.tills;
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
const till = (over: Record<string, unknown> = {}) => ({ id: 'till-1', terminalNo: 1, pairingId: 'pair-1', pairingLabel: 'Counter tablet', receiptCopies: 1, ...over });
const tillsSection = (html: string): string => {
  const i = html.indexOf('data-tills');
  expect(i, 'the Tills section is on the page').toBeGreaterThan(-1);
  return html.slice(i, html.indexOf('</section>', i));
};

beforeEach(() => {
  H.allowed = true;
  H.calls = 0;
  H.tills = { terminals: [till(), till({ id: 'till-2', terminalNo: 2, pairingId: null, pairingLabel: null, receiptCopies: 2 })], freePairings: [{ id: 'pair-9', label: 'Spare tablet' }] };
});

describe('R4 the Tills section', () => {
  it('T-582: sits under the tablet cards, titled Cash registers, as cards (no table) with Tablet and Receipt printer blocks', async () => {
    const html = await render();
    expect(html.indexOf('data-tills'), 'after the Tablets cards').toBeGreaterThan(html.indexOf('>Tablets<'));
    const s = tillsSection(html);
    expect(s).toContain('>Cash registers<');
    expect(s).not.toMatch(/<table|<th[ >]/);
    expect(s).toContain('Receipt printer');
    expect(s).toContain('Tablet set');
  });

  it('one card per cash register, in number order, naming its tablet or saying there is none', async () => {
    const s = tillsSection(await render());
    expect(s.indexOf('Cash register 1')).toBeGreaterThan(-1);
    expect(s.indexOf('Cash register 2')).toBeGreaterThan(s.indexOf('Cash register 1'));
    expect(s).toContain('Counter tablet');
    expect(s).toContain('No tablet');
  });

  it('Add cash register: a number input from 1 to 99 defaulting to the next free number (the first gap)', async () => {
    H.tills = { terminals: [till({ terminalNo: 1 }), till({ id: 't2', terminalNo: 2, pairingId: null, pairingLabel: null }), till({ id: 't4', terminalNo: 4, pairingId: null, pairingLabel: null })], freePairings: [] };
    const s = tillsSection(await render());
    expect(s).toMatch(/name="terminalNo"/);
    const input = s.match(/<input[^>]*name="terminalNo"[^>]*>/)![0];
    // The range travels as the field RULE (POS_TILL_ADD_RULES: live check in the browser, the same rule on the server), as the register form's number does.
    expect(input).toMatch(/inputMode="numeric"/);
    expect(input).toMatch(/value="3"/);
    expect(s).toContain('(1 to 99)');
    expect(s).toContain('Add register');
  });

  it('Add cash register defaults to 1 when the store has no till', async () => {
    H.tills = { terminals: [], freePairings: [] };
    const s = tillsSection(await render());
    expect(s.match(/<input[^>]*name="terminalNo"[^>]*>/)![0]).toMatch(/value="1"/);
    expect(s).toContain('No cash register at SharEat Lipa yet. Add cash register 1, then choose its tablet.');
  });

  it('Choose tablet: a select of the free live tablets plus "No tablet"; a till\'s own tablet stays selectable and selected', async () => {
    const s = tillsSection(await render());
    const selects = s.match(/<select[^>]*name="pairingId"[\s\S]*?<\/select>/g)!;
    expect(selects).toHaveLength(2);
    expect(selects[0]).toMatch(/<option[^>]*value="pair-1"[^>]*selected[^>]*>Counter tablet/);
    expect(selects[0]).toContain('Spare tablet');
    expect(selects[0]).toMatch(/<option[^>]*value=""[^>]*>No tablet/);
    expect(selects[1]).toContain('Spare tablet');
    expect(selects[1]).not.toContain('Counter tablet');
    expect(selects[1]).toMatch(/<option[^>]*value=""[^>]*selected/);
  });

  it('Printer: no paper radios (W-05, the tablet owns paper); copies is 1 to 3 with the till\'s value selected', async () => {
    const s = tillsSection(await render());
    const row2 = s.slice(s.indexOf('Cash register 2'));
    expect(row2).not.toContain('PaperMm');
    expect(row2).not.toMatch(/\b(58|80) mm/);
    const copies = row2.match(/<select[^>]*name="receiptCopies"[\s\S]*?<\/select>/)![0];
    expect([...copies.matchAll(/<option[^>]*value="(\d)"/g)].map((m) => m[1])).toEqual(['1', '2', '3']);
    expect(copies).toMatch(/<option[^>]*value="2"[^>]*selected/);
  });

  it('every till form names its store and its till (hidden ids the action re-checks on the server)', async () => {
    const s = tillsSection(await render());
    expect(s.match(/name="storeId"/g)!.length).toBeGreaterThanOrEqual(3);
    expect(s).toMatch(/name="terminalId"[^>]*value="till-1"/);
    expect(s).toMatch(/name="terminalId"[^>]*value="till-2"/);
  });

  it('its forms return to /settings/tablets', async () => {
    const s = tillsSection(await render());
    expect(s).toMatch(/name="returnTo"[^>]*value="\/settings\/tablets"/);
  });

  it('no Delete: a till is never deleted', async () => {
    expect(tillsSection(await render())).not.toMatch(/delete|remove/i);
  });
});

describe('R4 the gate', () => {
  it('a person without the capability gets the refusal and nothing is loaded', async () => {
    H.allowed = false;
    expect(await render()).toBe('REFUSED');
    expect(H.calls).toBe(0);
  });
});
