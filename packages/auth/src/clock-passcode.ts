/**
 * verifyClockPasscode - the 6-digit passcode a staff member types at the clock tablet in face mode (T-659 S2; spec C:/shareat/659-spec.md).
 * Modelled on `verifySignerPin`, with one difference: nobody is named in advance. The passcode IS the identity claim ("I am the person who owns this
 * code"); the face match that follows is the second factor, and a mismatch only FLAGS the punch for a manager (S1). So this door answers "whose passcode is it".
 *
 * THE BUCKETS (T-659 S4, BOSS ruling H1). Two, charged in this order, exactly as the POS tablet's Employee-ID sign-in nests them (`signInWithStaffCodeAndPin`):
 *   1. the STORE bucket, the same budget `signInWithPin` spends: 10 wrong in 60 s pause the store's passcode doors, 50 wrong in a day STOP them until a manager reopens.
 *      This is what makes a stolen tablet token (or a fleet of them) unable to guess a six-digit space: the bound is per STORE, not per tablet. A day of ordinary clock-in
 *      typos stays far below 50, and a correct passcode refunds its own charge, so honest use never spends it.
 *   2. the per-TERMINAL bucket `{ store, staffCode: 'CLOCK-<terminal id>' }`: 5 wrong in 5 minutes pause THAT tablet for 5 minutes (a decaying window), and a per-terminal
 *      DAILY cap (`CLOCK_TERMINAL_DAILY_MISS_CAP`) stops it for the day (auto-lifting after 24 h). A correct passcode gives back ONLY its own charge: it NEVER clears the misses
 *      already on the bucket, so one legitimate clock-in between two guesses cannot reset a guesser (the old "a success clears it" let an attacker with one known code
 *      guess forever).
 * Both charges are committed on their own (`tx = null`), so they survive the throw, exactly as every other PIN door does. A refusal that is a THROTTLE (a pause or a stop)
 * carries `throttled: true`, so the ingestor can tell "wrong code" (quarantine) from "slow down" (retry after the cooldown).
 *
 * Every failure reads ONE sentence (CLOCK_PASSCODE_REFUSED) so the message is not an oracle for "live code, wrong person". The pause has its own sentence.
 * The caller decides what the person may do (an employment at this store, or the manager capability); this returns only who typed it.
 */
import type { Tx } from '@shareat/db';
import { sessionsRepo, accessRepo, pinAttemptsRepo, withOrgPrincipal } from '@shareat/db';
import { AuthenticationError } from './errors';
import { isValidPinFormat, pinLookupHash, verifyPin } from './credentials';
import { DUMMY_SCRYPT_HASH, runChargedPinLookup } from './sessions';

/** The ONE refusal sentence for every clock passcode failure. */
export const CLOCK_PASSCODE_REFUSED = 'That passcode did not work. Check the six digits and try again.';
/** The pause sentence: it names no count and no person. It is the same whether the tablet's own bucket or the store's tripped. */
export const CLOCK_PASSCODE_PAUSED = 'Too many wrong passcodes. Wait 5 minutes, or ask your manager.';

/** The most wrong passcodes ONE tablet may make in a day before it is stopped (it lifts by itself after 24 hours). Twice the store-wide per-minute budget's single window. */
export const CLOCK_TERMINAL_DAILY_MISS_CAP = 20;
/** How long a stopped tablet stays stopped. */
export const CLOCK_TERMINAL_STOP_MINUTES = 1440;

export interface ClockPasscodeInput {
  orgId: string;
  /** The terminal's own store: the throttle row hangs on it. */
  storeId: string;
  /** The provisioned clock terminal (clock_terminals.id): one throttle bucket per tablet. */
  terminalId: string;
  passcode: string;
}

/** The throttle key of one clock tablet. Exported so a test can pin it. */
export const clockBucketKey = (terminalId: string): string => `CLOCK-${terminalId}`;

export async function verifyClockPasscode(tx: Tx | null, input: ClockPasscodeInput): Promise<{ personId: string }> {
  const { orgId, passcode } = input;
  // A pad that is ALREADY paused or stopped refuses without charging anything (a refused attempt writes nothing: T-303's lock-clobber rule, and it keeps a deferred event the
  // relay retries every minute from spending the store's sign-in budget).
  const peek = async (t: Tx) => {
    const store = await pinAttemptsRepo.peekThrottle(t, orgId, { store: input.storeId });
    const tablet = await pinAttemptsRepo.peekThrottle(t, orgId, { store: input.storeId, staffCode: clockBucketKey(input.terminalId) }, { stopAutoReopenMinutes: CLOCK_TERMINAL_STOP_MINUTES });
    return store.paused || store.stopped || tablet.paused || tablet.stopped;
  };
  if (await (tx ? peek(tx) : withOrgPrincipal(orgId, peek))) throw new AuthenticationError(CLOCK_PASSCODE_PAUSED, { throttled: true });
  try {
    // No `deviceId`: the miss log's device column is a PERSON (a paired POS tablet is one); a clock terminal is not, and the tablet is already in the bucket key.
    return await runChargedPinLookup(tx, { orgId, bucket: { store: input.storeId } }, () =>
      runChargedPinLookup(
        tx,
        { orgId, bucket: { store: input.storeId, staffCode: clockBucketKey(input.terminalId) } },
        async (lookupTx) => {
        if (!isValidPinFormat(passcode)) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
        const credential = await sessionsRepo.findActiveCredentialByLookupHash(lookupTx, pinLookupHash(orgId, passcode));
        if (!credential || credential.kind !== 'pin' || !credential.secretHash) {
          await verifyPin(passcode, DUMMY_SCRYPT_HASH);
          throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
        }
        // All of these run whatever the first answers: the matched path costs the same on every outcome.
        const verified = await verifyPin(passcode, credential.secretHash);
        const maySignIn = await accessRepo.personMaySignInToOrg(lookupTx, credential.personId, orgId);
        const isTerminal = await accessRepo.personIsTerminal(lookupTx, orgId, credential.personId);
        if (!(verified && maySignIn && !isTerminal)) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
        return { personId: credential.personId };
        },
        { dailyMissBudget: CLOCK_TERMINAL_DAILY_MISS_CAP, stopAutoReopenMinutes: CLOCK_TERMINAL_STOP_MINUTES, keepCounterOnSuccess: true },
      ),
    );
  } catch (err) {
    // Every throttle (the store's pause or stop, the tablet's pause or daily stop) reads the one sentence and says "slow down", never "wrong".
    if (err instanceof AuthenticationError && err.throttled) throw new AuthenticationError(CLOCK_PASSCODE_PAUSED, { throttled: true });
    throw err;
  }
}
