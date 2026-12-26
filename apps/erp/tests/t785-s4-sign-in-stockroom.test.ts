/** T-785 S4 (DEF-1097): a linked phone with POS and Clock off and Stockroom on goes to /stockroom, not to "no job yet". */
import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ posEnabled: false, clock: false, stockroom: false }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  usePathname: () => '/sign-in',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({}),
}));
vi.mock('../src/lib/session', async (orig) => ({ ...(await orig<object>()), readPosTabletToken: async () => 'cookie', currentSession: async () => null }));
vi.mock('../src/lib/flash', async (orig) => ({ ...(await orig<object>()), withFlash: async () => ({}) }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_org: string, run: (tx: unknown) => unknown) => run({}) }));
vi.mock('@shareat/db', async (orig) => ({ ...(await orig<object>()), clockTerminalsRepo: { getLiveByPairing: async () => (H.clock ? {} : undefined) } }));
vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<object>()),
  resolvePosTabletState: async () => ({ kind: 'live', pairing: { pairingId: 'p', orgId: 'o', storeId: 's', label: 'Phone', pairedAt: new Date(), posEnabled: H.posEnabled } }),
  resolveStockroomPhone: async () => (H.stockroom ? { pairingId: 'p', orgId: 'o', storeId: 's', label: 'Phone' } : null),
  supersededNoticeForTablet: async () => null,
}));

import SignInPage from '../src/app/sign-in/page';
import { NO_JOB_SENTENCE, tabletJobs } from '../src/app/sign-in/tablet-jobs';

const open = () =>
  SignInPage({ searchParams: Promise.resolve({}) }).then(
    (el) => (isValidElement(el) ? JSON.stringify(el, (k, v) => (k === '_owner' ? undefined : v)) : ''),
    (e: Error) => e.message,
  );

beforeEach(() => Object.assign(H, { posEnabled: false, clock: false, stockroom: false }));

describe('a linked phone with only Stockroom on', () => {
  it('goes to /stockroom', async () => {
    H.stockroom = true;
    expect(await open()).toBe('redirect:/stockroom');
  });

  it('with no switch at all still says it has no job', async () => {
    expect(await open()).toContain(NO_JOB_SENTENCE);
  });

  it('a cashier or clock job still wins over Stockroom', async () => {
    H.stockroom = true;
    H.clock = true;
    expect(await open()).toBe('redirect:/clock');
    H.clock = false;
    H.posEnabled = true;
    expect(await open()).not.toContain('redirect:/stockroom');
  });

  it('the job choice', () => {
    expect(tabletJobs(false, false, true)).toBe('stockroom');
    expect(tabletJobs(false, false, false)).toBe('none');
    expect(tabletJobs(false, true, true)).toBe('clock');
    expect(tabletJobs(true, false, true)).toBe('cashier');
  });
});
