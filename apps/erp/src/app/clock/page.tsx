'use client';
// busiest-first: On shift now first, then the Today feed; both are live and left-to-right matches the glance. (T-683)

/**
 * The clock terminal. T-184. `docs/tasks/184-offline-clock-terminal.md`.
 *
 * ⛔⛔ **NOTHING ON THIS PATH MAY TOUCH THE SERVER.** Bible §5.2, binding: *"the clock terminal
 * reads and writes Firestore via the client SDK, never via Server Actions. A Server Action cannot
 * function offline."*
 *
 * ⭐ That rule has been true in prose since Phase 0 and had never once been checked.
 * `apps/erp/tests/clock-route-is-client-only.test.ts` now **fails the build** if anything reachable
 * from here imports a Server Action, `next/headers`, `@shareat/db` or `@shareat/domain` — because a
 * rule nothing enforces is a comment.
 *
 * ⚠️ There is no dead-letter here, and there is nowhere for a punch to go and die: it is in
 * Firestore or it was never written. Landmine #14 is closed at the source, not at the screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { actionFailureSentence } from '@/lib/action-failure';
import { signInWithCustomToken, signOut, onAuthStateChanged, type User } from 'firebase/auth';
import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { requestPersistentStorage, terminalFirebase } from '../../lib/terminal/firebase';
import { clearTerminalIdentity, isNetworkFailure, savedTerminalIdentity, saveTerminalIdentity, withinTokenWait } from '../../lib/terminal/identity';
import {
  resolveScan,
  watchMirrors,
  mustChooseWorkedAs,
  watchPending,
  writePunch,
  type MirroredConfig,
  type MirroredCredential,
  type MirroredDayFeed,
  type MirroredRoster,
  type PunchIntent,
  type WorkedAs,
} from '../../lib/terminal/lane';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, Banner, Button, Textarea } from '@/components/ui';
import { CashierSignInButton } from './CashierSignInButton';
import { NOT_CLOCK_SENTENCE, requestDeviceToken } from './clock-exchange';
import { FaceClock } from './FaceClock';
import { useTabletPosOn } from './TabletJobsContext';
import { useClockUpdate } from './use-clock-update';
import { usePhotoBucket } from './PhotoBucketContext';

/**
 * ⛔ **Per-PERSON, and 30 seconds — copied from v1 with its reason, not just its number.**
 *
 * v1's comment records a MEASURED incident: *"a ~25s gap between the clock-out and the stray
 * clock-in it triggered"* — long enough that a blanket re-arm delay *"can't cover it without
 * stalling the whole terminal for everyone else queued behind them."*
 *
 * ⭐ So the guard excludes ONE person's badge briefly rather than freezing the reader. A global
 * lock punishes the queue for one person's stray read. This prevents the CAUSE that
 * `MINIMUM_CREDITABLE_MINUTES` currently cleans up after.
 */
const PUNCH_COOLDOWN_MS = 30_000;

/** Minutes-from-midnight as a clock time. ⚠️ Tabular numerals in the markup keep these aligned. */
function clockTime(minute: number | null): string {
  if (minute === null || !Number.isFinite(minute)) return '—';
  const total = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

interface Scanned {
  credential: MirroredCredential;
  value: string;
  method: 'qr' | 'fingerprint';
  name: string;
}

interface Claims {
  deviceId: string;
  storeId: string;
}

export default function ClockTerminalPage() {
  const photoBucket = usePhotoBucket();
  const [user, setUser] = useState<User | null>(null);
  const [claims, setClaims] = useState<Claims | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  /** T-766 S2: what the device's own sign-in is doing. 'checking' until the SDK says whether there is a user; then at most one exchange with the server (a linked tablet). */
  const [link, setLink] = useState<'checking' | 'none' | 'no_clock'>('checking');
  const layoutPosOn = useTabletPosOn();
  const [exchangePosOn, setExchangePosOn] = useState<boolean | null>(null);
  const posOn = exchangePosOn ?? layoutPosOn;
  const exchangeStarted = useRef(false);
  /** T-774: why a signed-in tablet cannot say which terminal it is; and the user a late answer must still belong to. */
  const [identityProblem, setIdentityProblem] = useState<string | null>(null);
  const signedIn = useRef<User | null>(null);
  /** Whose ids the screen is showing. */
  const shownFor = useRef<string | null>(null);
  const identityUnconfirmed = useRef(false);
  const [durable, setDurable] = useState<boolean | null>(null);

  const [roster, setRoster] = useState<MirroredRoster[]>([]);
  const [config, setConfig] = useState<MirroredConfig | null>(null);
  const [credentials, setCredentials] = useState<MirroredCredential[]>([]);
  const [mirrorError, setMirrorError] = useState<string | null>(null);

  const [dayFeed, setDayFeed] = useState<MirroredDayFeed[]>([]);
  const [dayFeedCached, setDayFeedCached] = useState(true);
  /** T-774: with no fresh day feed the tablet does not guess in or out: the person says which. */
  const [askIntent, setAskIntent] = useState<Scanned | null>(null);
  const [scan, setScan] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  /** ⭐ The confirmation that takes over the scan panel — name large, so a glance is enough. */
  const [confirmed, setConfirmed] = useState<{ name: string; intent: PunchIntent; at: string } | null>(null);
  /** employmentId -> epoch ms until which that person's badge is ignored. §5.1. */
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({});
  /**
   * T-635 S2: a slicer who is clocking IN is asked, once, "Working today as: Slicer / Regular staff" BEFORE the punch is written. The badge was already read, so what
   * waits here is that scan; the punch is written when one of the two big buttons is pressed. Decided on the device from the mirrored roster (`isSlicer`), the
   * choice rides on the punch event, and the server decides what it means (bible §5.1: a device never computes a business outcome).
   */
  const [askWorkedAs, setAskWorkedAs] = useState<Scanned | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [pending, setPending] = useState<{ pending: number; fromCache: boolean } | null>(null);
  const [online, setOnline] = useState(true);
  const scanBox = useRef<HTMLInputElement>(null);
  /** T-659 S2: face punches waiting on this device (their photo is not yet in the bucket). */
  const [faceQueued, setFaceQueued] = useState(0);
  const [faceBusy, setFaceBusy] = useState(false);

  useClockUpdate({ pendingPunches: pending?.pending ?? null, online, busy: Boolean(faceBusy || scan || askIntent || askWorkedAs || confirmed) });

  /**
   * T-774 S2: the ID token lives one hour. Older than that and with no network, `getIdTokenResult` rejects with `auth/network-request-failed` (or hangs); the terminal then uses the
   * ids it saved for this same user (display and labelling only, see `identity.ts`). Any other failure is said on screen. Never an unhandled rejection.
   */
  const readIdentity = useCallback(async (u: User) => {
    const asked = u.getIdTokenResult();
    const accept = (token: Awaited<typeof asked>) => {
      if (signedIn.current !== u) return;
      // ⭐ The device principal, proved by a claim this server minted (T-159). The same `deviceId` travels from the token to the rules to the document to the Postgres row.
      const ids = { deviceId: String(token.claims.deviceId ?? ''), storeId: String(token.claims.storeId ?? '') };
      if (ids.deviceId && ids.storeId) saveTerminalIdentity({ uid: u.uid, ...ids });
      identityUnconfirmed.current = false;
      shownFor.current = u.uid;
      setIdentityProblem(null);
      setClaims(ids);
    };
    try {
      accept(await withinTokenWait(asked));
    } catch (err) {
      if (signedIn.current !== u) return;
      identityUnconfirmed.current = true;
      const network = isNetworkFailure(err);
      const saved = network ? savedTerminalIdentity(u.uid) : null;
      // A clock screen already working for this user is not taken away by a failed retry.
      const keep = !saved && shownFor.current === u.uid;
      if (!keep) {
        shownFor.current = saved ? u.uid : null;
        setClaims(saved);
      }
      // A slow answer that arrives after all still wins.
      asked.then(accept, () => undefined);
      setIdentityProblem(
        saved || (keep && network)
          ? null
          : navigator.onLine
            ? 'This tablet could not check its sign-in. Try again, or ask a manager.'
            : 'This tablet is offline and cannot check its sign-in. It will carry on when it is back online.',
      );
    }
  }, []);

  /** One function per signed-in user: FaceClock's effects depend on it, and this screen re-renders every second. */
  const getIdToken = useCallback(() => (signedIn.current ? signedIn.current.getIdToken() : Promise.reject(new Error('not signed in'))), []);

  useEffect(() => {
    const again = () => {
      if (identityUnconfirmed.current && signedIn.current) void readIdentity(signedIn.current);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [readIdentity]);

  // ── Identity ────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    const { auth } = terminalFirebase();
    /**
     * T-766 S2: no device sign-in -> ask the server ONCE whether this is a linked tablet with a clock terminal (the httpOnly tablet cookie is the proof; nothing is typed). A token comes back: sign in with it
     * and drop it. "No clock": say so and make sure the device user is signed out. Not a tablet (401): today's pairing screen. A terminal whose Clock was switched off while signed in has its Firebase user
     * disabled, so the SDK drops the user at the next token refresh and this same path runs, ending at the same sentence.
     */
    async function exchange() {
      const out = await requestDeviceToken();
      if (out.kind === 'token') {
        setExchangePosOn(out.posEnabled);
        try {
          await signInWithCustomToken(auth, out.customToken);
        } catch (err) {
          setLink('none');
          setPairError((err as { code?: unknown } | null)?.code === 'auth/network-request-failed' ? 'This tablet could not sign in. A terminal must sign in once while online, so check the connection and reload.' : `This tablet could not sign in. ${actionFailureSentence(err)}`);
        }
        return;
      }
      if (out.kind === 'no_clock') {
        setExchangePosOn(out.posEnabled);
        setLink('no_clock');
        clearTerminalIdentity();
        void signOut(auth).catch(() => undefined);
        return;
      }
      setLink('none');
      if (out.kind === 'error') setPairError('Could not reach the server to sign this tablet in. Check the connection and reload.');
    }
    return onAuthStateChanged(auth, (u) => {
      signedIn.current = u;
      setUser(u);
      if (!u) {
        shownFor.current = null;
        clearTerminalIdentity();
        setClaims(null);
        setIdentityProblem(null);
        if (!exchangeStarted.current) {
          exchangeStarted.current = true;
          void exchange();
        }
        return;
      }
      exchangeStarted.current = false;
      setLink('none');
      void readIdentity(u);
    });
  }, [readIdentity]);

  useEffect(() => {
    void requestPersistentStorage().then(setDurable);
  }, []);

  useEffect(() => {
    const sync = () => setOnline(typeof navigator === 'undefined' ? true : navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  // ── The mirrors ─────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!claims?.storeId) return;
    const { db } = terminalFirebase();
    return watchMirrors(db, claims.storeId, {
      roster: setRoster,
      dayFeed: (rows, fromCache) => {
        setDayFeed(rows);
        setDayFeedCached(fromCache);
      },
      dayFeedStale: () => setDayFeedCached(true),
      config: setConfig,
      credentials: setCredentials,
      error: setMirrorError,
    });
  }, [claims?.storeId]);

  /**
   * ⭐ A LIVE subscription, not a poll. A punch being acknowledged changes no document data — only
   * its metadata — so this is the only way the number ever reaches zero on its own.
   */
  useEffect(() => {
    if (!claims?.deviceId) return;
    const { db } = terminalFirebase();
    return watchPending(db, claims.deviceId, setPending);
  }, [claims?.deviceId]);

  /** ⚠️ One timer for the whole screen: cooldown countdowns and the confirmation both expire on it. */
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** T-635 S2: a question nobody answers must not leave the terminal stuck, and must not record a guess: it times out and says nothing was recorded. */
  useEffect(() => {
    if (!askIntent && !askWorkedAs) return;
    const t = setTimeout(() => {
      setAskIntent(null);
      setAskWorkedAs(null);
      setMessage({ tone: 'bad', text: 'No choice was made, so nothing was recorded. Scan your badge again.' });
      scanBox.current?.focus();
    }, 30_000);
    return () => clearTimeout(t);
  }, [askIntent, askWorkedAs]);

  useEffect(() => {
    if (!confirmed) return;
    const t = setTimeout(() => setConfirmed(null), 4000);
    return () => clearTimeout(t);
  }, [confirmed]);

  /**
   * ⭐ **Who is on the floor right now** — hot-set item 4, read at last (DEF-116/118).
   *
   * ⚠️ `status === 'open'` is the SERVER's verdict on "an in with no out". The device renders it;
   * it never derives it. Bible §5.1: *"a device never computes a business outcome offline."*
   */
  const onShift = dayFeed.filter((d) => d.status === 'open');

  /** Today's punches, newest first — the evidence that stops the anxious double-tap. */
  /** T-659 S2: the store's clock mode, from the mirrored config. 'face' = keypad + camera; anything else (or no config yet) = the badge box exactly as before. */
  const faceMode = config?.clockMode === 'face';
  const onShiftCodes = new Set(onShift.map((d) => d.staffCode).filter((c): c is string => Boolean(c)));

  const todayFeed = [...dayFeed].sort((a, b) => (b.anchorMinute ?? 0) - (a.anchorMinute ?? 0));

    // ── Pairing ─────────────────────────────────────────────────────────────────────────
  async function pair(formData: FormData) {
    const token = String(formData.get('token') ?? '').trim();
    if (!token) return setPairError('Paste the pairing token from the Attendance terminals screen.');
    setPairError(null);
    try {
      const { auth } = terminalFirebase();
      await signInWithCustomToken(auth, token);
    } catch (err) {
      // ⚠️ T-180 finding 3: a device CANNOT begin authenticating offline. Saying so plainly is the
      // difference between "this terminal is broken" and "plug it in for ten seconds".
      // Only a network failure gets the offline hint; the raw message is never shown (T-663).
      const network = (err as { code?: unknown } | null)?.code === 'auth/network-request-failed';
      const code = (err as { code?: unknown } | null)?.code;
      const badToken = code === 'auth/invalid-custom-token' || code === 'auth/custom-token-mismatch' || code === 'auth/user-token-expired';
      setPairError(
        network
          ? 'Pairing failed. A terminal must sign in once while online before it can work offline, so check the connection and try again.'
          : badToken
            ? 'This pairing code is not valid or has expired. Ask a manager for a new one.'
            : `Pairing failed. ${actionFailureSentence(err)}`,
      );
    }
  }

  const rosterOf = (employmentId: string) => roster.find((r) => r.employmentId === employmentId);

  // ── The punch ───────────────────────────────────────────────────────────────────────
  async function submitScan(e: React.FormEvent) {
    e.preventDefault();
    if (!claims) return;
    const value = scan.trim();
    if (!value) return;

    const credential = resolveScan(credentials, value);
    if (!credential) {
      /**
       * ⭐ Refused HERE, on the device, rather than written and left to quarantine.
       *
       * ⚠️ This is a deliberate exception to "the server decides". The server still decides *whose*
       * badge it is — the punch carries the credential, never a person. What the device decides is
       * that this scan matches nothing it has ever heard of, and the honest response to that is to
       * tell the person standing there, not to accept a punch that will quietly fail hours later.
       */
      setMessage({
        tone: 'bad',
        text: 'That badge is not recognised at this store. It may not be enrolled yet — see a manager.',
      });
      setScan('');
      return;
    }

    /**
     * ⛔ **THE COOLDOWN, per person.** A badge read again inside the window is IGNORED — and says
     * so. ⚠️ Silence would be indistinguishable from a broken reader, which is why this branch
     * sets a message instead of returning quietly.
     */
    const until = cooldowns[credential.employmentId] ?? 0;
    if (until > Date.now()) {
      const left = Math.ceil((until - Date.now()) / 1000);
      setMessage({
        tone: 'bad',
        text: `Just recorded — wait ${left}s before scanning again. This guards against a stray second read, not against you.`,
      });
      setScan('');
      return;
    }

    const method = credential.kind === 'card' ? 'qr' : 'fingerprint';
    if (credential.kind === 'card' && config && !config.credentialNfc) {
      setMessage({ tone: 'bad', text: 'Card clock-in is switched off for this store.' });
      setScan('');
      return;
    }

    const scanned: Scanned = { credential, value, method, name: rosterOf(credential.employmentId)?.displayName ?? 'Your badge' };
    // T-774: an offline punch does not update the day feed, so offline or on a cached feed the person says which.
    if (!online || dayFeedCached) {
      setAskIntent(scanned);
      setMessage(null);
      setScan('');
      return;
    }

    /**
     * ⭐ **THE INTENT IS DERIVED, NOT CHOSEN.** The old screen made you press "Clock in" or
     * "Clock out" BEFORE identifying yourself — an extra tap on the critical path and a whole
     * class of wrong-intent punches the system already had the answer to.
     *
     * ⚠️ The field is called `assertedIntent` precisely because it is a CLAIM the server
     * re-adjudicates from the punches. Deriving it from the mirrored day is using the field as
     * designed, not bypassing a check: if the device is wrong, the server's pairing wins.
     */
    const mine = onShift.find((d) => d.staffCode && d.staffCode === rosterOf(credential.employmentId)?.staffCode);
    const intent: PunchIntent = mine ? 'out' : 'in';

    await proceed(scanned, intent);
  }

  // T-635 S2: only a slicer clocking IN is asked. Everyone else, and every clock-out, goes straight through exactly as before.
  async function proceed(scanned: Scanned, intent: PunchIntent) {
    const who = rosterOf(scanned.credential.employmentId);
    if (who && mustChooseWorkedAs(intent, who)) {
      setAskWorkedAs(scanned);
      setMessage(null);
      setScan('');
      return;
    }
    await recordNow(scanned.credential, scanned.value, scanned.method, intent);
  }

  async function chooseIntent(intent: PunchIntent) {
    const a = askIntent;
    if (!a) return;
    setAskIntent(null);
    await proceed(a, intent);
  }

  async function recordNow(
    credential: MirroredCredential,
    value: string,
    method: 'qr' | 'fingerprint',
    intent: PunchIntent,
    workedAs?: WorkedAs,
  ) {
    if (!claims) return;
    try {
      const { db } = terminalFirebase();
      const { acknowledged } = writePunch({
        db,
        deviceId: claims.deviceId,
        storeId: claims.storeId,
        credentialKind: credential.kind,
        credentialRef: value,
        method,
        assertedIntent: intent,
        workedAs,
      });

      /**
       * ⛔ NOT awaited, and that is the whole point — see `writePunch`. Offline, the promise does
       * not settle until the server acknowledges, so awaiting it here would leave the staffer
       * staring at a screen that never responds while their punch sat safely in IndexedDB.
       *
       * ⚠️ A later failure is still surfaced, just not blocked on: this is the only place a rules
       * refusal can appear, and it may arrive minutes after the tap.
       */
      void acknowledged.catch((err: unknown) => {
        setMessage({ tone: 'bad', text: `That punch was refused by the server: ${String(err)}` });
      });

      const who = rosterOf(credential.employmentId);
      setConfirmed({
        name: who?.displayName ?? 'Recorded',
        intent,
        at: new Date().toLocaleTimeString('en-PH', {
          timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit',
        }),
      });
      setMessage(
        online
          ? null
          : { tone: 'ok', text: 'Saved on this device — it will sync when the network is back.' },
      );
      setCooldowns((c) => ({ ...c, [credential.employmentId]: Date.now() + PUNCH_COOLDOWN_MS }));
      setScan('');
    } catch (err) {
      setMessage({ tone: 'bad', text: `Could not record that: ${String(err)}` });
    } finally {
      scanBox.current?.focus();
    }
  }

  async function chooseWorkedAs(workedAs: WorkedAs) {
    const a = askWorkedAs;
    if (!a) return;
    setAskWorkedAs(null);
    await recordNow(a.credential, a.value, a.method, 'in', workedAs);
  }

  // ── Render ──────────────────────────────────────────────────────────────────────────
  if (!user || !claims?.deviceId) {
    if (link === 'checking' || (user && !claims && !identityProblem)) {
      return (
        <main className="mx-auto max-w-md space-y-5 p-6">
          <p role="status" className="text-sm text-muted">Checking this tablet.</p>
        </main>
      );
    }
    if (link === 'no_clock') {
      return (
        <main className="mx-auto max-w-md space-y-5 p-6">
          <h1 className="text-2xl font-semibold">Clock in / out</h1>
          <p role="status" data-not-clock className="text-sm font-semibold text-warning-ink">{NOT_CLOCK_SENTENCE}</p>
          {posOn ? <CashierSignInButton /> : null}
        </main>
      );
    }
    if (user && identityProblem) {
      return (
        <main className="mx-auto max-w-md space-y-4 p-4">
          <h1 className="text-2xl font-semibold">Clock in / out</h1>
          <p role="status" className="text-sm font-semibold text-warning-ink">{identityProblem}</p>
          <Button type="button" variant="secondary" onClick={() => void readIdentity(user)} className="min-h-11 w-full justify-center">
            Try again
          </Button>
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-md space-y-5 p-6">
        <div>
          <h1 className="text-2xl font-semibold">Pair this terminal</h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Paste the pairing token from the Attendance terminals screen. ⚠️ This has to happen{' '}
            <strong>while the tablet is online</strong> — a device cannot start authenticating
            offline, and it will not be able to record anything until this succeeds once.
          </p>
        </div>
        {pairError && <Banner full tone="error">{pairError}</Banner>}
        <form action={pair} className="space-y-3">
          <Textarea name="token" rows={4} placeholder="Pairing token" className="w-full font-mono text-xs" />
          <SubmitButton variant="primary" className="w-full justify-center">
            Pair
          </SubmitButton>
        </form>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-md space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Clock in / out</h1>
        {posOn ? <CashierSignInButton /> : null}
        {/* ⭐ Offline is a NORMAL state here, not an error — the whole design assumes it. */}
        <Badge
          tone={online ? 'success' : 'warning'}
          label={online ? 'Online' : 'Offline — punches are saved here'}
        />
      </div>

      {/* ⭐ The number that tells a cashier whether their clock-in is SAFE. v1's equivalent is a
          banner reading "N failed — tell a manager", with nothing behind it to open. */}
      <p className="text-xs text-neutral-600 dark:text-neutral-400">
        {pending === null
          ? 'Checking what is waiting…'
          : pending.pending === 0
            ? 'Everything on this device has synced.'
            : `${pending.pending} punch${pending.pending === 1 ? '' : 'es'} waiting to sync${
                pending.fromCache ? ' (counted on this device)' : ''
              }.`}
        {faceQueued > 0 && ` ${faceQueued} camera clock-in${faceQueued === 1 ? '' : 's'} waiting to send from this tablet.`}
        {durable === false && ' · ⚠️ This browser would not promise to keep offline data.'}
      </p>

      {identityProblem && <Banner full tone="warning">{identityProblem}</Banner>}
      {mirrorError && <Banner full tone="warning">{mirrorError}</Banner>}

      {/*
        ⛔ **THE IN/OUT TOGGLE IS GONE, deliberately.** It asked the staffer to declare an intent
        the system already knew, before it even knew who they were — an extra tap on the critical
        path and a whole class of wrong-intent punches. The intent is derived in `submitScan`.
      */}

      {/* ⭐ THE FOCAL POINT. Either the scan prompt or the confirmation — never both, never a
          layout shift between them, because the panel keeps one height. */}
      {faceMode && (
        <div className="flex items-center justify-center rounded-xl border border-neutral-300 p-4 dark:border-neutral-700">
          <FaceClock
            deviceId={claims.deviceId}
            storeId={claims.storeId}
            online={online}
            roster={roster}
            onShiftCodes={onShiftCodes}
            getIdToken={getIdToken}
            onQueueSize={setFaceQueued}
            onBusy={setFaceBusy}
            photoBucket={photoBucket}
          />
        </div>
      )}

      <div className={`flex items-center justify-center rounded-xl border border-neutral-300 p-4 dark:border-neutral-700 ${faceMode ? 'min-h-[5rem]' : 'min-h-[9.5rem]'}`}>
        {confirmed ? (
          <div className="text-center">
            <p className="text-3xl font-semibold leading-tight">{confirmed.name}</p>
            <p className="mt-1 text-sm uppercase tracking-widest text-neutral-500">
              clocked {confirmed.intent} · <span className="tabular-nums">{confirmed.at}</span>
            </p>
          </div>
        ) : askIntent ? (
          <div className="w-full space-y-3 text-center">
            <p className="text-2xl font-semibold leading-tight">{askIntent.name}</p>
            <div className="grid grid-cols-2 gap-3">
              <Button type="button" variant="primary" onClick={() => void chooseIntent('in')} className="min-h-[3.5rem] justify-center text-base">
                Clock in
              </Button>
              <Button type="button" variant="secondary" onClick={() => void chooseIntent('out')} className="min-h-[3.5rem] justify-center text-base">
                Clock out
              </Button>
            </div>
          </div>
        ) : askWorkedAs ? (
          /* T-635 S2: two big buttons (at least 56px tall), the name large so the person sees it is theirs. Nothing is written until one is pressed. */
          <div className="w-full space-y-3 text-center">
            <p className="text-2xl font-semibold leading-tight">{askWorkedAs.name}</p>
            <p className="text-sm uppercase tracking-widest text-neutral-500">Working today as</p>
            <div className="grid grid-cols-2 gap-3">
              <Button type="button" variant="primary" onClick={() => void chooseWorkedAs('slicer')} className="min-h-[3.5rem] justify-center text-base">
                Slicer
              </Button>
              <Button type="button" variant="secondary" onClick={() => void chooseWorkedAs('regular')} className="min-h-[3.5rem] justify-center text-base">
                Regular staff
              </Button>
            </div>
          </div>
        ) : (
          /* ⚠️ A plain text box on purpose: a USB badge reader and a QR scanner both TYPE. That is
             how the hardware actually behaves, so this is the real interface, not a placeholder. */
          <form onSubmit={submitScan} className="w-full space-y-3">
            <input
              ref={scanBox}
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              autoFocus={!faceMode}
              aria-label="Scan or tap your badge"
              placeholder={faceMode ? 'Or scan your badge or fingerprint here' : 'Scan or tap your badge'}
              className="w-full rounded-[10px] border border-field-border bg-field p-4 text-center text-lg text-ink"
            />
            <Button type="submit" variant="primary" className="min-h-[3rem] w-full justify-center text-base">
              Record
            </Button>
          </form>
        )}
      </div>

      {message && <Banner full tone={message.tone === 'ok' ? 'success' : 'error'}>{message.text}</Banner>}

      {/* ⭐ HOT-SET ITEM 4, RENDERED AT LAST. The mirror has carried this since T-181 and nothing
          had ever read it (DEF-116, DEF-118). Two panels, stacked on a phone and side by side on a
          tablet — the scan panel above stays dominant at both sizes. */}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-widest text-neutral-500">
            On shift now <span className="tabular-nums">({onShift.length})</span>
          </h2>
          {/* ⛔ READ-ONLY, and that is a deliberate divergence from v1, whose rows are tappable.
              The badge is the primary path here, so a tap saves nothing — while clocking a
              colleague out early costs them money, silently, recorded as their own punch. */}
          {onShift.length === 0 ? (
            <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-500 dark:border-neutral-700">
              The floor is empty.
            </p>
          ) : (
            <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {onShift.map((d) => {
                const until = Object.entries(cooldowns).find(
                  ([id]) => rosterOf(id)?.staffCode === d.staffCode,
                )?.[1];
                const left = until && until > now ? Math.ceil((until - now) / 1000) : 0;
                return (
                  <li key={d.id} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm">
                    <span className="font-medium">{d.displayName}</span>
                    <span className="tabular-nums text-xs text-neutral-500">
                      {left > 0 ? `wait ${left}s` : `since ${clockTime(d.anchorMinute)}`}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-widest text-neutral-500">Today</h2>
          {todayFeed.length === 0 ? (
            <p className="rounded-lg border border-dashed border-neutral-300 p-4 text-center text-sm text-neutral-500 dark:border-neutral-700">
              No punches yet today.
            </p>
          ) : (
            <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {todayFeed.slice(0, 8).map((d) => (
                <li key={d.id} className="flex items-baseline justify-between gap-3 px-3 py-2.5 text-sm">
                  <span className="tabular-nums text-neutral-500">{clockTime(d.anchorMinute)}</span>
                  <span className="flex-1 truncate px-2">{d.displayName}</span>
                  <span className="text-xs uppercase tracking-wide text-neutral-500">
                    {d.status === 'open' ? 'in' : clockTime(d.endMinute)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="text-xs text-neutral-500 dark:text-neutral-500">
        {roster.length} on the roster · {credentials.length} badge
        {credentials.length === 1 ? '' : 's'} known here
        {config ? '' : ' · no store settings have reached this device yet'}
      </p>

      {/*
        ⚠️ DEVELOPMENT ONLY, and it earns its place: `disableNetwork()` is what the SDK's own
        documentation prescribes for testing offline behaviour, and it is closer to a pulled cable
        than DevTools' throttling — which does not stop Firestore's already-open streams.
        This is how T-184's four browser assertions are actually run.
      */}
      {process.env.NODE_ENV !== 'production' && (
        <div className="flex gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <Button
            type="button"
            variant="secondary"
            onClick={async () => {
              await disableNetwork(terminalFirebase().db);
              setOnline(false);
            }}
            className="text-xs"
          >
            Simulate offline
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={async () => {
              await enableNetwork(terminalFirebase().db);
              setOnline(true);
            }}
            className="text-xs"
          >
            Reconnect
          </Button>
        </div>
      )}
    </main>
  );
}
