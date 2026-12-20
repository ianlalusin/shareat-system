/**
 * T-766 S2 - the Clock switch of a linked tablet: one tablet, one live clock terminal.
 * Capability `provision_clock_terminal` (admin, super_admin: docs/decisions/CAPABILITY-MATRIX.md).
 *
 * ⛔ **No token ever leaves this file toward a person.** `switchClockOn` provisions the terminal exactly as the Attendance screen does, then DROPS the custom token that `provisionTerminal` returns: it is
 * not returned, not stored, not logged. The tablet gets its OWN token from `exchangeClockToken`, which runs on the tablet's httpOnly cookie, never on a person's screen.
 *
 * Three callers, three kinds of authority, kept apart on purpose:
 *  - `switchClockOn` / `switchClockOff`: a person with `provision_clock_terminal` at the tablet's own store (loaded here, never taken from the request).
 *  - `exchangeClockToken`: the TABLET, proven by its cookie (the route resolved the pairing on the auth door). No `authorize()`: there is no person. It reads the tablet's live terminal and nothing the request says.
 *  - `revokeClocksOfDeadTablets`: the daily job, under the system principal.
 */
import { auditLogRepo, clockTerminalsRepo, posTabletPairingsRepo, refuse, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { activateTerminal, provisionTerminal, revokeTerminal, terminalTokenInput, type TerminalIdentityDriver } from './terminals';

const CAPABILITY = 'provision_clock_terminal' as const;
const GONE = 'That tablet is not set up any more.';

export const CLOCK_SWITCHED_OFF_REASON = 'Switched off in Tablets';
export const CLOCK_TABLET_REMOVED_REASON = 'Tablet removed';
/** The one sentence a tablet shows when it is not a clock terminal (also what the clock page says). */
export const TABLET_NOT_CLOCK = 'This tablet is not set as a clock terminal. Ask a manager.';

/**
 * Switch the Clock ON for a tablet. Returns the terminal's id and whether anything changed: a second switch-on finds the live terminal and changes nothing (the pairing row is locked, and the
 * partial unique index of migration 0354 is the backstop). A switch-on after a switch-off makes a NEW terminal row (the old one stays, revoked, with its history).
 */
export async function switchClockOn(tx: Tx, actor: Actor, driver: TerminalIdentityDriver, input: { pairingId: string }): Promise<{ terminalId: string; changed: boolean }> {
  const pairing = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!pairing) throw refuse(`switchClockOn: pairing ${input.pairingId} not in org`, GONE);
  await authorize(tx, actor, CAPABILITY, { storeId: pairing.storeId });
  if (pairing.revokedAt) throw refuse(`switchClockOn: pairing ${pairing.id} already revoked`, GONE);

  const live = await clockTerminalsRepo.getLiveByPairing(tx, actor.orgId, pairing.id);
  if (live) return { terminalId: live.id, changed: false };

  // ⛔ Only the terminal is kept. The token `provisionTerminal` mints is dropped here (see the header).
  const { terminal } = await provisionTerminal(tx, actor, driver, { storeId: pairing.storeId, label: pairing.label, pairingId: pairing.id });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'clock_terminal.switched_on',
    storeId: pairing.storeId,
    entityId: terminal.id,
    before: null,
    after: { terminalId: terminal.id, pairingId: pairing.id, label: terminal.label },
    source: 'web',
  });
  return { terminalId: terminal.id, changed: true };
}

/** Switch the Clock OFF: the tablet's live terminal is revoked (reason "Switched off in Tablets"). Nothing to switch off is not an error. */
export async function switchClockOff(tx: Tx, actor: Actor, driver: TerminalIdentityDriver, input: { pairingId: string }): Promise<{ changed: boolean }> {
  const pairing = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!pairing) throw refuse(`switchClockOff: pairing ${input.pairingId} not in org`, GONE);
  await authorize(tx, actor, CAPABILITY, { storeId: pairing.storeId });
  const live = await clockTerminalsRepo.getLiveByPairing(tx, actor.orgId, pairing.id);
  if (!live) return { changed: false };
  await revokeTerminal(tx, actor, driver, { terminalId: live.id, reason: CLOCK_SWITCHED_OFF_REASON });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'clock_terminal.switched_off',
    storeId: pairing.storeId,
    entityId: live.id,
    before: { terminalId: live.id },
    after: { revoked: true, reason: CLOCK_SWITCHED_OFF_REASON },
    source: 'web',
  });
  return { changed: true };
}

export type ClockExchange =
  | { readonly kind: 'token'; readonly customToken: string }
  /** The tablet is live but has no live clock terminal (never switched on, or switched off / revoked). */
  | { readonly kind: 'no_clock' };

/**
 * The tablet's own exchange. `pairing` is what the auth door resolved from the httpOnly cookie (live, within 30 days); the uid and the claims come from the pairing's LIVE terminal row and nothing else.
 * Activation (`activatedAt`) is stamped here: nothing else in the app ever called `activateTerminal`, and the device signs in with this token the moment it has it. The pairing's `last_used_at` is stamped
 * too (the 30-day rule: a clock-only tablet in daily use stays alive).
 */
export async function exchangeClockToken(tx: Tx, driver: Pick<TerminalIdentityDriver, 'mintCustomToken'>, pairing: { pairingId: string; orgId: string; storeId: string }): Promise<ClockExchange> {
  const terminal = await clockTerminalsRepo.getLiveByPairing(tx, pairing.orgId, pairing.pairingId);
  if (!terminal || terminal.storeId !== pairing.storeId) return { kind: 'no_clock' };
  if (!terminal.activatedAt) await activateTerminal(tx, { terminalId: terminal.id });
  await posTabletPairingsRepo.touchLastUsed(tx, pairing.orgId, pairing.pairingId);
  return { kind: 'token', customToken: await driver.mintCustomToken(terminalTokenInput(terminal)) };
}

export interface DeadClockOutcome {
  readonly revoked: number;
  readonly failed: number;
}

/**
 * The daily job's per-org step: every live clock terminal whose tablet is gone (removed) or unused for 30 days is revoked, its Firebase user disabled, and the act audited as the system.
 * `revoked_by` is the person who switched the terminal on (the revoke triple needs a person). One terminal failing never stops the next.
 */
export async function revokeClocksOfDeadTablets(tx: Tx, orgId: string, driver: Pick<TerminalIdentityDriver, 'disable'>): Promise<DeadClockOutcome> {
  let revoked = 0;
  let failed = 0;
  for (const { terminal, reason } of await clockTerminalsRepo.listOfDeadTablets(tx, orgId, posTabletPairingsRepo.PAIRING_IDLE_DAYS)) {
    if (!terminal.provisionedBy) {
      failed += 1;
      continue;
    }
    try {
      await driver.disable(terminal.firebaseUid);
      await clockTerminalsRepo.markRevoked(tx, { id: terminal.id, at: new Date(), by: terminal.provisionedBy, reason });
      await auditLogRepo.appendSystem(tx, orgId, {
        action: 'clock_terminal.revoked',
        storeId: terminal.storeId,
        entityId: terminal.id,
        before: { terminalId: terminal.id },
        after: { revoked: true, reason },
        source: 'web',
      });
      revoked += 1;
    } catch {
      failed += 1;
    }
  }
  return { revoked, failed };
}
