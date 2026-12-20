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
 *
 * ⭐ T-761 S1 - EMPLOYEE ID + PIN. A PIN alone never identifies anybody any more: the ID (the staff number, 1 to 3 digits, unique per store) says WHO, the PIN proves it. The door resolves the
 * live employment AT THIS STORE by staff number, takes that person's live PIN and runs `verifyPin`; it no longer reads `lookup_hash`. Unknown ID, no PIN, wrong PIN, not allowed to sign in and a
 * terminal identity are ONE sentence (CLOCK_PASSCODE_REFUSED) and the slow hash always runs (the dummy hash), so neither the words nor the timing say which. Three buckets, charged in this order:
 *   1. `PINDAY-<n>` - the daily ceiling for the claimed ID (PIN_DAY_MISS_CEILING in 24 h), shared with the till's ID + PIN sign-in. Past it the door stops CHECKING that ID (no hash runs, so a
 *      right PIN does not get through either): it throws `ClockIdCeilingError` and the caller raises ONE item for the manager.
 *   2. the tablet's bucket (unchanged limits), 3. `CLOCKID-<n>` - 5 wrong in 5 minutes pause that ID at the clock only (not the till's own bucket for the same person).
 * The store-wide bucket is NOT charged on this path: a PIN alone finds nobody, so a stolen tablet cannot spread guesses across the store's people.
 */
import type { Tx } from '@shareat/db';
import { sessionsRepo, accessRepo, employmentRepo, pinAttemptsRepo, withOrgPrincipal } from '@shareat/db';
import { AuthenticationError } from './errors';
import { isValidPinFormat, pinLookupHash, verifyPin } from './credentials';
import { DUMMY_SCRYPT_HASH, runChargedPinLookup } from './sessions';
import { PIN_DAY_MISS_CEILING, PIN_DAY_STOP_MINUTES, clockIdBucketKey as clockIdKey, pinDayBucketKey, staffNumberKey } from '@shareat/core/pin-rules';
import { parseTabletEmployeeId } from './tablet-employee-id';

/** The ONE refusal sentence for every clock passcode failure. */
export const CLOCK_PASSCODE_REFUSED = 'That Employee ID and PIN do not match.';
/** The pause sentence: it names no count and no person. It is the same whether the tablet's own bucket or the store's tripped. */
export const CLOCK_PASSCODE_PAUSED = 'Too many wrong passcodes. Wait 5 minutes, or ask your manager.';
/** T-761: the pause (or the daily stop) of ONE Employee ID. It says what still works. */
export const CLOCK_ID_PAUSED = 'Too many wrong tries for that Employee ID. Use your face or badge, or ask a manager.';

/** T-761: the daily ceiling of one claimed Employee ID was reached: the door did not check anything. The caller raises the manager item; `number` is the staff number without leading zeros. */
export class ClockIdCeilingError extends AuthenticationError {
  constructor(readonly number: string) {
    super(CLOCK_ID_PAUSED, { throttled: true });
    this.name = 'ClockIdCeilingError';
  }
}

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
  /**
   * T-761: the claimed Employee ID (the staff number, 1 to 3 digits). Absent ONLY for a sealed event queued before the upgrade, which is still resolved by the PIN alone until slice 4 ships
   * (`legacyPinOnly`): the caller must say so on purpose, so a door that forgets the ID refuses instead of quietly finding somebody from six digits.
   */
  employeeId?: string;
  legacyPinOnly?: true;
}

/** The throttle key of one clock tablet. Exported so a test can pin it. */
export const clockBucketKey = (terminalId: string): string => `CLOCK-${terminalId}`;

export async function verifyClockPasscode(tx: Tx | null, input: ClockPasscodeInput): Promise<{ personId: string }> {
  if (input.employeeId !== undefined) return verifyClockIdAndPin(tx, input as ClockPasscodeInput & { employeeId: string });
  // No ID and not the explicit legacy case: refuse flatly (no charge, nothing found from a PIN alone).
  if (input.legacyPinOnly !== true) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
  // T-761 S4 removes this: PIN-only legacy sealed events
  return verifyClockPinOnlyLegacy(tx, input);
}

/** The ID + PIN door (T-761 S1). See the header. */
async function verifyClockIdAndPin(tx: Tx | null, input: ClockPasscodeInput & { employeeId: string }): Promise<{ personId: string }> {
  const { orgId, passcode } = input;
  // Public rules (1 to 3 digits, six digits) are refused before any charge, as the till's sign-in does.
  const typed = parseTabletEmployeeId(input.employeeId);
  if (typed === null || !isValidPinFormat(passcode)) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
  const n = staffNumberKey(typed);
  const dayKey = pinDayBucketKey(n);
  const idKey = clockIdKey(n);
  const peek = async (t: Tx) => {
    const day = await pinAttemptsRepo.peekThrottle(t, orgId, { store: input.storeId, staffCode: dayKey }, { stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES });
    const tablet = await pinAttemptsRepo.peekThrottle(t, orgId, { store: input.storeId, staffCode: clockBucketKey(input.terminalId) }, { stopAutoReopenMinutes: CLOCK_TERMINAL_STOP_MINUTES });
    const id = await pinAttemptsRepo.peekThrottle(t, orgId, { store: input.storeId, staffCode: idKey });
    return { ceiling: day.stopped, tablet: tablet.paused || tablet.stopped, id: id.paused || id.stopped };
  };
  const seen = await (tx ? peek(tx) : withOrgPrincipal(orgId, peek));
  if (seen.ceiling) throw new ClockIdCeilingError(n);
  if (seen.tablet) throw new AuthenticationError(CLOCK_PASSCODE_PAUSED, { throttled: true });
  if (seen.id) throw new AuthenticationError(CLOCK_ID_PAUSED, { throttled: true });
  try {
    return await runChargedPinLookup(
      tx,
      { orgId, bucket: { store: input.storeId, staffCode: dayKey } },
      () =>
        runChargedPinLookup(
          tx,
          { orgId, bucket: { store: input.storeId, staffCode: clockBucketKey(input.terminalId) } },
          () =>
            runChargedPinLookup(
              tx,
              { orgId, bucket: { store: input.storeId, staffCode: idKey } },
              async (lookupTx) => {
                const employment = await employmentRepo.findLiveEmploymentByStaffNumber(lookupTx, orgId, input.storeId, n);
                const credential = employment ? (await sessionsRepo.listLiveForPerson(lookupTx, employment.personId)).find((c) => c.kind === 'pin' && !!c.secretHash) : undefined;
                // The slow hash runs on EVERY path (the dummy when there is no one, or no PIN), so the work does not say which of them it was.
                const verified = await verifyPin(passcode, credential?.secretHash ?? DUMMY_SCRYPT_HASH);
                const maySignIn = employment ? await accessRepo.personMaySignInToOrg(lookupTx, employment.personId, orgId) : false;
                const isTerminal = employment ? await accessRepo.personIsTerminal(lookupTx, orgId, employment.personId) : false;
                if (!(employment && credential && verified && maySignIn && !isTerminal)) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
                return { personId: employment.personId };
              },
              { keepCounterOnSuccess: true },
            ),
          { dailyMissBudget: CLOCK_TERMINAL_DAILY_MISS_CAP, stopAutoReopenMinutes: CLOCK_TERMINAL_STOP_MINUTES, keepCounterOnSuccess: true },
        ),
      { dailyMissBudget: PIN_DAY_MISS_CEILING, stopAutoReopenMinutes: PIN_DAY_STOP_MINUTES, keepCounterOnSuccess: true, dailyOnly: true },
    );
  } catch (err) {
    if (err instanceof AuthenticationError && err.throttled) {
      // The daily ceiling is the ONLY throttle that can be thrown from the outer layer with the default sentence of a STOP; read it from the bucket rather than the sentence.
      const after = await (tx ? peek(tx) : withOrgPrincipal(orgId, peek));
      if (after.ceiling) throw new ClockIdCeilingError(n);
      throw new AuthenticationError(after.id && !after.tablet ? CLOCK_ID_PAUSED : CLOCK_PASSCODE_PAUSED, { throttled: true });
    }
    throw err;
  }
}

async function verifyClockPinOnlyLegacy(tx: Tx | null, input: ClockPasscodeInput): Promise<{ personId: string }> {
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
