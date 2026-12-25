/**
 * T-464 - pairing a store's POS tablet and un-pairing it. docs/tasks/464-pos-tablet-sign-in.md s2.
 *
 * The ONLY writer of `pos_tablet_pairings`. `authorize()` comes FIRST in both (I1): capability `pair_pos_tablet`, store-scoped
 * (manager of THAT store, admin, super_admin). The pre-sign-in read of a pairing lives in `sessions.ts` (`resolvePosTablet`): the auth
 * door's closed caller list is that one file.
 *
 * pair: authorize -> the store row FOR UPDATE -> (T-676) when REPLACING a named live tablet: revoke it and end its sessions; otherwise ADD (a store has several Cashier tablets;
 *       a live tablet's name is unique in its store) -> insert the new row (only the keyed hash of the 32 random bytes is stored) -> audit `pos_tablet.paired`.
 *       The caller sets the cookie with the returned `token` (shown once, never stored) and ends the manager's own session.
 * unpair: the row FOR UPDATE -> authorize at the ROW's store -> the tier-1 confirm (retype the label) -> revoke + end sessions -> audit `pos_tablet.unpaired`.
 */
import { auditLogRepo, clockTerminalsRepo, posTabletPairingsRepo, posV1Repo, posV2Repo, refuse, type Tx } from '@shareat/db';
import { authorize, type Actor } from './authorize';
import { newSessionToken, posTabletTokenHash } from './credentials';
import { endAllForDevice, endStockroomSessions } from './sessions';

/** The httpOnly cookie that holds a paired tablet's secret. The name is public; the value is 32 random bytes. */
export const POS_TABLET_COOKIE = 'shareat_pos_tablet';

const CAPABILITY = 'pair_pos_tablet' as const;
const LABEL_MAX = 60;

const GONE = 'That tablet is not paired any more.';

const fold = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
/** Mirrors apps/erp `retypeMatches` (T-412): an empty value never matches. */
const labelsMatch = (typed: string, label: string): boolean => fold(typed) !== '' && fold(typed) === fold(label);

export async function pairPosTablet(
  tx: Tx,
  actor: Actor,
  /** `previousToken`: this browser's current pairing cookie, if any. Pairing it to another store gives that old pairing up (audit finding 4). */
  input: { storeId: string; label: string; previousToken?: string | null; /** T-676: the live tablet of this store the new one replaces; absent = add another tablet. */ replacePairingId?: string | null },
): Promise<{ pairingId: string; token: string; replaced: { id: string; label: string } | null; storeName: string }> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });

  const label = input.label.trim().replace(/\s+/g, ' ');
  if (label.length === 0 || label.length > LABEL_MAX) {
    throw refuse('pairPosTablet: label empty or too long', `Give the tablet a name of 1 to ${LABEL_MAX} characters, like "Lipa counter".`);
  }

  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!store) throw refuse(`pairPosTablet: store ${input.storeId} not in org`, 'That store was not found.');

  let previous: { id: string; label: string } | undefined;
  if (input.replacePairingId) {
    const row = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.replacePairingId);
    if (!row || row.storeId !== input.storeId || row.revokedAt) throw refuse(`pairPosTablet: ${input.replacePairingId} is not a live tablet of store ${input.storeId}`, 'The tablet to replace is not set up at this store any more.');
    previous = { id: row.id, label: row.label };
  }
  if (previous) {
    await posTabletPairingsRepo.revoke(tx, actor.orgId, previous.id, actor.personId, 'replaced by a new tablet');
    // The old tablet's live sessions end now (deviceId = the pairing id; the org is passed because a pairing is not a persons row).
    await endAllForDevice(tx, { deviceId: previous.id, actorPersonId: actor.personId, orgId: actor.orgId });
    await endStockroomSessions(tx, { pairingId: previous.id, actorPersonId: actor.personId, orgId: actor.orgId });
  }

  // ⭐ This browser was already another store's tablet: holding its cookie is what proves the right to give it up, so no second
  // capability check. Left alone it would stay live with no device behind it until the 30-day idle rule.
  const held = input.previousToken ? await posTabletPairingsRepo.findLiveByTokenHash(tx, posTabletTokenHash(input.previousToken)) : undefined;
  if (held && held.orgId === actor.orgId && held.id !== previous?.id) {
    await posTabletPairingsRepo.revoke(tx, actor.orgId, held.id, actor.personId, 'this browser was paired to another store');
    await endAllForDevice(tx, { deviceId: held.id, actorPersonId: actor.personId, orgId: actor.orgId });
    await endStockroomSessions(tx, { pairingId: held.id, actorPersonId: actor.personId, orgId: actor.orgId });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'pos_tablet.unpaired',
      storeId: held.storeId,
      entityId: held.id,
      before: { pairingId: held.id, label: held.label },
      after: { revoked: true, reason: 'this browser was paired to another store' },
      source: 'web',
    });
  }

  // T-676: the name is the tablet's handle (typed back to remove or replace it), so a live tablet of this store may not share it. The replaced tablet is revoked above, so its name is free.
  if (await posTabletPairingsRepo.liveLabelTaken(tx, actor.orgId, input.storeId, label)) {
    throw refuse(`pairPosTablet: label "${label}" is taken at store ${input.storeId}`, `This store already has a tablet called "${label}". Give this one another name, like "Counter 2".`);
  }

  const token = newSessionToken();
  const { id } = await posTabletPairingsRepo.insertPairing(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    label,
    tokenHash: posTabletTokenHash(token),
    pairedBy: actor.personId,
  });

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.paired',
    storeId: input.storeId,
    entityId: id,
    before: previous ? { pairingId: previous.id, label: previous.label } : null,
    after: { pairingId: id, label, storeId: input.storeId },
    source: 'web',
  });

  return { pairingId: id, token, replaced: previous ?? null, storeName: store.name };
}

export async function unpairPosTablet(
  tx: Tx,
  actor: Actor,
  input: {
    pairingId: string;
    confirmLabel: string;
    /** T-766 S2: disables the Firebase user of the tablet's clock terminal. The Remove action passes the real driver. Without it only the Postgres row is revoked (the row is what the ingestor checks). */
    terminalDriver?: { disable(firebaseUid: string): Promise<void> };
  },
): Promise<{ pairingId: string; label: string; sessionsEnded: number }> {
  const row = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!row) throw refuse(`unpairPosTablet: pairing ${input.pairingId} not in org`, GONE);
  await authorize(tx, actor, CAPABILITY, { storeId: row.storeId });
  if (row.revokedAt) throw refuse(`unpairPosTablet: pairing ${row.id} already revoked`, GONE);

  // Row 329 tier-1 confirm: the label is typed back, compared by the SAME rule as the page's `retypeMatches` (NFC, trim, collapsed spaces, case-folded).
  if (!labelsMatch(input.confirmLabel, row.label)) {
    throw refuse('unpairPosTablet: confirm label does not match', `Type the tablet's name exactly as shown ("${row.label}") to un-pair it.`);
  }

  // T-676 R8: a till with sales since its last Z must close its day first (its takings are counted by that Z); a till with none may go.
  const till = await posV2Repo.getTerminalForPairing(tx, actor.orgId, row.storeId, row.id);
  if (till && (await posV2Repo.tillHasUnclosedSales(tx, actor.orgId, row.storeId, till.id))) {
    throw refuse(`unpairPosTablet: till ${till.id} has sales since its last Z`, 'Close its day (Z) first. This tablet has sales that no Z has counted yet.');
  }

  await posTabletPairingsRepo.revoke(tx, actor.orgId, row.id, actor.personId, 'un-paired by a manager');
  const { ended } = await endAllForDevice(tx, { deviceId: row.id, actorPersonId: actor.personId, orgId: actor.orgId });
  await endStockroomSessions(tx, { pairingId: row.id, actorPersonId: actor.personId, orgId: actor.orgId });

  // T-766 S2: removing a tablet also revokes its live clock terminal. Authority is the removal itself (`pair_pos_tablet` above): taking a device out of service can only lower access, so it does not need the
  // admin-only `provision_clock_terminal` that SWITCHING a clock on needs. Fail-closed: if the Firebase user cannot be disabled the removal is refused and can be tried again.
  const clock = await clockTerminalsRepo.getLiveByPairing(tx, actor.orgId, row.id);
  if (clock) {
    if (input.terminalDriver) await input.terminalDriver.disable(clock.firebaseUid);
    await clockTerminalsRepo.markRevoked(tx, { id: clock.id, at: new Date(), by: actor.personId, reason: 'Tablet removed' });
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'clock_terminal.revoked',
      storeId: row.storeId,
      entityId: clock.id,
      before: { terminalId: clock.id },
      after: { revoked: true, reason: 'Tablet removed' },
      source: 'web',
    });
  }

  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.unpaired',
    storeId: row.storeId,
    entityId: row.id,
    before: { label: row.label, storeId: row.storeId },
    after: { revoked: true, sessionsEnded: ended },
    source: 'web',
  });
  return { pairingId: row.id, label: row.label, sessionsEnded: ended };
}
