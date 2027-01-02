import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-667 S5 - the Tablets page (`/settings/tablets`): one card per store, its tablets, "Who can sign in here" and "Add a tablet" (Ian's approved mockups).
 * The loader is mocked, so this file asserts what a person SEES and what each rule does on screen; the loader's own gates are asserted from its source
 * and the real rules (rename, capability) run against Postgres in packages/domain/tests/integration/t667-s5-tablet-rename.test.ts.
 * Mutants (each run red by hand, then reverted): put "Approval login" back on the page; drop the PIN pill state; show Clear to a non-admin; drop min-h-11 from a link;
 * show another store's staff; draw a pairing form on the page.
 */
const STORE = { id: 'store-1', name: 'SharEat Lipa' };
const H: { allowed: boolean; stores: { id: string; name: string }[]; view: unknown } = { allowed: true, stores: [STORE], view: null };

vi.mock('next/navigation', () => ({
  usePathname: () => '/settings/tablets',
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  permanentRedirect: (to: string) => { throw new Error(`permanentRedirect:${to}`); },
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
vi.mock('../src/app/staff/lib', () => ({ staffStoresFor: vi.fn(async () => H.stores) }));
vi.mock('../src/app/settings/tablets/lib', async (orig) => ({ ...(await orig<Record<string, unknown>>()), loadTabletsPage: vi.fn(async () => H.view) }));
vi.mock('../src/app/settings/tablets/actions', () => ({ editTabletAction: vi.fn(), setTabletPosAction: vi.fn(), setTabletClockAction: vi.fn(), setTabletStockroomAction: vi.fn(), setCashierLimitAction: vi.fn() }));
vi.mock('../src/app/settings/tablets/link-actions', () => ({ startTabletLinkAction: vi.fn(), tabletLinkStatusAction: vi.fn(), approveTabletLinkAction: vi.fn(), declineTabletLinkAction: vi.fn() }));
vi.mock('../src/app/settings/pos-tablet/actions', () => ({ unpairPosTabletAction: vi.fn() }));
vi.mock('../src/app/staff/actions', () => ({ issuePinAction: vi.fn() }));
vi.mock('../src/app/admin/pos-tablets/actions', () => ({ clearLockAction: vi.fn(), setTillPrinterAction: vi.fn(), createTillAction: vi.fn(), linkTillAction: vi.fn() }));

import { staffCodeToTabletEmployeeId } from '@shareat/auth';
import { filterCounts, filterStaff } from '../src/app/settings/tablets/staff-filter';
import { jobsFor, orderStaff, staffStatus, tabletState, type StaffRowView, type StoreTabletsView } from '../src/app/settings/tablets/lib';

const ROOT = join(__dirname, '..', '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const NOW = new Date('2026-12-01T04:00:00Z');
const day = 24 * 60 * 60 * 1000;
const staff = (over: Partial<StaffRowView> = {}): StaffRowView => ({
  employmentId: 'emp-1', personId: 'p-1', name: 'Maria Cruz', staffCode: 'SE-007', employeeId: '7', positions: 'Cashier', jobs: ['Cashier'], status: 'ready',
  locked: { capped: false, cappedAt: null }, ...over,
});
const tablet = (over: Record<string, unknown> = {}) => ({
  id: 'tab-1', tabletNo: 1, posEnabled: true, clockOn: false, stockroomEnabled: false, label: 'Counter 1', state: 'ready' as const, lastUsedAt: new Date('2026-12-01T01:12:00Z'), pairedAt: new Date('2026-11-01T01:00:00Z'), pairedByName: 'Admin', signedIn: null as { name: string; since: Date } | null,
  register: { terminalId: 'reg-1', terminalNo: 1, copies: 1, autoPrint: false, tableQr: true }, ...over,
});
const store = (over: Partial<StoreTabletsView> = {}): StoreTabletsView => ({
  store: STORE, tablets: [tablet()], earlier: [], staff: [staff()], tills: { terminals: [], freePairings: [] } as never, cashierLimit: 1, canSetLimit: true, clock: null, canClock: true, ...over,
});
const view = (stores: StoreTabletsView[], canClearLock = false) => ({ stores, canClearLock, viewerId: 'mgr-1' });

async function render(): Promise<string> {
  const Page = (await import('../src/app/settings/tablets/page')).default;
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve({}) })) as never);
}
const text = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

beforeEach(() => {
  H.allowed = true;
  H.stores = [STORE];
  H.view = view([store()]);
});

describe('S5 the rules the page shows (pure)', () => {
  it('a tablet unused for more than 30 days is "unused"; the boundary day is still in use', () => {
    expect(tabletState({ lastUsedAt: new Date(NOW.getTime() - 29 * day), pairedAt: new Date(NOW.getTime() - 90 * day) }, NOW)).toBe('ready');
    expect(tabletState({ lastUsedAt: new Date(NOW.getTime() - 31 * day), pairedAt: new Date(NOW.getTime() - 90 * day) }, NOW)).toBe('unused');
    expect(tabletState({ lastUsedAt: null, pairedAt: new Date(NOW.getTime() - 40 * day) }, NOW), 'never used counts from set-up').toBe('unused');
  });
  it('staff status: cannot beats everything; a seller with no PIN needs one; with a PIN is ready', () => {
    expect(staffStatus({ maySell: false, hasPin: true })).toBe('cannot');
    expect(staffStatus({ maySell: true, hasPin: false })).toBe('no_pin');
    expect(staffStatus({ maySell: true, hasPin: true })).toBe('ready');
    expect(jobsFor({ maySell: true })).toEqual(['Cashier']);
    expect(jobsFor({ maySell: false })).toEqual([]);
  });
  it('people who need a PIN come first, then the rest by name, and people who cannot use the POS last', () => {
    const rows = [staff({ name: 'Zed', status: 'ready' }), staff({ name: 'Ann', status: 'cannot' }), staff({ name: 'Bo', status: 'no_pin' }), staff({ name: 'Al', status: 'ready' })];
    expect(orderStaff(rows).map((r) => r.name)).toEqual(['Bo', 'Al', 'Zed', 'Ann']);
  });
  it('the Employee ID is the number of the badge code (SE-007 -> 7); another shape has none', () => {
    expect(staffCodeToTabletEmployeeId('SE-007')).toBe('7');
    expect(staffCodeToTabletEmployeeId('SE-120')).toBe('120');
    expect(staffCodeToTabletEmployeeId('MGR-1')).toBeNull();
    expect(staffCodeToTabletEmployeeId('SE-1234')).toBeNull();
  });
});

describe('S5 the page', () => {
  it('a person the route refuses gets the refusal, not the page', async () => {
    H.allowed = false;
    expect(await render()).toBe('REFUSED');
  });

  it('a viewer who manages no store gets one warning and no cards', async () => {
    H.stores = [];
    H.view = view([]);
    const html = await render();
    expect(html).toContain('You do not manage any store');
    expect(html).not.toContain('data-store-card');
  });

  it('a store with one tablet: a TABLE of No., Name, POS, Last used, with Edit and Remove (T-766 S1)', async () => {
    const html = await render();
    const t = text(html);
    expect(html).toContain('<table');
    for (const h of ['No.', 'Name', 'POS', 'Last used']) expect(t, h).toContain(h);
    expect(t).toContain('Counter 1');
    expect(t).toContain('Cash register 1');
    for (const b of ['Edit', 'Remove', 'Add tablet']) expect(t, b).toContain(b);
    expect(t, 'Rename and Printer paper are ONE Edit now').not.toMatch(/Rename|Printer paper/);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"[^>]*aria-label="POS on Counter 1"/);
  });

  it('T-766 S1: a tablet with its POS switch off shows the switch off; the numbers show in link order', async () => {
    H.view = view([store({ tablets: [tablet({ posEnabled: false }), tablet({ id: 'tab-2', tabletNo: 2, label: 'Counter 2' })] })]);
    const html = await render();
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="POS on Counter 1"/);
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="POS on Counter 2"/);
    expect(html.indexOf('Counter 1')).toBeLessThan(html.indexOf('Counter 2'));
  });

  it('T-766 S2: the Clock column shows the switch of each tablet; an administrator can flip it, a manager sees it disabled with the reason, and the approve panel has the same switch [kills: the capability gate shown as enabled]', async () => {
    H.view = view([store({ canClock: true, tablets: [tablet({ clockOn: true }), tablet({ id: 'tab-2', tabletNo: 2, label: 'Counter 2', clockOn: false })] })]);
    const html = await render();
    expect(text(html)).toContain('Clock');
    expect(html).toMatch(/role="switch"[^>]*aria-checked="true"[^>]*aria-label="Clock on Counter 1"/);
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="Clock on Counter 2"/);
    expect(html).not.toContain('data-switch-reason');
    H.view = view([store({ canClock: false, tablets: [tablet({ clockOn: false })] })]);
    const manager = await render();
    expect(manager).toMatch(/<button[^>]*role="switch"[^>]*aria-label="Clock on Counter 1"[^>]*disabled/);
    expect(text(manager)).toContain('Only an administrator can switch the Clock on.');
  });

  it('T-766 S2: the old read-only line is named for clock-in tablets that are not linked here', async () => {
    H.view = view([store({ clock: [{ id: 'c1', label: 'Old pasted-token tablet', activatedAt: new Date(), lastSeenAt: null } as never] })]);
    expect(text(await render())).toContain('Clock-in tablets not linked here');
  });

  it('no tablet yet: says so and offers Add tablet', async () => {
    H.view = view([store({ tablets: [] })]);
    const html = await render();
    expect(text(html)).toContain('No tablet is linked to SharEat Lipa yet.');
    expect(html).toContain('data-add-tablet-panel');
    expect(text(html)).toContain('Add tablet');
  });

  it('Add tablet is a QR panel, not a pairing form: its markup shows the button only, and no code or secret is rendered before it is pressed', async () => {
    const html = await render();
    expect(html).not.toMatch(/shareat-tablet:|data-link-qr|data-link-waiting|name="digits"/);
  });

  it('a tablet unused for 30 days is amber with the sentence, and still offers Remove', async () => {
    H.view = view([store({ tablets: [tablet({ state: 'unused' })] })]);
    const t = text(await render());
    expect(t).toContain('Not used for 30 days');
    expect(t).toContain('Staff cannot sign in on it. Link it again.');
    expect(t).toContain('Remove');
  });

  it('a tablet with no cash register shows none and its Edit has no paper fields', async () => {
    H.view = view([store({ tablets: [tablet({ register: null })] })]);
    const html = await render();
    expect(text(html)).not.toContain('Cash register 1');
    expect(html).not.toContain('name="paperSent"');
  });

  it('T-805: its Edit has both print switches, each showing the saved value, and the marker that says the second one was sent', async () => {
    H.view = view([store({ tablets: [tablet({ register: { terminalId: 'reg-1', terminalNo: 1, copies: 1, autoPrint: false, tableQr: true } })] })]);
    const html = await render();
    const box = (name: string) => html.match(new RegExp('<input[^>]*name="' + name + '"[^>]*/>'))![0];
    expect(box('autoPrintReceipt')).not.toContain('checked');
    expect(box('autoPrintTableCode')).toContain('checked');
    expect(html).toContain('name="autoPrintTableCodeSent"');
    expect(text(html)).toContain('Print table QR when a table starts');
    const action = read('apps/erp/src/app/settings/tablets/actions.ts');
    expect(action).toContain("fd.has('autoPrintTableCodeSent') ? { autoPrintTableCode: str(fd, 'autoPrintTableCode') === 'on' } : {}");
  });

  it('Who can sign in here: one short row - Employee ID bold and plain (7, not SE-007), name and the Cashier chip', async () => {
    const html = await render();
    expect(html).toMatch(/font-semibold[^>]*aria-label="Employee ID 7"[^>]*>7</);
    expect(text(html)).not.toContain('SE-007');
    const t = text(html);
    expect(t).toContain('Maria Cruz');
    expect(html).toContain('aria-label="Employee ID 7"');
    expect(t).toContain('Ready');
  });

  it('every status case: Ready, No PIN yet + Issue PIN (returns here), Cannot use the POS + Open staff page, and the header counts who needs a PIN', async () => {
    H.view = view([
      store({
        staff: [
          staff({ employmentId: 'e1', name: 'Ready Rae', status: 'ready' }),
          staff({ employmentId: 'e2', name: 'Nopin Ned', status: 'no_pin' }),
          staff({ employmentId: 'e3', name: 'Cannot Cy', status: 'cannot', jobs: [] }),
        ],
      }),
    ]);
    const html = await render();
    const t = text(html);
    expect(t).toContain('3 staff, 1 needs a PIN');
    expect(t).toContain('No PIN yet');
    expect(html.match(/Issue PIN/g)!.length, 'one Issue PIN, for the one without a PIN').toBeGreaterThanOrEqual(1);
    expect(html).toMatch(/name="returnTo"[^>]*value="\/settings\/tablets"/);
    expect(html).toMatch(/name="employmentId"[^>]*value="e2"/);
    expect(html).not.toMatch(/name="employmentId"[^>]*value="e1"/);
    expect(t).toContain('Cannot use the POS');
    expect(t).toContain('Their position does not allow it.');
    expect(html).toContain('href="/staff/e3"');
    expect(t).toContain('Open staff page');
  });

  it('a person locked after five wrong manager PINs: red pill with a padlock; Clear the lock only for an administrator, never for themselves', async () => {
    const locked = staff({ personId: 'p-9', name: 'Locked Lou', locked: { capped: true, cappedAt: new Date('2026-12-01T01:00:00Z') } });
    H.view = view([store({ staff: [locked] })], false);
    let html = await render();
    expect(text(html)).toContain('Manager PIN locked');
    expect(html).not.toContain('Clear the lock');
    expect(text(html)).toContain('An administrator can clear it.');
    H.view = view([store({ staff: [locked] })], true); // mutant: show Clear to a non-admin (the line above fails)
    html = await render();
    expect(html.match(/>Clear</g)).toHaveLength(1); // the face is one word; the full name is the hover title and aria-label
    expect(html).toContain('aria-label="Clear the lock"');
    H.view = view([store({ staff: [{ ...locked, personId: 'mgr-1' }] })], true); // an administrator is never offered their own
    html = await render();
    expect(html).not.toContain('Clear the lock');
  });

  it('staff the viewer may not see are not drawn: the tablets stay, with one line', async () => {
    H.view = view([store({ staff: null })]);
    const t = text(await render());
    expect(t).toContain('You can see this store\'s tablets but not its staff.');
    expect(t).toContain('Counter 1');
    expect(t).not.toContain('Maria Cruz');
  });

  it('several stores: one card each, each with its own people', async () => {
    H.view = view([store(), store({ store: { id: 'store-2', name: 'SharEat Malvar' }, tablets: [], staff: [staff({ name: 'Malvar Mia' })] })]);
    const html = await render();
    expect(html.match(/data-store-card/g)).toHaveLength(2);
    expect(text(html)).toContain('Malvar Mia');
  });

  it('clock-in tablets are listed read-only with a link, and cash registers + earlier tablets sit under Advanced', async () => {
    H.view = view([
      store({
        clock: [{ id: 'c1', label: 'Clock tablet', activatedAt: new Date(), lastSeenAt: new Date() } as never],
        earlier: [{ id: 'old', label: 'Old counter', pairedByName: 'Admin', pairedAt: new Date('2026-10-01T00:00:00Z'), lastUsedAt: null, revokedAt: new Date('2026-11-01T00:00:00Z') }],
      }),
    ]);
    const html = await render();
    expect(html).toContain('data-clock');
    expect(html).toContain('href="/attendance/terminals"');
    const adv = html.slice(html.indexOf('data-advanced'));
    expect(adv).toContain('data-tills');
    expect(text(adv)).toContain('Earlier tablets (1)');
    expect(text(adv)).toContain('Old counter');
  });
});

describe('T-676 R7 the page shows who is signed in on each tablet, and the per-store limit', () => {
  it('each tablet says "Signed in now: <name> since <time>" or "Nobody"', async () => {
    H.view = view([store({ tablets: [tablet({ id: 'tab-1', label: 'Tablet 1', signedIn: { name: 'Ana Reyes', since: new Date('2026-12-01T03:05:00Z') } }), tablet({ id: 'tab-2', label: 'Tablet 2', register: { terminalId: 'reg-2', terminalNo: 2, copies: 1, autoPrint: false, tableQr: true } })] })]);
    const html = await render();
    const rows = html.split('data-signed-in').slice(1).map((r) => text(r.slice(0, r.indexOf('</p>'))));
    expect(rows, 'mutant: the line is not drawn per tablet').toHaveLength(2);
    expect(rows[0]).toMatch(/Signed in: Ana Reyes since /);
    expect(rows[1]).toMatch(/Signed in: nobody/);
    expect(text(html)).toContain('Tablet 2');
  });

  it('the limit field: a choice of 1 to 10 with Save for someone who may change it; plain text (no form) for someone who may not', async () => {
    H.view = view([store({ cashierLimit: 3, canSetLimit: true })]);
    const withField = await render();
    const box = withField.slice(withField.indexOf('data-cashier-limit'), withField.indexOf('</div>', withField.indexOf('data-cashier-limit')));
    expect(text(box)).toContain('Cashier tablets signed in at once');
    expect(box).toMatch(/name="limit"/);
    expect((box.match(/<option /g) ?? []).length, 'one choice for each number 1 to 10').toBe(10);
    expect(box).toMatch(/<option value="3" selected="">3<\/option>/);
    expect(text(box)).toContain('the tablet that signed in first is signed out');
    H.view = view([store({ cashierLimit: 3, canSetLimit: false })]);
    const readOnly = await render();
    const ro = readOnly.slice(readOnly.indexOf('data-cashier-limit'), readOnly.indexOf('</div>', readOnly.indexOf('data-cashier-limit')));
    expect(ro, 'mutant: the form is shown to a viewer without manage_store_settings').not.toMatch(/<form|<input/);
    expect(text(ro)).toContain('Cashier tablets signed in at once: 3');
  });

    it('the limit action is gated and audited by the domain (manage_store_settings), and the card has a 44 px Save', () => {
    expect(read('apps/erp/src/app/settings/tablets/actions.ts')).toMatch(/setMaxCashierSessions\(tx, actor/);
    expect(read('apps/erp/src/app/settings/tablets/StoreCard.tsx')).toMatch(/Save[\s\S]{0,40}<\/(?:Submit)?Button>/);
  });
});

describe('S5 plain words (spec section 5): no terminal, till, pair or approval login on screen', () => {
  const BANNED = /\b(terminals?|tills?|pair|pairs|paired|pairing|un-pair|approval logins?|device id)\b/i;
  it('the whole page, for a store with every state on it, says none of them', async () => {
    H.view = view(
      [
        store({
          tablets: [tablet(), tablet({ id: 'tab-2', label: 'Counter 2', state: 'unused', register: { terminalId: 'reg-2', terminalNo: 2, copies: 2 } })],
          staff: [
            staff({ employmentId: 'e1', status: 'ready' }),
            staff({ employmentId: 'e2', status: 'no_pin' }),
            staff({ employmentId: 'e3', status: 'cannot', jobs: [] }),
            staff({ employmentId: 'e4', locked: { capped: true, cappedAt: new Date() } }),
          ],
          earlier: [{ id: 'old', label: 'Old counter', pairedByName: 'Admin', pairedAt: new Date('2026-10-01T00:00:00Z'), lastUsedAt: null, revokedAt: new Date('2026-11-01T00:00:00Z') }],
        }),
      ],
      true,
    );
    const html = await render();
    const seen = text(html) + ' ' + (html.match(/aria-label="[^"]*"/g) ?? []).join(' ') + ' ' + (html.match(/title="[^"]*"/g) ?? []).join(' ');
    expect(seen.match(BANNED)?.[0], 'a word the page must not show').toBeUndefined();
  });
  it('the cash-register section under Advanced keeps its own words too (no "One tablet per store ... un-pair")', async () => {
    const s = read('apps/erp/src/app/admin/pos-tablets/TillsSection.tsx');
    expect(s).not.toMatch(/un-pair|One tablet per store/);
  });
});

describe('S5 the shape of the source (what a render cannot show)', () => {
  const card = read('apps/erp/src/app/settings/tablets/StoreCard.tsx');
  const lib = read('apps/erp/src/app/settings/tablets/lib.ts');
  const list = read('apps/erp/src/app/settings/tablets/StaffList.tsx');
  it('every link and button on the card is at least 44 px tall (min-h-11)', () => {
    for (const m of card.match(/<Link[^>]*>/g) ?? []) expect(m, `a link without min-h-11: ${m}`).toContain('min-h-11');
    expect(card).toMatch(/const BTN = 'min-h-11'/);
    expect((card.match(/triggerClassName=\{BTN\}/g) ?? []).length).toBeGreaterThanOrEqual(1); // Edit; Issue PIN is in StaffList
    expect(card).toMatch(/<summary className="[^"]*min-h-11/);
    expect(list).toMatch(/<SubmitButton variant="primary" className="min-h-11" title="Clear the lock" aria-label="Clear the lock">Clear</);
    for (const m of list.match(/<Link[^>]*>/g) ?? []) expect(m, `a link without min-h-11: ${m}`).toContain('min-h-11');
    expect(list).toMatch(/const BTN = 'min-h-11'/);
    expect(list).toContain('triggerClassName={BTN}');
    expect(list).toContain("inline-flex min-h-11 items-center gap-1 rounded-full border px-2"); // the filter chips
    expect(list).toMatch(/<Input\s[^>]*type="search"/); // Input carries min-h-11 itself
  });
  it('the staff list is read through the staff loader (its own gate), and a refusal there means "not drawn", never a thrown page', () => {
    expect(lib).toMatch(/rosterForStore\(actor, storeId\)/);
    expect(lib).toMatch(/if \(err instanceof AuthorizationError\) return null/);
    expect(lib).toMatch(/staffStoresFor\(actor\)/); // only stores whose staff the viewer may read are loaded
    expect(lib).toMatch(/staffStores\.has\(s\.id\) \? await loadStaff\(actor, s\.id\) : null/);
  });
  it('the page lists only stores where the viewer holds pair_pos_tablet, and the route is gated by the same word', () => {
    expect(read('apps/erp/src/app/settings/tablets/page.tsx')).toMatch(/staffStoresFor\(actor, \['pair_pos_tablet'\]\)/);
    const rc = read('apps/erp/src/lib/route-capability.ts');
    expect(rc).toContain("'/settings/tablets': 'pair_pos_tablet'");
  });
  it('the old addresses are gated redirects to the one page; the settings hub row is "Tablets"', () => {
    const old = read('apps/erp/src/app/settings/pos-tablet/page.tsx');
    expect(old).toContain("permanentRedirect('/settings/tablets')");
    expect(old).toContain('requirePageAccess');
    expect(read('apps/erp/src/app/admin/pos-tablets/page.tsx')).toContain("permanentRedirect('/settings/tablets')");
    const hub = read('apps/erp/src/app/settings/page.tsx');
    expect(hub).toContain('href="/settings/tablets"');
    expect(hub).toContain('title="Tablets"');
  });
  it('Issue PIN lands back here only for the one allow-listed address; a Remove and a rename also land here', () => {
    const a = read('apps/erp/src/app/staff/actions.ts');
    expect(a).toContain("str(formData, 'returnTo') === '/settings/tablets' ? '/settings/tablets'");
    expect(read('apps/erp/src/app/settings/pos-tablet/actions.ts')).toContain("redirectWithFlash('/settings/tablets'");
    expect(read('apps/erp/src/app/settings/tablets/actions.ts')).toContain("const PAGE = '/settings/tablets'");
  });
  it('the Edit action reads only the tablet id, the new name and the paper from the form (the store comes from the tablet; the register is the tablet\'s own)', () => {
    // T-676: the same file also holds setCashierLimitAction, which names its store on purpose (the domain authorizes manage_store_settings AT that store); the Edit is judged alone.
    const all = read('apps/erp/src/app/settings/tablets/actions.ts');
    const a = all.slice(all.indexOf('export async function editTabletAction'));
    expect(a).toContain("{ pairingId, label: str(fd, 'label') }");
    expect(a, 'the register comes from the pairing, never a form id').toContain('posV2Repo.getTerminalForPairing(tx, actor.orgId, row.storeId, pairingId)');
    expect(a).not.toMatch(/str\(fd, 'terminalId'\)/);
    expect(a, 'the store is the tablet\'s own, never one the form names').not.toMatch(/str\(fd, 'storeId'\)/);
    // authorization before the field rule (T-440 S9): the gate line comes first
    expect(a.indexOf("authorize(tx, actor, 'pair_pos_tablet', { storeId: row.storeId })")).toBeLessThan(a.indexOf('assertFieldRules(TABLET_SETUP_RULES, fd)'));
  });
});

describe('S5 compact staff list: search, filter chips, scroll, no card per person', () => {
  const people = [
    staff({ employmentId: 'a', name: 'Maria Cruz', employeeId: '7', status: 'ready' }),
    staff({ employmentId: 'b', name: 'Nopin Ned', employeeId: '120', status: 'no_pin' }),
    staff({ employmentId: 'c', name: 'Cannot Cy', employeeId: '31', status: 'cannot', jobs: [] }),
    staff({ employmentId: 'd', name: 'Pin Pat', employeeId: null, status: 'no_pin' }),
  ];
  it('search finds a person by name and by Employee ID, ignoring case; blank shows everyone', () => {
    expect(filterStaff(people, 'cruz', 'all').map((p) => p.employmentId)).toEqual(['a']);
    expect(filterStaff(people, '120', 'all').map((p) => p.employmentId)).toEqual(['b']);
    expect(filterStaff(people, '  ', 'all')).toHaveLength(4);
    expect(filterStaff(people, 'zzz', 'all')).toEqual([]);
  });
  it('each chip keeps its own status and shows its count; the counts follow what was typed', () => {
    expect(filterStaff(people, '', 'needs_pin').map((p) => p.employmentId)).toEqual(['b', 'd']);
    expect(filterStaff(people, '', 'cannot').map((p) => p.employmentId)).toEqual(['c']);
    expect(filterCounts(people, '')).toEqual({ all: 4, needs_pin: 2, cannot: 1 });
    expect(filterCounts(people, 'ned')).toEqual({ all: 1, needs_pin: 1, cannot: 0 });
    expect(filterStaff(people, 'ned', 'cannot')).toEqual([]);
  });
  it('the page draws the three chips with their counts, the search box, and one thin-divided row per person', async () => {
    H.view = view([store({ staff: people })]);
    const html = await render();
    expect(html).toMatch(/data-filter="all"[^>]*>All<span[^>]*>4</);
    expect(html).toMatch(/data-filter="needs_pin"[^>]*>Needs a PIN<span[^>]*>2</);
    expect(html).toMatch(/data-filter="cannot"[^>]*>Cannot use the POS<span[^>]*>1</);
    expect(html).toContain('type="search"');
    expect(html.match(/<li data-staff=/g)).toHaveLength(4);
    expect(html).toMatch(/<li data-staff[^>]*border-b/);
  });
  it('a long list scrolls inside its card, and a person is a row, not a card', async () => {
    H.view = view([store({ staff: Array.from({ length: 60 }, (_, i) => staff({ employmentId: 'e' + i, name: 'Person ' + i, employeeId: String(i + 1) })) })]);
    const html = await render();
    expect(html).toMatch(/data-staff-list[^>]*max-h-96[^>]*overflow-y-auto/);
    const row = html.match(/<li data-staff[^>]*>/)![0];
    expect(row).not.toMatch(/rounded|p-4|bg-surface/);
    expect(row).toContain('border-b');
  });
});
