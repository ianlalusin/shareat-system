/**
 * T-766 S1 - linking a tablet by QR, the manager's half. The tablet's half (claim, poll) is `claimTabletLink` / `resolveTabletLinkStatus` in `packages/auth/src/sessions.ts`.
 *
 * ADD TABLET: a manager (`pair_pos_tablet` AT THAT STORE) makes a request; the page shows a QR holding a one-time secret that works 5 minutes. A tablet scans it and claims it (first claim wins;
 * a second claim marks the request CONTESTED). The manager reads 4 digits off the tablet in their hand and TYPES them: the server compares (3 wrong cancel the request). Approve inserts the
 * `pos_tablet_pairings` row whose `cookie_digest` is the request's `device_digest` - the cookie the tablet already holds becomes the pairing's cookie, and the secret never travelled back.
 *
 * ⛔ Order in every manager action: `authorize()` at the request's own store first; the store row `FOR UPDATE` (the lock `pairPosTablet` takes, so the order store -> request/pairing never inverts);
 * then the request row `FOR UPDATE`. The page NEVER receives the match code or either digest. No secret, digest or match code goes into an audit payload.
 */
import { auditLogRepo, posTabletPairingsRepo, posV1Repo, posV2Repo, refuse, tabletLinkRequestsRepo, type Tx } from '@shareat/db';
import {
  TABLET_LINK_APPROVE_SECONDS,
  TABLET_LINK_CODE_SECONDS,
  TABLET_LINK_WRONG_CODE_LIMIT,
  authorize,
  endAllForDevice,
  endStockroomSessions,
  newSessionToken,
  normaliseMatchCode,
  posTabletTokenHash,
  tabletLinkQrString,
  type Actor,
} from '@shareat/auth';
import { timingSafeEqual } from 'node:crypto';
import { createTerminal, linkTerminal } from './terminals';
import { pickRegister } from './tablet-setup';

const CAPABILITY = 'pair_pos_tablet' as const;
const LABEL_MAX = 60;
const MAX_REGISTER_NO = 99;

const NO_REQUEST = 'That request is not there any more. Make a new one.';

/** The panel's states. `contested` and `timed_out` are dead ends: the manager makes a new code. */
export type TabletLinkView =
  | { readonly state: 'open' }
  | { readonly state: 'waiting'; readonly deviceNote: string; readonly nextTabletNo: number }
  | { readonly state: 'contested' }
  | { readonly state: 'expired' }
  | { readonly state: 'timed_out' }
  | { readonly state: 'approved'; readonly pairingId: string }
  | { readonly state: 'closed' };

/** Gives a tablet that may sell its cash register (the next number) if it has none yet. Same rule as set-up: a NEW register, never an orphan's. */
async function ensureRegister(tx: Tx, actor: Actor, storeId: string, pairingId: string): Promise<void> {
  const tills = await posV2Repo.listTillsWithTabletState(tx, actor.orgId, storeId);
  if (tills.some((t) => t.pairingId === pairingId)) return;
  const pick = pickRegister(tills, null);
  if (pick.terminalNo > MAX_REGISTER_NO) {
    throw refuse(`tablet-link: store ${storeId} has no free cash register number`, 'This store has no free cash register number left. Ask an administrator.');
  }
  const terminalId = pick.id ?? (await createTerminal(tx, actor, { storeId, terminalNo: pick.terminalNo })).terminalId;
  await linkTerminal(tx, actor, { storeId, terminalId, pairingId });
}

/**
 * ADD TABLET. Makes a request and returns the QR string ONCE: it exists only in this result and in the page's memory (never stored, logged or re-shown). Any earlier open request of
 * this person at this store is cancelled first.
 */
export async function createTabletLinkRequest(tx: Tx, actor: Actor, input: { storeId: string }): Promise<{ requestId: string; qr: string; seconds: number }> {
  await authorize(tx, actor, CAPABILITY, { storeId: input.storeId });
  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, input.storeId);
  if (!store) throw refuse(`createTabletLinkRequest: store ${input.storeId} not in org`, 'That store was not found.');

  for (const old of await tabletLinkRequestsRepo.listOpenForCreatorForUpdate(tx, actor.orgId, input.storeId, actor.personId)) {
    if (await tabletLinkRequestsRepo.decide(tx, actor.orgId, old.id, { decision: 'cancelled', decidedBy: actor.personId })) {
      await auditLogRepo.append(tx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'tablet_link.declined',
        storeId: input.storeId,
        entityId: old.id,
        before: null,
        after: { requestId: old.id, decision: 'cancelled', reason: 'a new code was made' },
        source: 'web',
      });
    }
  }

  const secret = newSessionToken();
  const { id } = await tabletLinkRequestsRepo.insert(tx, {
    orgId: actor.orgId,
    storeId: input.storeId,
    codeDigest: posTabletTokenHash(secret),
    createdBy: actor.personId,
    codeSeconds: TABLET_LINK_CODE_SECONDS,
  });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'tablet_link.requested',
    storeId: input.storeId,
    entityId: id,
    before: null,
    after: { requestId: id, storeId: input.storeId },
    source: 'web',
  });
  return { requestId: id, qr: tabletLinkQrString(id, secret), seconds: TABLET_LINK_CODE_SECONDS };
}

/** What the manager's panel shows now (asked every 3 seconds while it is open). Read-only; authorized at the request's own store. Never carries the match code. */
export async function tabletLinkView(tx: Tx, actor: Actor, input: { requestId: string }): Promise<TabletLinkView> {
  const row = await tabletLinkRequestsRepo.getById(tx, actor.orgId, input.requestId, TABLET_LINK_APPROVE_SECONDS);
  if (!row) throw refuse(`tabletLinkView: request ${input.requestId} not in org`, NO_REQUEST);
  await authorize(tx, actor, CAPABILITY, { storeId: row.storeId });
  if (row.decision === 'approved') return { state: 'approved', pairingId: row.pairingId! }; // ! is safe: approved <=> pairing_id set (CHECK)
  if (row.decision !== null) return { state: 'closed' };
  if (row.claimedAt === null) return row.codeWindowOpen ? { state: 'open' } : { state: 'expired' };
  if (row.contestedAt !== null) return { state: 'contested' };
  if (!row.approveWindowOpen) return { state: 'timed_out' };
  return { state: 'waiting', deviceNote: row.deviceNote ?? '', nextTabletNo: await posTabletPairingsRepo.nextTabletNo(tx, actor.orgId, row.storeId) };
}

export type ApproveResult =
  | { readonly ok: true; readonly pairingId: string; readonly tabletNo: number; readonly label: string }
  /** The digits did not match; `left` tries remain. Nothing else changed. */
  | { readonly ok: false; readonly reason: 'wrong_code'; readonly left: number }
  /** The third wrong code (or the approve window had passed): the request is cancelled and the tablet is told. */
  | { readonly ok: false; readonly reason: 'cancelled' | 'late' };

/** Constant-time compare of two 4-digit strings. */
function sameDigits(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * APPROVE. The manager typed the 4 digits read off the tablet in their hand. A wrong code (or a late approval) is RETURNED, not thrown, so the count and the cancellation commit;
 * every other refusal throws and writes nothing.
 */
export async function approveTabletLink(
  tx: Tx,
  actor: Actor,
  input: { requestId: string; storeId: string; typedCode: unknown; label: string; posEnabled: boolean; stockroomEnabled?: boolean },
): Promise<ApproveResult> {
  const peek = await tabletLinkRequestsRepo.getById(tx, actor.orgId, input.requestId, TABLET_LINK_APPROVE_SECONDS);
  if (!peek) throw refuse(`approveTabletLink: request ${input.requestId} not in org`, NO_REQUEST);
  await authorize(tx, actor, CAPABILITY, { storeId: peek.storeId });
  if (peek.storeId !== input.storeId) {
    throw refuse(`approveTabletLink: request ${peek.id} belongs to store ${peek.storeId}, not ${input.storeId}`, 'That request is for another store. Make a new one here.');
  }
  const store = await posV1Repo.lockStoreForUpdate(tx, actor.orgId, peek.storeId);
  if (!store) throw refuse(`approveTabletLink: store ${peek.storeId} not in org`, 'That store was not found.');
  const row = await tabletLinkRequestsRepo.getForUpdate(tx, actor.orgId, input.requestId, TABLET_LINK_APPROVE_SECONDS);
  if (!row) throw refuse(`approveTabletLink: request ${input.requestId} vanished`, NO_REQUEST);

  // C2: claimed, undecided, not contested, same store - all under the request row's lock, so a double Approve makes ONE pairing.
  if (row.decision !== null) throw refuse(`approveTabletLink: request ${row.id} is already ${row.decision}`, 'That request is already closed. Make a new one if you still need the tablet.');
  if (row.claimedAt === null || row.matchCode === null || row.deviceDigest === null) {
    throw refuse(`approveTabletLink: request ${row.id} is not claimed`, 'No tablet has scanned this code yet.');
  }
  if (row.contestedAt !== null) throw refuse(`approveTabletLink: request ${row.id} is contested`, 'Another device tried this code. Make a new one.');

  if (!row.approveWindowOpen) {
    await tabletLinkRequestsRepo.decide(tx, actor.orgId, row.id, { decision: 'cancelled', decidedBy: actor.personId });
    await auditDeclined(tx, actor, row.storeId, row.id, 'cancelled', 'not approved in time');
    return { ok: false, reason: 'late' };
  }

  const typed = normaliseMatchCode(input.typedCode);
  if (typed === null) throw refuse(`approveTabletLink: typed code for ${row.id} is not 4 digits`, 'Type the 4 digits shown on the tablet.');
  if (!sameDigits(typed, row.matchCode)) {
    const wrong = await tabletLinkRequestsRepo.addWrongCode(tx, actor.orgId, row.id);
    if (wrong >= TABLET_LINK_WRONG_CODE_LIMIT) {
      await tabletLinkRequestsRepo.decide(tx, actor.orgId, row.id, { decision: 'cancelled', decidedBy: actor.personId });
      await auditDeclined(tx, actor, row.storeId, row.id, 'cancelled', 'too many wrong codes');
      return { ok: false, reason: 'cancelled' };
    }
    return { ok: false, reason: 'wrong_code', left: TABLET_LINK_WRONG_CODE_LIMIT - wrong };
  }

  const label = input.label.trim().replace(/\s+/g, ' ');
  if (label.length === 0 || label.length > LABEL_MAX) {
    throw refuse('approveTabletLink: label empty or too long', `Give the tablet a name of 1 to ${LABEL_MAX} characters, like "Counter 1".`);
  }
  if (await posTabletPairingsRepo.liveLabelTaken(tx, actor.orgId, row.storeId, label)) {
    throw refuse(`approveTabletLink: label "${label}" is taken at store ${row.storeId}`, `This store already has a tablet called "${label}". Give this one another name.`);
  }

  // The pairing's cookie digest comes ONLY from the request's device digest (unique, so one request cannot make two pairings).
  const { id: pairingId, tabletNo } = await posTabletPairingsRepo.insertPairing(tx, {
    orgId: actor.orgId,
    storeId: row.storeId,
    label,
    tokenHash: row.deviceDigest,
    pairedBy: actor.personId,
    posEnabled: input.posEnabled,
    stockroomEnabled: input.stockroomEnabled === true,
  });
  await tabletLinkRequestsRepo.decide(tx, actor.orgId, row.id, { decision: 'approved', decidedBy: actor.personId, pairingId });
  if (input.posEnabled) await ensureRegister(tx, actor, row.storeId, pairingId);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.paired',
    storeId: row.storeId,
    entityId: pairingId,
    before: null,
    after: { pairingId, label, storeId: row.storeId, tabletNo, posEnabled: input.posEnabled, stockroomEnabled: input.stockroomEnabled === true, via: 'qr', requestId: row.id },
    source: 'web',
  });
  return { ok: true, pairingId, tabletNo, label };
}

async function auditDeclined(tx: Tx, actor: Actor, storeId: string, requestId: string, decision: 'declined' | 'cancelled', reason: string): Promise<void> {
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'tablet_link.declined',
    storeId,
    entityId: requestId,
    before: null,
    after: { requestId, decision, reason },
    source: 'web',
  });
}

/** DECLINE (a tablet has claimed it) or CANCEL (nobody has yet). Either way the request is closed and a waiting tablet is told on its next ask. */
export async function declineTabletLink(tx: Tx, actor: Actor, input: { requestId: string }): Promise<{ decision: 'declined' | 'cancelled' }> {
  const peek = await tabletLinkRequestsRepo.getById(tx, actor.orgId, input.requestId, TABLET_LINK_APPROVE_SECONDS);
  if (!peek) throw refuse(`declineTabletLink: request ${input.requestId} not in org`, NO_REQUEST);
  await authorize(tx, actor, CAPABILITY, { storeId: peek.storeId });
  const row = await tabletLinkRequestsRepo.getForUpdate(tx, actor.orgId, input.requestId, TABLET_LINK_APPROVE_SECONDS);
  if (!row) throw refuse(`declineTabletLink: request ${input.requestId} vanished`, NO_REQUEST);
  if (row.decision !== null) throw refuse(`declineTabletLink: request ${row.id} is already ${row.decision}`, 'That request is already closed.');
  const decision = row.claimedAt === null ? 'cancelled' : 'declined';
  await tabletLinkRequestsRepo.decide(tx, actor.orgId, row.id, { decision, decidedBy: actor.personId });
  await auditDeclined(tx, actor, row.storeId, row.id, decision, decision === 'declined' ? 'declined by a manager' : 'cancelled by a manager');
  return { decision };
}

/**
 * THE POS SWITCH. `pair_pos_tablet` at the tablet's own store. Off: cashier sign-in on this tablet is refused (every POS caller reads `posEnabled`) and its open cashier sessions end now.
 * On: nothing else is needed; a tablet that never had a cash register gets one.
 */
export async function setTabletPosEnabled(tx: Tx, actor: Actor, input: { pairingId: string; enabled: boolean }): Promise<{ pairingId: string; enabled: boolean; sessionsEnded: number }> {
  const row = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!row) throw refuse(`setTabletPosEnabled: pairing ${input.pairingId} not in org`, 'That tablet is not set up any more.');
  await authorize(tx, actor, CAPABILITY, { storeId: row.storeId });
  if (row.revokedAt) throw refuse(`setTabletPosEnabled: pairing ${row.id} already revoked`, 'That tablet is not set up any more.');
  if (row.posEnabled === input.enabled) return { pairingId: row.id, enabled: row.posEnabled, sessionsEnded: 0 };
  if (!(await posTabletPairingsRepo.setPosEnabled(tx, actor.orgId, row.id, input.enabled))) {
    throw refuse(`setTabletPosEnabled: pairing ${row.id} changed under the switch`, 'That tablet is not set up any more.');
  }
  let sessionsEnded = 0;
  if (input.enabled) await ensureRegister(tx, actor, row.storeId, row.id);
  else sessionsEnded = (await endAllForDevice(tx, { deviceId: row.id, actorPersonId: actor.personId, orgId: actor.orgId })).ended;
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.pos_set',
    storeId: row.storeId,
    entityId: row.id,
    before: { posEnabled: row.posEnabled },
    after: { posEnabled: input.enabled, sessionsEnded },
    source: 'web',
  });
  return { pairingId: row.id, enabled: input.enabled, sessionsEnded };
}

/**
 * T-785 S3: the Stockroom switch. `pair_pos_tablet` at the tablet's own store. Off: Employee ID + PIN on `/stockroom` is refused and the phone's open stockroom session ends now.
 */
export async function setTabletStockroomEnabled(tx: Tx, actor: Actor, input: { pairingId: string; enabled: boolean }): Promise<{ pairingId: string; enabled: boolean; sessionsEnded: number }> {
  const row = await posTabletPairingsRepo.getByIdForUpdate(tx, actor.orgId, input.pairingId);
  if (!row) throw refuse(`setTabletStockroomEnabled: pairing ${input.pairingId} not in org`, 'That tablet is not set up any more.');
  await authorize(tx, actor, CAPABILITY, { storeId: row.storeId });
  if (row.revokedAt) throw refuse(`setTabletStockroomEnabled: pairing ${row.id} already revoked`, 'That tablet is not set up any more.');
  if (row.stockroomEnabled === input.enabled) return { pairingId: row.id, enabled: row.stockroomEnabled, sessionsEnded: 0 };
  if (!(await posTabletPairingsRepo.setStockroomEnabled(tx, actor.orgId, row.id, input.enabled))) {
    throw refuse(`setTabletStockroomEnabled: pairing ${row.id} changed under the switch`, 'That tablet is not set up any more.');
  }
  const sessionsEnded = input.enabled ? 0 : (await endStockroomSessions(tx, { pairingId: row.id, actorPersonId: actor.personId, orgId: actor.orgId })).ended;
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos_tablet.stockroom_set',
    storeId: row.storeId,
    entityId: row.id,
    before: { stockroomEnabled: row.stockroomEnabled },
    after: { stockroomEnabled: input.enabled, sessionsEnded },
    source: 'web',
  });
  return { pairingId: row.id, enabled: input.enabled, sessionsEnded };
}
