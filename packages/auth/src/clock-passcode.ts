/**
 * verifyClockPasscode - the 6-digit passcode a staff member types at the clock tablet in face mode (T-659 S2; spec C:/shareat/659-spec.md).
 * Modelled on `verifySignerPin`, with one difference: nobody is named in advance. The passcode IS the identity claim ("I am the person who owns this
 * code"); the face match that follows is the second factor, and a mismatch only FLAGS the punch for a manager (S1). So this door answers "whose passcode is it".
 *
 * THE BUCKET. A wrong passcode is charged to a per-TERMINAL bucket: `{ store, staffCode: 'CLOCK-<terminal id>' }`, the per-Employee-ID bucket T-464 built for the
 * POS tablet, reused with a pseudo code. 5 wrong in 5 minutes pause THAT tablet's passcode pad for 5 minutes; a success clears it; there is no daily stop. Why not
 * the store bucket: it is the store's PIN sign-in budget (50 misses a day, then a manager must reopen it), and a day of ordinary clock-in typos by 30 staff must never
 * be able to stop sign-in at a branch. The charge is committed on its own (`tx = null`), so it survives the throw, exactly as every other PIN door does.
 *
 * Every failure reads ONE sentence (CLOCK_PASSCODE_REFUSED) so the message is not an oracle for "live code, wrong person". The pause has its own sentence.
 * The caller decides what the person may do (an employment at this store, or the manager capability); this returns only who typed it.
 */
import type { Tx } from '@shareat/db';
import { sessionsRepo, accessRepo } from '@shareat/db';
import { AuthenticationError } from './errors';
import { isValidPinFormat, pinLookupHash, verifyPin } from './credentials';
import { DUMMY_SCRYPT_HASH, runChargedPinLookup, STAFF_CODE_PAUSED } from './sessions';

/** The ONE refusal sentence for every clock passcode failure. */
export const CLOCK_PASSCODE_REFUSED = 'That passcode did not work. Check the six digits and try again.';
/** The pause sentence: it names no count and no person. */
export const CLOCK_PASSCODE_PAUSED = 'Too many wrong passcodes on this tablet. Wait 5 minutes, or ask your manager.';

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
  try {
    return await runChargedPinLookup(
      tx,
      // No `deviceId`: the miss log's device column is a PERSON (a paired POS tablet is one); a clock terminal is not, and the tablet is already in the bucket key.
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
      // No daily stop: tier 1 (the per-code pause) is the whole throttle for this door.
      { stopAutoReopenMinutes: null },
    );
  } catch (err) {
    if (err instanceof AuthenticationError && err.message === STAFF_CODE_PAUSED) throw new AuthenticationError(CLOCK_PASSCODE_PAUSED);
    throw err;
  }
}
