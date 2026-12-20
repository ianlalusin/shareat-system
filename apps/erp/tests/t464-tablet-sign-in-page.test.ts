import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-464 - the ERP half of the POS tablet sign-in: docs/tasks/464-pos-tablet-sign-in.md s4 and Verification "The page renders correctly".
 *
 *   - /sign-in with NO cookie: today's page (terminal form + email form), no Employee ID box;
 *   - /sign-in with a LIVE pairing: ONLY Employee ID + PIN and the small "Manager sign-in" link; the email form is behind the link;
 *     nothing the browser could use to name an org or a store is in the markup;
 *   - /sign-in with a DEAD cookie (revoked / stale / forged): today's page again, and the cookie-forgetting control is mounted;
 *   - signInWithTabletPinAction reads ONLY staffCode and pin (and next) from the form; the pairing comes from the cookie, never the form;
 *     a success sets the session cookie and refreshes the pairing cookie; a dead pairing clears the cookie and says the flat sentence.
 *
 * The auth package and the heavy form components are mocked for the same reason sign-in-config-notice.test.ts gives (the import tree is
 * ~4.6 s cold). The real behaviour against Postgres is t464-tablet-sign-in.test.ts in packages/auth.
 */
const { H, calls } = vi.hoisted(() => ({
  H: {
    token: null as string | null,
    pairing: null as { pairingId: string; orgId: string; storeId: string; label: string; posEnabled: boolean } | null,
    dead: null as { dead: 'replaced' | 'removed' | 'unused'; label: string } | null, // T-667 S2
    superseded: null as { byTablet: string | null } | null, // T-676 R5
  },
  calls: {
    signInOnPairedTablet: vi.fn(),
    setSessionCookie: vi.fn(),
    setPosTabletCookie: vi.fn(),
    clearPosTabletCookie: vi.fn(),
  },
}));

// Partial mock: the real error classes and sentences (the sign-in message policy checks `instanceof AuthenticationError`), a faked pairing lookup and sign-in.
vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<typeof import('@shareat/auth')>()),
  resolvePosTabletState: vi.fn(async () => (H.pairing ? { kind: 'live', pairing: H.pairing } : H.dead ? { kind: 'dead', ...H.dead } : null)),
  signInOnPairedTablet: (...a: unknown[]) => calls.signInOnPairedTablet(...a),
  supersededNoticeForTablet: vi.fn(async () => H.superseded),
  resolveTabletLinkStatus: vi.fn(async () => null), // T-766 S1: no waiting link request (the 2nd lookup when the tablet lookup is null)
}));
vi.mock('../src/lib/session', () => ({
  currentSession: vi.fn(async () => null),
  readPosTabletToken: vi.fn(async () => H.token),
  setSessionCookie: (...a: unknown[]) => calls.setSessionCookie(...a),
  setPosTabletCookie: (...a: unknown[]) => calls.setPosTabletCookie(...a),
  clearPosTabletCookie: (...a: unknown[]) => calls.clearPosTabletCookie(...a), // T-667 S2: no longer exported; kept so a restored clear is caught by its call count
  setPosPromoteCookie: vi.fn(), // T-526: the action sets the promote flag after a success
  clearSessionCookie: vi.fn(),
  readSessionToken: vi.fn(),
  setSetupIdentityCookie: vi.fn(),
}));
vi.mock('../src/lib/firebase-auth-admin', () => ({ verifyFirebaseIdToken: vi.fn() }));
vi.mock('../src/app/sign-in/lib', () => ({
  NOT_LINKED_MESSAGE: 'x',
  resolveVerifiedSignIn: vi.fn(),
  safeNext: (raw: string) => (/^\/(?![/\\])/.test(raw) ? raw : '/sales-days'),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error(`redirect:${to}`), { to });
  },
}));
vi.mock('../src/app/sign-in/EmailSignInForm', () => ({ EmailSignInForm: () => createElement('div', { 'data-email-form': '' }) }));
vi.mock('../src/app/sign-in/OldStoreSignIn', () => ({ OldStoreSignIn: () => createElement('div', { 'data-old-store': '' }) }));
vi.mock('@/components/ui', async (orig) => ({ ...(await orig<typeof import('@/components/ui')>()), FlashBanner: () => null }));

import { AuthenticationError, TABLET_NOT_PAIRED } from '@shareat/auth';
import SignInPage from '../src/app/sign-in/page';
import { signInWithTabletPinAction } from '../src/app/sign-in/actions';
import { decodeFlash } from '../src/lib/flash';
import { FLASH_COOKIE, currentJar } from './helpers/flash-jar';

/** T-760 S-16: the refusal sentence now travels in the signed flash cookie, not in the address. */
const flashedError = (): string => (decodeFlash(currentJar().get(FLASH_COOKIE)!.value) as { msg: { error?: string } }).msg.error ?? '';

async function html(sp: Record<string, string> = {}): Promise<string> {
  const el = await SignInPage({ searchParams: Promise.resolve(sp) });
  return renderToStaticMarkup(el);
}

beforeEach(() => {
  H.token = null;
  H.pairing = null;
  H.dead = null;
  H.superseded = null;
  Object.values(calls).forEach((m) => m.mockReset());
});

describe('/sign-in T-676 R5 the displaced cashier is told who took over', () => {
  const live = { pairingId: 'p1', orgId: 'o1', storeId: 's1', label: 'Tablet 1', posEnabled: true };
  it('a LIVE tablet whose cashier was signed out by another tablet shows one plain line naming it', async () => {
    H.token = 'A'.repeat(43);
    H.pairing = live;
    H.superseded = { byTablet: 'Tablet 2' };
    const out = await html();
    expect(out, 'mutant: the line is not shown').toContain('Signed in on Tablet 2 instead.');
    expect(out).toContain('name="staffCode"');
  });
  it('no line when nobody displaced it, and a tablet-less line when the server could not tell which', async () => {
    H.token = 'A'.repeat(43);
    H.pairing = live;
    expect(await html()).not.toContain('Signed in on');
    H.superseded = { byTablet: null };
    expect(await html()).toContain('Signed in on another tablet instead.');
  });
});

describe('/sign-in', () => {
  it('never set up (no cookie): "Set up this tablet", the email form and the small old-store link; no Employee ID box, no full old form', async () => {
    const out = await html();
    expect(out).toContain('Set up this tablet');
    expect(out, 'invariant 7: email form in this state').toContain('data-email-form');
    expect(out).toContain('data-old-store');
    expect(out).not.toContain('name="staffCode"');
    expect(out).not.toContain('data-terminal-form');
  });

  it('a LIVE pairing: only Employee ID + PIN and the small "Manager sign-in" link (which mounts the email form); no tenancy id reaches the markup', async () => {
    H.token = 'A'.repeat(43);
    H.pairing = { pairingId: 'pairing-secret-1', orgId: 'org-secret-1', storeId: 'store-secret-1', label: 'Lipa counter', posEnabled: true };
    const out = await html();
    expect(out).toContain('name="staffCode"');
    expect(out).toContain('name="pin"');
    expect(out).toContain('Employee ID');
    // the form refuses letters and a 4th digit itself (the server refuses them again): digits only, at most 3, a numeric keypad
    expect(out).toContain('pattern="[0-9]{1,3}"');
    expect(out).toContain('maxLength="3"');
    expect(out).toContain('inputMode="numeric"');
    expect(out).toContain('Lipa counter');
    expect(out, 'invariant 7: the way to the email form is on screen in the live state (mutant: link removed)').toContain('Manager sign-in');
    expect(out).not.toContain('data-old-store');
    expect(out).not.toContain('Set up this tablet');
    for (const secret of ['org-secret-1', 'store-secret-1', 'pairing-secret-1', H.token]) expect(out, `T-304 invariant 9: ${secret}`).not.toContain(secret);
  });

  it.each([
    ['replaced', 'was replaced by another tablet'],
    ['removed', 'A manager removed'],
    ['unused', 'was not used for 30 days'],
  ] as const)('a DEAD cookie (%s): says why, offers "Set up this tablet" AND the email form (invariant 7), keeps the cookie', async (dead, sentence) => {
    H.token = 'B'.repeat(43);
    H.dead = { dead, label: 'Lipa counter' };
    const out = await html();
    expect(out).toContain(sentence);
    expect(out).toContain('Lipa counter');
    expect(out).toContain('Set up this tablet');
    expect(out, 'mutant: the email form dropped from the dead state').toContain('data-email-form');
    expect(out).toContain('data-old-store');
    expect(out).not.toContain('name="staffCode"');
    expect(out, 'the dead cookie is never forgotten by the page').not.toContain('data-forget-dead');
    expect(calls.clearPosTabletCookie).not.toHaveBeenCalled();
  });

  it('a forged or unknown cookie (lookup returns null) reads as never set up', async () => {
    H.token = 'C'.repeat(43);
    const out = await html();
    expect(out).toContain('Set up this tablet');
    expect(out).toContain('data-email-form');
  });

  it('no old words on the screen: terminal, pairing, till, approval login', async () => {
    for (const setup of [() => {}, () => { H.token = 'B'.repeat(43); H.dead = { dead: 'unused', label: 'Lipa counter' }; }]) {
      H.dead = null; setup();
      const out = (await html()).toLowerCase();
      for (const w of ['terminal', 'pairing', 'paired', ' till', 'approval login']) expect(out, w).not.toContain(w);
    }
  });
});

describe('signInWithTabletPinAction', () => {
  const form = (o: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.set(k, v);
    return fd;
  };
  const redirectOf = async (fd: FormData): Promise<string> => {
    try {
      await signInWithTabletPinAction(fd);
    } catch (e) {
      return (e as { to: string }).to;
    }
    throw new Error('expected a redirect');
  };

  it('reads ONLY staffCode and pin from the form; the pairing is the cookie\'s; a success sets the session, refreshes the pairing cookie, and goes to next', async () => {
    H.token = 'C'.repeat(43);
    calls.signInOnPairedTablet.mockResolvedValue({ token: 'sess-token', expiresAt: new Date('2099-01-01'), sessionId: 's', personId: 'p', pairing: {} });
    const to = await redirectOf(
      form({ staffCode: '7', pin: '123456', next: '/till', cookieToken: 'FORGED', orgId: 'o', storeId: 's', pairingId: 'x', personId: 'y' }),
    );
    expect(to).toBe('/till');
    expect(calls.signInOnPairedTablet).toHaveBeenCalledTimes(1);
    expect(calls.signInOnPairedTablet.mock.calls[0]![1], 'mutant: a form field reaches the sign-in').toEqual({ cookieToken: 'C'.repeat(43), staffCode: '7', pin: '123456' });
    expect(calls.setSessionCookie).toHaveBeenCalledWith('sess-token', new Date('2099-01-01'));
    expect(calls.setPosTabletCookie).toHaveBeenCalledWith('C'.repeat(43));
    expect(calls.clearPosTabletCookie).not.toHaveBeenCalled();
  });

  it('no live pairing: the flat sentence on /sign-in, no session cookie, and the dead cookie is NOT cleared (T-667 S2)', async () => {
    H.token = null;
    calls.signInOnPairedTablet.mockRejectedValue(new AuthenticationError(TABLET_NOT_PAIRED));
    const to = await redirectOf(form({ staffCode: '7', pin: '123456' }));
    expect(to).toMatch(/^\/sign-in\?/);
    expect(decodeURIComponent(to), 'T-760: no sentence in the address').not.toContain(TABLET_NOT_PAIRED);
    expect(flashedError()).toContain(TABLET_NOT_PAIRED);
    expect(calls.setSessionCookie).not.toHaveBeenCalled();
    expect(calls.clearPosTabletCookie, 'mutant: restore the clear on a refused submit').not.toHaveBeenCalled();
  });

  it('a wrong Employee ID / PIN keeps the pairing cookie and says the flat sentence', async () => {
    H.token = 'D'.repeat(43);
    calls.signInOnPairedTablet.mockRejectedValue(new AuthenticationError('Sign-in failed: that Employee ID and PIN do not match.'));
    const to = await redirectOf(form({ staffCode: '7', pin: '000000', next: '/x' }));
    expect(decodeURIComponent(to)).toContain('next=/x');
    expect(decodeURIComponent(to)).not.toContain('Employee ID and PIN do not match');
    expect(flashedError()).toContain('Employee ID and PIN do not match');
    expect(calls.clearPosTabletCookie).not.toHaveBeenCalled();
  });
});
