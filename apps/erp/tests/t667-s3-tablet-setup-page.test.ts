import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-667 S3 - `/tablet-setup`, the guided set-up on the tablet, and the amendment "a set-up tablet stays set up" (Ian, 30 Nov 2026).
 *
 *   - the device cookie is read FIRST: a LIVE tablet sees one sentence and NO form (even with an admin session), and never reaches the gate;
 *   - the app check (User-Agent) picks the sentence and whether the form shows; it is advisory only;
 *   - the action hands the browser's own tablet cookie to `setUpStoreTablet` (the server-side refusal), never the form's;
 *   - "Set up this tablet" on the sign-in screen goes to /tablet-setup; the old pair form and `pairPosTabletAction` are gone.
 * The real rules (register, retype, capability, live-cookie refusal) run against Postgres in packages/domain/tests/integration/t667-s3-tablet-setup.test.ts.
 */
const { H, calls } = vi.hoisted(() => ({
  H: {
    token: null as string | null,
    state: null as null | { kind: 'live'; pairing: { pairingId: string; orgId: string; storeId: string; label: string } } | { kind: 'dead'; dead: 'removed'; label: string },
    ua: 'Mozilla/5.0 ShareatShell/pos' as string,
  },
  calls: { requirePageAccess: vi.fn(), setUpStoreTablet: vi.fn(), previewTabletSetup: vi.fn(), setPosTabletCookie: vi.fn() },
}));

vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<typeof import('@shareat/auth')>()),
  resolvePosTabletState: vi.fn(async () => H.state),
  signOut: vi.fn(),
  authorize: vi.fn(async () => undefined),
}));
vi.mock('@shareat/db', async (orig) => ({
  ...(await orig<typeof import('@shareat/db')>()),
  lobbyRepo: { getStoreName: vi.fn(async () => 'SharEat Lipa') },
}));
vi.mock('@shareat/domain', async (orig) => ({
  ...(await orig<typeof import('@shareat/domain')>()),
  previewTabletSetup: (...a: unknown[]) => calls.previewTabletSetup(...a),
  setUpStoreTablet: (...a: unknown[]) => calls.setUpStoreTablet(...a),
}));
vi.mock('../src/lib/page-access', () => ({
  requirePageAccess: async (...a: unknown[]) => {
    calls.requirePageAccess(...a);
    return { actor: { orgId: 'org-1', personId: 'p-1' }, refusal: null };
  },
}));
vi.mock('../src/lib/session', () => ({
  readPosTabletToken: vi.fn(async () => H.token),
  readSessionToken: vi.fn(async () => null),
  clearSessionCookie: vi.fn(),
  setPosTabletCookie: (...a: unknown[]) => calls.setPosTabletCookie(...a),
  requireActor: vi.fn(async () => ({ orgId: 'org-1', personId: 'p-1' })),
}));
vi.mock('../src/lib/flash', () => ({
  withFlash: async (sp: Promise<unknown>) => sp,
  redirectWithFlash: vi.fn(async () => undefined),
}));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('../src/app/staff/lib', () => ({ staffStoresFor: vi.fn(async () => [{ id: 'store-1', name: 'SharEat Lipa' }]) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'user-agent': H.ua }) }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`redirect:${to}`), { to });
  },
}));
vi.mock('@/components/shell/Page', () => ({ Page: ({ title, children }: { title: string; children: unknown }) => createElement('div', { 'data-page': title }, children as never) }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<typeof import('@/components/ui')>()), FlashBanner: () => null }));
vi.mock('../src/app/settings/pos-tablet/PendingSalesFence', () => ({ PendingSalesFence: ({ children }: { children: unknown }) => createElement('div', null, children as never) }));

import TabletSetupPage from '../src/app/tablet-setup/page';
import { setUpTabletAction } from '../src/app/tablet-setup/actions';
import { summarySentence } from '../src/app/tablet-setup/TabletSetupForm';
import { appCheckOf } from '../src/app/tablet-setup/app-check';
import { TABLET_SETUP_HREF } from '../src/app/sign-in/tablet-copy';
import { ROUTE_CAPABILITY } from '../src/lib/route-capability';

const STORE = '11111111-1111-4111-8111-111111111111';
const src = (p: string) => readFileSync(join(__dirname, '..', 'src', p), 'utf8');
const html = async () => renderToStaticMarkup(await TabletSetupPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  H.token = null;
  H.state = null;
  H.ua = 'Mozilla/5.0 ShareatShell/pos';
  Object.values(calls).forEach((m) => m.mockReset());
  calls.previewTabletSetup.mockResolvedValue({ liveTablets: [], newRegisterNo: 1 });
});

describe('the app check', () => {
  it.each([
    ['Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit ShareatShell/pos', 'pos'],
    ['Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit ShareatShell/erp', 'erp'],
    ['Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit Chrome/120', 'browser'],
    ['', 'browser'],
  ])('%s -> %s', (ua, want) => {
    expect(appCheckOf(ua)).toBe(want); // mutant: every agent counts as the POS app
  });
  it('a missing user agent is a browser, and a look-alike is not the POS app', () => {
    expect(appCheckOf(null)).toBe('browser');
    expect(appCheckOf('ShareatShell/pos2')).toBe('browser');
  });
});

describe('/tablet-setup', () => {
  it('a LIVE tablet cookie: one sentence, NO form, even with a manager session; the gate is never reached', async () => {
    H.token = 'A'.repeat(43);
    H.state = { kind: 'live', pairing: { pairingId: 'pr-1', orgId: 'org-1', storeId: 'store-1', label: 'Counter 1' } };
    const out = await html();
    expect(out).toContain('This tablet is set up as SharEat Lipa · Counter 1. To set it up again, remove it on the Tablets page (any device) first.');
    expect(out, 'mutant: the live-cookie check was skipped (the form shows)').not.toContain('name="label"');
    expect(out).not.toContain('Done');
    expect(out).not.toContain('<form');
    expect(calls.requirePageAccess, 'the cookie is read FIRST: the live sentence needs no session').not.toHaveBeenCalled();
  });

  it('a dead cookie or none: needs the gate, then the form (store, name, Cashier, summary sentence, Done)', async () => {
    H.token = 'B'.repeat(43);
    H.state = { kind: 'dead', dead: 'removed', label: 'Counter 1' };
    const out = await html();
    expect(calls.requirePageAccess).toHaveBeenCalledWith('/tablet-setup');
    expect(out).toContain('name="label"');
    expect(out).toContain('name="storeId"');
    expect(out).toContain('Cashier');
    expect(out).toContain('Sell and print receipts');
    expect(out).toContain("This becomes SharEat Lipa&#x27;s first cashier tablet, Cash register 1.");
    expect(out).toContain('Done');
    expect(out).toContain('You are in the SharEat POS app.');
    expect(out, 'no retype box when the store has no live tablet').not.toContain('name="replaceConfirm"');
  });

  it('T-676 R2: a store that already has a tablet: the DEFAULT is Another tablet (a new cash register, no retype box); Replacing is a choice that names each live tablet', async () => {
    calls.previewTabletSetup.mockResolvedValue({ liveTablets: [{ id: 'tab-1', label: 'Counter 1', registerNo: 3 }, { id: 'tab-2', label: 'Counter 2', registerNo: 4 }], newRegisterNo: 5 });
    const out = await html();
    expect(out).toContain('This is another cashier tablet at SharEat Lipa, with its own Cash register 5.');
    expect(out).toContain('name="replacePairingId"');
    expect(out, 'mutant: replacing is the default').toMatch(/<option value="" selected="">Another tablet|<option value="">Another tablet/);
    expect(out).toContain('Replacing Counter 1');
    expect(out).toContain('Replacing Counter 2');
    expect(out, 'no retype box until a tablet to replace is chosen').not.toContain('name="replaceConfirm"');
  });

  it('summarySentence: replacing names the tablet and keeps its register; a replaced tablet with no register gets a new one', () => {
    const store = { id: 's', name: 'SharEat Lipa', liveTablets: [{ id: 't', label: 'Counter 1', registerNo: 3 }], newRegisterNo: 4 };
    expect(summarySentence(store, { label: 'Counter 1', registerNo: 3 })).toBe('This replaces Counter 1 at SharEat Lipa. The new tablet takes Cash register 3 and the receipt numbers carry on. Counter 1 is signed out and stops working.');
    expect(summarySentence(store, { label: 'Counter 1', registerNo: null })).toContain('takes a new cash register.');
    expect(summarySentence(store, null)).toContain('another cashier tablet');
  });

  it('the ERP app: the explanation only, no form; a plain browser: the warning and "Use this browser anyway", no form yet', async () => {
    H.ua = 'Mozilla/5.0 ShareatShell/erp';
    const erp = await html();
    expect(erp).toContain('This is the ERP app. Open SharEat POS to set up this tablet.');
    expect(erp).not.toContain('name="label"');
    H.ua = 'Mozilla/5.0 Chrome/120';
    const web = await html();
    expect(web).toContain('This is a web browser. If you continue, THIS browser becomes a store tablet.');
    expect(web).toContain('Use this browser anyway');
    expect(web).not.toContain('name="label"');
  });

  it('is gated by pair_pos_tablet and is in the sign-in link', () => {
    expect(ROUTE_CAPABILITY['/tablet-setup']).toBe('pair_pos_tablet');
    expect(TABLET_SETUP_HREF).toBe('/tablet-setup');
    expect(src('app/sign-in/page.tsx')).toContain('href={TABLET_SETUP_HREF}');
  });
});

describe('setUpTabletAction', () => {
  it("hands THIS browser's tablet cookie to the rule (the server-side refusal), and the form's store, name and retype; success sets the new cookie and goes to /sign-in", async () => {
    H.token = 'C'.repeat(43);
    calls.setUpStoreTablet.mockResolvedValue({ token: 'new-secret' });
    const fd = new FormData();
    fd.set('storeId', STORE);
    fd.set('label', '  Counter 2 ');
    fd.set('replacePairingId', 'tab-1');
    fd.set('replaceConfirm', ' Counter 1 ');
    await expect(setUpTabletAction(fd)).rejects.toMatchObject({ to: '/sign-in' });
    const [, , input] = calls.setUpStoreTablet.mock.calls[0]!;
    expect(input, 'mutant: the cookie was not passed, so a live tablet could be set up again').toEqual({
      storeId: STORE,
      label: 'Counter 2',
      deviceToken: 'C'.repeat(43),
      replacePairingId: 'tab-1',
      replaceConfirm: 'Counter 1',
    });
    expect(calls.setPosTabletCookie).toHaveBeenCalledWith('new-secret');
  });

  it('a refusal from the rule sets no cookie and does not redirect to sign-in', async () => {
    calls.setUpStoreTablet.mockRejectedValue(new Error('refused'));
    const fd = new FormData();
    fd.set('storeId', STORE);
    fd.set('label', 'x');
    await expect(setUpTabletAction(fd)).resolves.toBeUndefined();
    expect(calls.setPosTabletCookie).not.toHaveBeenCalled();
  });
});

describe('the old settings pair form is gone (a tablet is set up on the tablet)', () => {
  it('settings/pos-tablet has no pair action and no pair form; T-766 S1: it points at Add tablet (a QR scanned by the tablet)', () => {
    const page = src('app/settings/tablets/StoreCard.tsx'); // T-667 S5: the page's cards (the old address is a redirect)
    const actions = src('app/settings/pos-tablet/actions.ts');
    expect(actions, 'mutant: the old action was restored (a second, ungated way to set a tablet up)').not.toMatch(/(?<!un)pairPosTabletAction/);
    expect(actions).not.toMatch(/(?<!un)pairPosTablet\(/);
    expect(page).not.toMatch(/(?<!un)pairPosTabletAction/);
    expect(page).not.toContain('Pair this tablet');
    expect(page).toContain('Add tablet');
    expect(src('app/settings/tablets/AddTablet.tsx')).not.toMatch(/(?<!un)pairPosTabletAction/);
  });
});
