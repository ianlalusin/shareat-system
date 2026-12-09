/**
 * verifyPosManagerApproval - the server-side check behind every POS v2 money action (refund, tender correction, unpaid-session void).
 * docs/tasks/424-pos-v2-server-approvals.md Ruling 5 + S5. Modelled line for line on `verifyAdminApproval` (`admin-approval.ts`, T-412).
 *
 * NO CLIENT FLAG IS EVER TRUSTED. The only values a request supplies are the PIN and a device id; the ERP store and the person charged both come
 * from the server (the store from the signed-in session, the cashier from the actor), never from the request body or Firestore.
 * T-667 S4 (Ian, 30 Nov 2026, decision C): a store needs NO set-up to approve. The old 'approval login' (`pos_terminal_links`) is no longer read.
 *
 * A wrong PIN is a `miss` on the SIGNED-IN CASHIER's own bucket `{ actor: cashierPersonId }` (T-416: 5 per person per rolling 24 h) -
 * never a store's sign-in budget, never the manager's own. Committed on its own so it survives the throw.
 *
 * Authority is computed IN FULL on every path (no short-circuit), so what a refusal costs does not say why it refused. Allowed iff:
 *   the PIN is right AND its owner may sign in to the org AND is not a terminal AND ((is an active admin NOT blocked from it at `erpStoreId` (T-688)) OR holds
 *   `approve_pos_correction` AT `erpStoreId`).
 * EVERY failure reads POS_APPROVAL_REFUSED - one sentence, so the message is not an oracle for "right PIN, wrong person".
 * A capped cashier reads the T-416 cap for EVERY attempt; its sentence says an administrator can clear it on their staff page.
 */
import type { Tx } from '@shareat/db';
import { sessionsRepo, accessRepo, pinAttemptsRepo, franchiseRepo } from '@shareat/db';
import type { Actor } from './authorize';
import { can, isBlockedFor } from './authorize';
import { AuthenticationError } from './errors';
import { isValidPinFormat, pinLookupHash, verifyPin } from './credentials';
import { APPROVAL_PIN_CAPPED, DUMMY_SCRYPT_HASH, runChargedPinLookup } from './sessions';

/** The ONE refusal sentence for every approval failure. */
export const POS_APPROVAL_REFUSED = 'That PIN cannot approve this. Ask a store manager.';

/**
 * The T-416 cap sentence. The charged person is the signed-in cashier, who has a staff page, so it names the two ways out that are true today: the cap
 * lifts itself after 24 hours, and an administrator can clear it on the cashier's staff page (`manage_users`, `admin/users/[personId]`).
 */
export const POS_APPROVAL_PIN_CAPPED =
  'Too many wrong manager PINs on this sign-in today. Ask a store manager: it clears itself after 24 hours, or an administrator can clear it on your staff page.';

export interface PosApprovalInput {
  orgId: string;
  /** The ERP store (from the signed-in session, never from the request body). */
  erpStoreId: string;
  pin: string;
  /** The SIGNED-IN CASHIER (the actor, never a value the device names): whose PIN bucket a wrong PIN charges. */
  cashierPersonId: string;
  deviceId?: string;
}

export async function verifyPosManagerApproval(tx: Tx | null, input: PosApprovalInput): Promise<{ approverPersonId: string }> {
  const { orgId, erpStoreId, pin, cashierPersonId } = input;
  try {
    return await runChargedPinLookup(
      tx,
      { orgId, bucket: { actor: cashierPersonId }, ...(input.deviceId ? { deviceId: input.deviceId } : {}) },
      async (lookupTx) => {
        if (!isValidPinFormat(pin)) throw new AuthenticationError(POS_APPROVAL_REFUSED);
        const credential = await sessionsRepo.findActiveCredentialByLookupHash(lookupTx, pinLookupHash(orgId, pin));
        if (!credential || credential.kind !== 'pin' || !credential.secretHash) {
          await verifyPin(pin, DUMMY_SCRYPT_HASH);
          throw new AuthenticationError(POS_APPROVAL_REFUSED);
        }
        // All of these run whatever the first answers - the matched path costs the same on every outcome.
        const verified = await verifyPin(pin, credential.secretHash);
        const owner: Actor = { personId: credential.personId, orgId };
        const isAdmin = await accessRepo.personIsActiveAdmin(lookupTx, orgId, credential.personId);
        const holdsCapability = await can(lookupTx, owner, 'approve_pos_correction', { storeId: erpStoreId });
        // T-688 audit H1: an admin's role is not enough on its own - an admin blocked from approving at THIS store is refused too (`can()` above already honours the block for the capability path).
        const adminBlocked = await isBlockedFor(lookupTx, orgId, credential.personId, 'approve_pos_correction', erpStoreId);
        const maySignIn = await accessRepo.personMaySignInToOrg(lookupTx, credential.personId, orgId);
        const ownerIsTerminal = await accessRepo.personIsTerminal(lookupTx, orgId, credential.personId);
        if (!(verified && maySignIn && !ownerIsTerminal && ((isAdmin && !adminBlocked) || holdsCapability))) {
          throw new AuthenticationError(POS_APPROVAL_REFUSED);
        }
        // T-398 S6c: break-glass log, only after every check passed, in this lookup transaction; the PIN OWNER is the person logged.
        await franchiseRepo.logBreakGlassApprovalAsApprover(lookupTx, credential.personId, 'approve_pos_correction', erpStoreId);
        return { approverPersonId: credential.personId };
      },
      { dailyMissBudget: pinAttemptsRepo.APPROVAL_DAILY_MISS_CAP, stopAutoReopenMinutes: pinAttemptsRepo.APPROVAL_CAP_AUTO_LIFT_MINUTES },
    );
  } catch (err) {
    if (err instanceof AuthenticationError && err.message === APPROVAL_PIN_CAPPED) throw new AuthenticationError(POS_APPROVAL_PIN_CAPPED);
    throw err;
  }
}

/**
 * T-525: charge ONE wrong-manager-PIN miss on the signed-in cashier's bucket, in the caller's transaction. A POS event runs `verifyPosManagerApproval` inside
 * the event's own transaction, and a refused event rolls that transaction back, charge included; the inbox calls this in the SECOND transaction, the one
 * that stores the quarantined row, so the miss commits with it (and is charged exactly once, because the first charge was rolled back). Same bucket, cap and
 * auto-lift as `verifyPosManagerApproval`. A capped bucket just refuses again and charges nothing more.
 *
 * ⛔ SERVER-ONLY, and not a door: never call it from a route or a Server Action. Its TWO callers are the events inbox (`packages/domain/src/pos/inbox.ts`) and the day close
 * (`packages/domain/src/pos/day-close.ts`, T-531: a right PIN with another person's Employee ID is charged as a miss in its own committed transaction); it is
 * exported only because the domain package cannot reach this file any other way.
 */
export async function recordPosApprovalMiss(tx: Tx, input: { orgId: string; cashierPersonId: string }): Promise<void> {
  try {
    await runChargedPinLookup(
      tx,
      { orgId: input.orgId, bucket: { actor: input.cashierPersonId } },
      async () => {
        throw new AuthenticationError(POS_APPROVAL_REFUSED);
      },
      { dailyMissBudget: pinAttemptsRepo.APPROVAL_DAILY_MISS_CAP, stopAutoReopenMinutes: pinAttemptsRepo.APPROVAL_CAP_AUTO_LIFT_MINUTES },
    );
  } catch (err) {
    if (!(err instanceof AuthenticationError)) throw err;
  }
}
