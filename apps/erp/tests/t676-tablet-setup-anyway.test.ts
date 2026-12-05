import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-676 audit - the Add/Replace select renders AFTER "Use this browser anyway" (a plain browser must tick that box first). No jsdom in this project, so the click is
 * stood in for by forcing the form's boolean state to true (`H.anyway`); without it the same markup shows the warning and the button and NO select.
 */
const { H, calls } = vi.hoisted(() => ({
  H: {
    token: null as string | null,
    state: null as null | { kind: 'live'; pairing: { pairingId: string; orgId: string; storeId: string; label: string } } | { kind: 'dead'; dead: 'removed'; label: string },
    ua: 'Mozilla/5.0 Chrome/120' as string,
    anyway: false,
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

vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>();
  return { ...actual, useState: ((init: unknown) => actual.useState(H.anyway && init === false ? true : init)) as typeof actual.useState };
});

import TabletSetupPage from '../src/app/tablet-setup/page';

const html = async () => renderToStaticMarkup(await TabletSetupPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  H.token = null;
  H.state = null;
  H.anyway = false;
  H.ua = 'Mozilla/5.0 Chrome/120';
  Object.values(calls).forEach((m) => m.mockReset());
  calls.previewTabletSetup.mockResolvedValue({ liveTablets: [{ id: 'tab-1', label: 'Counter 1', registerNo: 3 }], newRegisterNo: 4 });
});

describe('T-676 set-up page in a plain browser', () => {
  it('before "Use this browser anyway": the warning and the button, NO select', async () => {
    const out = await html();
    expect(out).toContain('Use this browser anyway');
    expect(out).not.toContain('name="replacePairingId"');
  });
  it('after it (useAnyway true): the Add/Replace select is there, Add is the default, each live tablet is a Replacing choice, the button is gone (mutant: select hidden behind the app check)', async () => {
    H.anyway = true;
    const out = await html();
    expect(out).not.toContain('Use this browser anyway');
    expect(out).toContain('name="replacePairingId"');
    expect(out).toContain('Another tablet (adds a cash register)');
    expect(out).toContain('Replacing Counter 1');
    expect(out).toContain('another cashier tablet at SharEat Lipa');
  });
});
