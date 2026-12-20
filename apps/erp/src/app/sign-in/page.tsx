import { redirect } from 'next/navigation';
import { landingForActor } from './landing';
import Link from 'next/link';
import { OldStoreSignIn } from './OldStoreSignIn';
import { EmailSignInForm } from './EmailSignInForm';
import { TabletSignInForm } from './TabletSignInForm';
import { currentSession, readPosTabletToken } from '../../lib/session';
import { resolvePosTabletState, supersededNoticeForTablet } from '@shareat/auth';
import { TABLET_SETUP_HREF, deadTabletSentence, supersededSentence } from './tablet-copy';
import { FlashBanner } from '@/components/ui';

export const metadata = { title: 'Sign in — Shareat System' };
export const dynamic = 'force-dynamic';

/** The wait the server named (a small whole number of seconds), or 0. */
const waitSecondsOf = (v: string | undefined): number => (v !== undefined && /^[0-9]{1,2}$/.test(v) ? Number(v) : 0);

interface SearchParams {
  next?: string;
  error?: string;
  /** T-761 (C3): seconds the tablet form stays disabled after a wrong try (the server's own number). */
  wait?: string;
}

/**
 * T-667 S2: the sign-in screen tells the truth about this tablet - live, dead (with the reason, never silently forgotten) or never set up.
 * The tablet cookie is never cleared here. ⛔ Invariant 7 below: the email sign-in is rendered in EVERY state (in the live state it is the
 * existing "Manager sign-in" link inside `TabletSignInForm`, which mounts `EmailSignInForm`).
 *
 * The terminal sign-in. T-304 — two layers, no pre-authentication database read at all.
 *
 * ⭐ **DEF-333 closes here, not by patching the old read.** The previous version listed every
 * store through the ordinary connection before anyone had signed in
 * (`docs/tasks/301-def-333-pre-auth-reads-under-rls.md`) — a fifth pre-authentication cross-org
 * caller bible §13 row 194's census missed, and it silently returned zero rows once production's
 * `DATABASE_URL` stopped bypassing RLS. **The fix is not to make that read work again**; it is
 * that the read no longer exists. The store is never chosen by anyone — it comes from whichever
 * terminal credential layer 1 resolves, server-side, from a token the browser cannot forge.
 *
 * Layer 1 (`TerminalSignInForm`, step 'terminal'): the store's own shared email and password —
 * the tablet, not a person. Layer 2 (same component, step 'pin'): a PIN, typed inside that
 * already-authenticated terminal context, identifying the real person. Neither layer creates a
 * `sessions` row until the PIN succeeds (invariant 2) — a terminal has not identified anybody yet.
 *
 * ⛔⛔ **Invariant 7 — the one thing that may never break.** `EmailSignInForm` below is the ADMIN
 * path and stays wired here unconditionally, whether or not a terminal credential exists in the
 * database, whether or not layer 2 errors. It is the only way back in while PIN sign-in is being
 * rebuilt, and it is the only way back in if anything here regresses later.
 */
export default async function SignInPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;

  // Already signed in? Nothing to do here.
  // ⚠️ `safeNext` and not an inline check: this line accepted `next=//evil.com` until T-232's review
  // found it, because `startsWith('/')` is true of a protocol-relative URL. One rule, one place.
  // T-464 - a PAIRED POS tablet shows Employee ID + PIN only. The pairing is resolved from the httpOnly cookie on the server, on every
  // load (so a revoke bites at once). T-667 S2: a cookie that names nothing live is NOT forgotten; the page says why it stopped working.
  const tabletToken = await readPosTabletToken();
  const tablet = tabletToken ? await resolvePosTabletState(null, tabletToken) : null;
  const pairing = tablet?.kind === 'live' ? tablet.pairing : null;

  const existing = await currentSession();
  // T-526b: a person already signed in on the paired tablet lands in the POS the same way a fresh tablet sign-in does (their own org's pairing only).
  if (existing) redirect(await landingForActor(existing.actor, sp.next ?? '', pairing && pairing.orgId === existing.actor.orgId ? { tabletStoreId: pairing.storeId } : undefined));

  if (pairing) {
    // T-676 R5: this tablet's cashier was signed out because another tablet signed in.
    const superseded = await supersededNoticeForTablet(pairing);
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-8">
        <div className="space-y-4">
          <div>
            <h1 className="text-2xl font-semibold">Sign in</h1>
            <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">Your Employee ID and PIN.</p>
            {superseded ? <p role="status" className="mt-2 text-sm font-semibold text-warning-ink">{supersededSentence(superseded.byTablet)}</p> : null}
          </div>
          <FlashBanner flash={sp} />
          <TabletSignInForm next={sp.next ?? ''} label={pairing.label} waitSeconds={waitSecondsOf(sp.wait)} />
        </div>
      </main>
    );
  }

  const dead = tablet?.kind === 'dead' ? tablet : null;
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center p-8">
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            {dead ? deadTabletSentence(dead.dead, dead.label) : 'Set up this tablet for the store, or sign in with your own email.'}
          </p>
        </div>

        <FlashBanner flash={sp} />

        <Link
          href={TABLET_SETUP_HREF}
          className="flex min-h-11 w-full items-center justify-center rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium dark:border-neutral-700"
        >
          Set up this tablet
        </Link>

        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
            <span className="text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-500 dark:dark:text-neutral-400">
              or sign in with your email
            </span>
            <span className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
          </div>
          <EmailSignInForm next={sp.next ?? ''} />
        </div>

        <OldStoreSignIn next={sp.next ?? ''} />
      </div>
    </main>
  );
}
