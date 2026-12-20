/**
 * Face clock-in, the clock tablet's side of the server. T-659 S2. Spec: C:/shareat/659-spec.md. S1 (face.ts) is the notice, enrolment and the 1:1 match; this file is
 * what the tablet talks to: "who is this" (online, before the camera opens) and the face punch the ingestor records (online or hours later).
 *
 * ## Who is trusted with what
 * - The PASSCODE is the identity claim. It is never checked on the device (no hash there): it travels with the punch and is verified here through the one PIN door
 *   (`verifyClockPasscode`, throttled per tablet). A wrong passcode records NOTHING.
 * - The FACE is the second factor, and it only ever FLAGS. A low score, no enrolled face, a garbled vector or a missing challenge records the punch and marks it
 *   for a manager. The punch is lost only when the passcode is wrong or the tablet is not ours.
 * - The tablet computes the selfie's embedding; the server compares it (face templates never reach a device, bible s5.3). Nothing here returns a score: the person
 *   sees a sentence, a manager (S3) sees a verdict.
 * - A manager OVERRIDE (camera down, or the person objects to it) carries the manager's own passcode; they must hold `manage_attendance` at this store and be
 *   somebody other than the person clocking in. The verdict is 'override' and the row is born approved by them.
 *
 * ## Privacy
 * A quarantined face event is stored WITHOUT the passcodes, the embedding and the sealed blob (`redactFaceEvent`): a wrong passcode must not leave a real one, and a biometric must
 * not sit in the quarantine table. The cost is that Retry cannot heal a face event; the person punches again.
 *
 * ## T-659 S4 (BOSS rulings of 6 Dec) - how a face punch reaches the server, and what 'matched' now needs
 * - ONLINE the tablet POSTs the punch to `/api/clock/face/punch` with its terminal ID token: the secrets travel once, over TLS, and are verified here directly (`face-online.ts`). Nothing is
 *   written to Firestore or IndexedDB.
 * - OFFLINE the tablet SEALS the passcode(s) and the embedding to this server's public key (`@shareat/core/face-seal`, RSA-OAEP + AES-GCM, bound to clientPunchId + deviceId + occurredAt).
 *   The Firestore inbox document and the tablet's IndexedDB hold ciphertext only; `openFaceEvent` opens it here. A relay event carrying a CLEAR passcode or embedding is refused.
 * - 'matched' needs a SERVER nonce: signed for this terminal, person and passcode (`readFaceChallengeNonce`), fresh (challenge seconds + slack), claimed for the FIRST time (a unique
 *   index), and the punch must arrive ONLINE. An offline or relayed punch, a local nonce, a stale one or a reused one is always 'flagged' for a manager. Only the word "recorded"
 *   is ever written back to Firestore.
 * - CONSENT is checked at ingest: a person with no live consent has their punch recorded flagged, with NO embedding and NO photo kept (M7).
 * - A throttle PAUSE is not a wrong code: the event is left unprocessed and retried after the cooldown (M6).
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { env } from '@shareat/core/env';
import { openSealed } from '@shareat/core/face-seal';
import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import {
  AuthenticationError,
  IdWaitError,
  AuthorizationError,
  CLOCK_ID_PAUSED,
  CLOCK_PASSCODE_REFUSED,
  ClockIdCeilingError,
  TillIdCeilingError,
  authorize,
  resolveClockTerminal,
  issueFaceChallengeNonce,
  readFaceChallengeNonce,
  type FaceNonceSubject,
  verifyClockPasscode,
} from '@shareat/auth';
import { attendanceConfigRepo, attendanceFaceRepo, clockTerminalsRepo, employmentRepo, filesRepo, inboxQuarantineRepo, personsRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { FACE_CHALLENGE_KINDS, type FaceChallengeKind, type FaceNonceSource } from '@shareat/db/schema';
import { PURPOSE_LIMITS } from '../files/limits';
import { inspectPunchJpeg } from '../files/punch-jpeg';
import { resolveStorageDriver, type StorageDriver } from '../files/driver';
import { refuse } from '../shared/refusal';
import { ruleValue } from '../business-rules/rules';
import { toShiftDay } from './shift-day';
import {
  recordPunchFace,
  rollAutoTemplate,
  verifyFacePunch,
  type FaceOverrideVerdict,
  type FaceVerdictResult,
} from './face';

// ---------------------------------------------------------------------------------------------------------------------
// The private path of a punch photo
// ---------------------------------------------------------------------------------------------------------------------
/**
 * Where the tablet uploads the selfie (INTAKE), and the ONLY place the ingestor looks for it: derived from the terminal's own id and the punch id, never from a path the event
 * carries. The tablet has no org in its token (only deviceId + storeId), so intake is `punch-photos/{terminalId}/{clientPunchId}.jpg`, and the segment is what
 * `firebase/storage.rules` matches against the terminal's own token (create-only, never readable by any device). The spec named `punch-photos/{org}/{terminal}/...`; the org
 * segment is added on the way in (below), which also moves the object OUT of the only place a device may write.
 */
export function punchPhotoIntakePath(terminalId: string, clientPunchId: string): string {
  return `punch-photos/${terminalId}/${clientPunchId}.jpg`;
}

/**
 * Where the photo LIVES once the ingestor has taken it: `orgs/{org}/punch-photos/{terminal}/{clientPunchId}.jpg` (the stored-file path check demands the `orgs/{org}/` shape).
 * No storage rule matches this path, so no device can read, replace or delete it; only the server (Admin SDK) touches it.
 */
export function punchPhotoPath(orgId: string, terminalId: string, clientPunchId: string): string {
  return `orgs/${orgId}/punch-photos/${terminalId}/${clientPunchId}.jpg`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The event the tablet files (the face half of an inbox document)
// ---------------------------------------------------------------------------------------------------------------------
/** The extra fields a face punch carries on the inbox document. ⛔ Never the photo bytes. */
export interface FaceEventFields {
  /** ⛔ In the clear ONLY inside the server (the online route's request, or after `openFaceEvent`): never on a Firestore document, never in IndexedDB (sealed into `faceCipher` there). */
  facePasscode: string;
  /** Absent when the camera was down (an override) or no face was found. */
  faceEmbedding?: number[];
  /** 0 to 1: the detector's confidence for the captured frame. */
  faceQuality?: number;
  challengeKind?: string;
  challengeNonce?: string;
  challengeStartedAt?: number;
  challengeCompletedAt?: number;
  /** The tablet uploaded `punchPhotoPath(...)` before filing this event. */
  hasPhoto?: boolean;
  /** A manager's own passcode: this punch is an override. */
  overridePasscode?: string;
  /** T-761: the Employee ID the person claimed (1 to 3 digits). ⛔ Sealed with the passcode when offline; the document's clear fields do not change. Required on every event. */
  employeeId?: string;
  /** T-761: the manager's own Employee ID on an override. */
  overrideEmployeeId?: string;
  /** The sealed blob an OFFLINE tablet files in place of the five secret fields above (passcodes, embedding, quality, challenge facts). */
  faceCipher?: string;
}

/** The fields an inbox document may carry that the ingestor scrubs after reading (the Firestore driver deletes these keys). */
export const FACE_SECRET_FIELDS = ['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceCipher'] as const;

/** The only fields a sealed blob may carry back into the event once opened (an allow-list: the blob cannot smuggle `deviceId` or `assertedIntent` over the plaintext ones). */
export const FACE_SEALED_KEYS = ['facePasscode', 'overridePasscode', 'employeeId', 'overrideEmployeeId', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt'] as const;

/** The shape Firestore's storage rule also enforces on the document id: letters, digits and dashes, 8 to 64. It is also the photo's file name. */
export const CLIENT_PUNCH_ID_PATTERN = /^[0-9A-Za-z-]{8,64}$/;

/** Why a face event is malformed, or null. Pure. The shared event checks (clientPunchId, terminal, intent) are the ingestor's. */
export function faceEventErrors(e: Record<string, unknown>): string | null {
  const problems: string[] = [];
  if (typeof e.clientPunchId !== 'string' || !CLIENT_PUNCH_ID_PATTERN.test(e.clientPunchId)) problems.push('clientPunchId is not 8 to 64 letters, digits or dashes');
  if (typeof e.facePasscode !== 'string' || !/^\d{6}$/.test(e.facePasscode)) problems.push('facePasscode is not six digits');
  if (e.overridePasscode !== undefined && e.overridePasscode !== null && (typeof e.overridePasscode !== 'string' || !/^\d{6}$/.test(e.overridePasscode))) {
    problems.push('overridePasscode is not six digits');
  }
  for (const k of ['employeeId', 'overrideEmployeeId'] as const) {
    if (e[k] !== undefined && e[k] !== null && (typeof e[k] !== 'string' || !/^[0-9]{1,3}$/.test(e[k] as string))) problems.push(`${k} is not one to three digits`);
  }
  if (e.faceEmbedding !== undefined && e.faceEmbedding !== null && !Array.isArray(e.faceEmbedding)) problems.push('faceEmbedding is not a list');
  if (e.faceQuality !== undefined && e.faceQuality !== null && !(typeof e.faceQuality === 'number' && e.faceQuality >= 0 && e.faceQuality <= 1)) {
    problems.push('faceQuality is not between 0 and 1');
  }
  if (e.challengeKind !== undefined && e.challengeKind !== null && !FACE_CHALLENGE_KINDS.includes(e.challengeKind as FaceChallengeKind)) {
    problems.push(`challengeKind "${String(e.challengeKind)}" is not recognised`);
  }
  for (const k of ['challengeStartedAt', 'challengeCompletedAt'] as const) {
    if (e[k] !== undefined && e[k] !== null && !(typeof e[k] === 'number' && Number.isFinite(e[k] as number))) problems.push(`${k} is not a timestamp`);
  }
  return problems.length ? problems.join('; ') : null;
}

/** A copy of a face event with the passcodes and the embedding removed: what the quarantine table may keep. Any other event is returned as it came. */
export function redactFaceEvent(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const e = raw as Record<string, unknown>;
  if (e.method !== 'face') return raw;
  const out: Record<string, unknown> = { ...e };
  for (const k of FACE_SECRET_FIELDS) delete out[k];
  out.redacted = 'passcodes and face data removed before storing';
  return out;
}

/** How a face event reached the server: straight from the tablet's own request (online, nothing parked), or through the Firestore inbox relay (the tablet was offline). */
export type FaceVia = 'online' | 'relay';

export type OpenedFaceEvent =
  | { kind: 'ok'; event: Record<string, unknown> }
  /** The sealed blob cannot be opened YET (no server key configured): leave the event unprocessed; it is retried when the key is set. */
  | { kind: 'defer'; detail: string }
  | { kind: 'bad'; detail: string };

/**
 * Turns the document a tablet filed into the event the ingestor reads. ONLINE the secrets are already in the request body (never persisted): they are passed through. Through the RELAY
 * they must be sealed (`faceCipher`): a relay document carrying a clear passcode, override passcode or embedding is refused, so a Firestore document with a clear secret can never
 * become a punch (and the scrub deletes it). The sealed blob is opened with the private key and the binding recomputed from the PLAINTEXT part of the document, so a blob lifted onto
 * another punch, tablet or time does not open.
 */
export async function openFaceEvent(raw: Record<string, unknown>, via: FaceVia, deps: { privateKey?: string | null } = {}): Promise<OpenedFaceEvent> {
  if (via === 'online') return { kind: 'ok', event: raw };
  for (const k of ['facePasscode', 'overridePasscode', 'faceEmbedding'] as const) {
    if (raw[k] !== undefined) return { kind: 'bad', detail: 'A face clock-in carried a clear passcode or face vector; only a sealed one is accepted through the inbox.' };
  }
  if (typeof raw.faceCipher !== 'string') return { kind: 'bad', detail: 'A face clock-in through the inbox must carry its sealed secrets (faceCipher).' };
  const privateKey = deps.privateKey === undefined ? (env().FACE_SEAL_PRIVATE_KEY ?? null) : deps.privateKey;
  if (!privateKey) return { kind: 'defer', detail: 'The server has no key to open sealed face clock-ins yet; the event waits.' };
  if (typeof raw.clientPunchId !== 'string' || typeof raw.deviceId !== 'string' || typeof raw.occurredAt !== 'number') {
    return { kind: 'bad', detail: 'A sealed face clock-in lacks the identity its seal is bound to.' };
  }
  const opened = await openSealed(privateKey, { clientPunchId: raw.clientPunchId, deviceId: raw.deviceId, occurredAt: raw.occurredAt }, raw.faceCipher);
  if (!opened || typeof opened !== 'object' || Array.isArray(opened)) return { kind: 'bad', detail: 'The sealed secrets of this face clock-in did not open (wrong key, another punch, or damaged).' };
  const sealed = opened as Record<string, unknown>;
  // T-761 (1.5, replay): EVERY sealed blob carries the Employee ID, the punch's own id, its in/out intent and its device time. A blob missing any of the four is malformed, and the three
  // bound facts must each equal the OUTER event it arrived on, so a genuine blob cannot be re-filed under another event id, flipped from in to out, or moved to another time.
  // (The seal's own binding already covers id, device and time; the intent was never bound, and the plaintext check is what pins it.)
  if (typeof sealed.employeeId !== 'string' || sealed.employeeId === '' || sealed.sealedClientPunchId === undefined || sealed.sealedIntent === undefined || sealed.sealedOccurredAt === undefined) {
    return { kind: 'bad', detail: 'The sealed secrets of this face clock-in are incomplete (the Employee ID, or the id, in/out or time of the punch is missing), so nothing was recorded.' };
  }
  if (sealed.sealedClientPunchId !== raw.clientPunchId || sealed.sealedIntent !== raw.assertedIntent || sealed.sealedOccurredAt !== raw.occurredAt) {
    return { kind: 'bad', detail: 'The sealed secrets of this face clock-in belong to a different punch (id, in/out or time), so nothing was recorded.' };
  }
  const event: Record<string, unknown> = { ...raw };
  delete event.faceCipher;
  // The claimed ID travels ONLY inside the seal: a clear one on the document is not believed.
  delete event.employeeId;
  delete event.overrideEmployeeId;
  for (const k of FACE_SEALED_KEYS) {
    const v = (opened as Record<string, unknown>)[k];
    if (v !== undefined && v !== null) event[k] = v;
  }
  return { kind: 'ok', event };
}

// ---------------------------------------------------------------------------------------------------------------------
// "Who is this" - the online step before the camera opens
// ---------------------------------------------------------------------------------------------------------------------
export interface FaceBeginResult {
  /** A photo-free greeting: the first name, nothing more. */
  firstName: string;
  /**
   * The person's employment id, an opaque uuid the tablet's roster mirror already carries: it lets the tablet pick clock in or out and ask a slicer "working as".
   * ⛔ NOT the staff code (BOSS H1): that is the human-typed Employee ID and half of a credential at other doors, and a tablet token must not be able to turn a guessed passcode into one.
   */
  employmentId: string;
  /** False when this person has no enrolled face yet: the tablet says so and goes to the manager. */
  enrolled: boolean;
  challenge: { kind: FaceChallengeKind; nonce: string; seconds: number };
}

const firstNameOf = (display: string, first: string | null): string => (first ?? display.split(',').pop() ?? display).trim().split(/\s+/)[0] ?? display;

/**
 * Answers "who is this" for a provisioned terminal and hands out the one-step challenge. The caller (the route) has already proved the tablet's identity from its
 * Firebase token (deviceId + storeId); this re-checks the terminal row. A wrong passcode is the one throttled refusal sentence and records nothing; a right one that
 * belongs to nobody at this store reads the same.
 */
export async function beginFaceClock(input: { terminalId: string; storeId: string; employeeId: string; passcode: string }): Promise<FaceBeginResult> {
  // The org comes from the terminal's own row (the auth door), never from the request: a tablet that proved only its Firebase identity cannot name an organisation.
  const found = await resolveClockTerminal(null, { deviceId: input.terminalId, storeId: input.storeId });
  if (!found) throw refuse('beginFaceClock: terminal not live', 'This tablet is not set up for clocking. Ask your manager.');
  const orgId = found.orgId;
  return withOrgPrincipal(orgId, async (tx) => {
    const terminal = await clockTerminalsRepo.getTerminal(tx, input.terminalId);
    if (!terminal || terminal.revokedAt || terminal.storeId !== input.storeId) throw refuse('beginFaceClock: terminal not live', 'This tablet is not set up for clocking. Ask your manager.');
    const config = await attendanceConfigRepo.findForDay(tx, terminal.storeId, toShiftDay(new Date()));
    if (!config || !config.credentialFace) throw refuse('beginFaceClock: face off', 'Face clock-in is switched off for this store.');
    const { personId } = await verifyIdAndPin({ orgId, storeId: terminal.storeId, terminalId: terminal.id, employeeId: input.employeeId, passcode: input.passcode });
    const employment = await employmentRepo.findOpenEmployment(tx, personId, terminal.storeId);
    if (!employment) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
    const person = await personsRepo.getPersonById(tx, orgId, personId);
    const parts = await personsRepo.getNameParts(tx, orgId, personId);
    const live = await attendanceFaceRepo.listLiveMeta(tx, orgId, personId);
    const seconds = (await ruleValue(tx, orgId, 'attendance.face_challenge_seconds', toBusinessDate())).count();
    const kind = FACE_CHALLENGE_KINDS[randomInt(0, FACE_CHALLENGE_KINDS.length)] as FaceChallengeKind;
    return {
      firstName: firstNameOf(person?.displayName ?? '', parts?.firstName ?? null),
      employmentId: employment.id,
      enrolled: live.some((t) => t.source === 'enrolment'),
      challenge: { kind, nonce: issueFaceChallengeNonce({ orgId, terminalId: terminal.id, personId, passcode: input.passcode, kind, issuedAtMs: Date.now() }), seconds },
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The ingestor's face path
// ---------------------------------------------------------------------------------------------------------------------
export type FacePassOutcome =
  | { ok: true; personId: string; employmentId: string; overrideApproverId: string | null }
  /**
   * `retry`: the refusal was a throttle PAUSE, not a wrong code: the event must stay unprocessed and be tried again after the cooldown (M6).
   * `ceiling` (T-761): the claimed ID's daily ceiling is reached, nothing was checked (quarantine it unevaluated, never retry). `pinWrong`: the ID + PIN did not match; `claimedId` is the typed ID.
   * `sentence`: what an ONLINE person is told when it is not the plain wrong-passcode sentence. `wait` (T-761 C3): the claimed ID is inside its short wait after a wrong try; it is a throttle, so a relayed event is
   * deferred and retried (never quarantined as a wrong PIN) and an ONLINE person is simply told to wait. `triesLeft` and `waitSeconds` are the server's numbers for a screen.
   */
  | { ok: false; detail: string; retry?: boolean; wait?: true; ceiling?: true; pinWrong?: true; claimedId?: string; sentence?: string; triesLeft?: number; waitSeconds?: number };

/** T-761 (1.6b): the manager's item when one claimed ID reaches its daily ceiling. */
export const pinCeilingDetail = (n: string): string => `Many wrong PINs for ID ${n} today. Nothing was checked after that. A manager can clear it on that person's staff page.`;
export const pinCeilingClientId = (storeId: string, n: string): string => `pinday-${storeId}-${n}-${toBusinessDate()}`;

/**
 * Raises ONE item per claimed ID per day for the manager (the row is keyed on the ID and the business date, so the second, third... hit only bumps its "seen" count). It reuses the
 * lane's quarantine list (the screen managers already read), under reason `unknown_credential`: no migration, no new screen. Its own transaction, so it survives the refusal that raised it.
 */
export async function raisePinCeilingItem(input: { orgId: string; storeId: string; employeeId: string }): Promise<void> {
  const n = String(Number(input.employeeId));
  await withOrgPrincipal(input.orgId, (tx) =>
    inboxQuarantineRepo.upsertQuarantine(tx, {
      orgId: input.orgId,
      storeId: input.storeId,
      clientPunchId: pinCeilingClientId(input.storeId, n),
      deviceId: null,
      rawEvent: { kind: 'pin_ceiling', employeeId: n, businessDate: toBusinessDate() },
      reasonCode: 'unknown_credential',
      reasonDetail: pinCeilingDetail(n),
    }),
  );
}

/**
 * T-761 (C2): runs a till sign-in and, when it refuses because the claimed ID reached its daily ceiling, raises the SAME manager item the clock raises (one per ID per store per business
 * day, "seen N times" on repeats) in its own transaction before the refusal goes on. packages/auth only reports the fact (`TillIdCeilingError`); the item is the domain's.
 */
export async function raiseItemOnTillCeiling<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof TillIdCeilingError) await raisePinCeilingItem({ orgId: err.orgId, storeId: err.storeId, employeeId: err.number });
    throw err;
  }
}

/** The ID + PIN door, with the ceiling turned into the manager's item (once) before the refusal goes on. */
async function verifyIdAndPin(input: { orgId: string; storeId: string; terminalId: string; employeeId: string; passcode: string }): Promise<{ personId: string }> {
  try {
    return await verifyClockPasscode(null, input);
  } catch (err) {
    if (err instanceof ClockIdCeilingError) await raisePinCeilingItem({ orgId: input.orgId, storeId: input.storeId, employeeId: input.employeeId });
    throw err;
  }
}

/**
 * Who is punching, from the passcode(s) on the event. The staff passcode must belong to someone with an open employment at the terminal's store; an override's
 * manager passcode must belong to somebody else who holds `manage_attendance` here. Both go through the throttled door. Never throws for a refusal: a wrong
 * passcode is `{ ok: false }` and the ingestor quarantines (and records nothing).
 */
export async function resolveFacePasscodes(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    terminalId: string;
    passcode: string;
    overridePasscode: string | null;
    /** T-761: the claimed Employee ID. Required on every path (online and relay): without one nothing is checked and nothing is recorded. */
    employeeId?: string | null;
    overrideEmployeeId?: string | null;
  },
): Promise<FacePassOutcome> {
  const claimed = input.employeeId ?? null;
  // Every event must carry the ID, on both paths: a PIN alone finds nobody.
  if (claimed === null) return { ok: false, detail: 'The Employee ID is missing from this clock-in, so nothing was recorded.', sentence: CLOCK_PASSCODE_REFUSED };
  if (input.overridePasscode !== null && (input.overrideEmployeeId ?? null) === null) {
    return { ok: false, detail: 'The manager Employee ID is missing from this override, so nothing was recorded.', sentence: CLOCK_PASSCODE_REFUSED };
  }
  const check = (passcode: string, employeeId: string) => verifyIdAndPin({ orgId: input.orgId, storeId: input.storeId, terminalId: input.terminalId, employeeId, passcode });
  let personId: string;
  try {
    personId = (await check(input.passcode, claimed)).personId;
  } catch (err) {
    if (err instanceof ClockIdCeilingError) return { ok: false, ceiling: true, claimedId: claimed, detail: pinCeilingDetail(err.number), sentence: CLOCK_ID_PAUSED };
    if (err instanceof IdWaitError) return { ok: false, retry: true, wait: true, detail: 'This Employee ID just had a wrong try; this clock-in will be tried again after a few seconds.', sentence: err.message, ...(err.waitSeconds !== undefined ? { waitSeconds: err.waitSeconds } : {}) };
    if (err instanceof AuthenticationError && err.throttled) return { ok: false, retry: true, detail: 'The passcode pad is paused after too many wrong passcodes; this clock-in will be tried again after the pause.', sentence: err.message };
    if (err instanceof AuthenticationError) return { ok: false, pinWrong: true, claimedId: claimed, detail: 'The passcode on this clock-in is wrong, so nothing was recorded.', sentence: err.message, ...(err.triesLeft !== undefined ? { triesLeft: err.triesLeft } : {}), ...(err.waitSeconds !== undefined ? { waitSeconds: err.waitSeconds } : {}) };
    throw err;
  }
  const employment = await employmentRepo.findOpenEmployment(tx, personId, input.storeId);
  if (!employment) return { ok: false, detail: 'That passcode belongs to nobody with an open job at this store, so nothing was recorded.' };
  if (input.overridePasscode === null) return { ok: true, personId, employmentId: employment.id, overrideApproverId: null };

  let managerId: string;
  try {
    managerId = (await check(input.overridePasscode, input.overrideEmployeeId!)).personId;
  } catch (err) {
    if (err instanceof ClockIdCeilingError) return { ok: false, ceiling: true, detail: pinCeilingDetail(err.number), sentence: CLOCK_ID_PAUSED };
    if (err instanceof IdWaitError) return { ok: false, retry: true, wait: true, detail: 'The manager Employee ID just had a wrong try; this clock-in will be tried again after a few seconds.', sentence: err.message };
    if (err instanceof AuthenticationError && err.throttled) return { ok: false, retry: true, detail: 'The passcode pad is paused after too many wrong passcodes; this clock-in will be tried again after the pause.', sentence: err.message };
    if (err instanceof AuthenticationError) return { ok: false, detail: 'The manager passcode on this override was not accepted, so nothing was recorded.' };
    throw err;
  }
  if (managerId === personId) return { ok: false, detail: 'A person cannot approve their own clock-in, so nothing was recorded.' };
  try {
    await authorize(tx, { orgId: input.orgId, personId: managerId }, 'manage_attendance', { storeId: input.storeId });
  } catch (err) {
    if (err instanceof AuthorizationError) return { ok: false, detail: 'That passcode does not belong to someone who may approve clock-ins here, so nothing was recorded.' };
    throw err;
  }
  return { ok: true, personId, employmentId: employment.id, overrideApproverId: managerId };
}

export interface FacePunchRecordInput {
  orgId: string;
  storeId: string;
  terminalId: string;
  clientPunchId: string;
  punchId: string;
  personId: string;
  shiftDay: string;
  overrideApproverId: string | null;
  /** The OPENED event: the secrets are in it, in memory only. */
  event: Record<string, unknown>;
  /** How it arrived. Only 'online' can earn 'matched': an offline (relayed) punch is always checked by a manager. */
  via: FaceVia;
  /** The server clock, injected for the tests. */
  nowMs?: number;
}

export interface FacePunchRecordResult {
  verdict: FaceVerdictResult['verdict'] | 'override';
  nonceSource: FaceNonceSource | null;
  photo: 'stored' | 'none' | 'rejected';
  autoTemplateAdded: boolean;
  /** Why a would-be 'matched' was held for a manager, for the log and the tests (never sent to a device). */
  heldBecause: 'no_consent' | 'no_server_challenge' | null;
}

/** Slack on top of `attendance.face_challenge_seconds` for the round trip and the person looking at the result: a server nonce older than (seconds + this) is stale. */
export const FACE_NONCE_SLACK_SECONDS = 30;

/** The nonce is a bearer token: the table keeps only its digest. */
export const faceNonceDigest = (nonce: string): string => createHash('sha256').update(nonce).digest('hex');

/**
 * After `recordPunch`: match, store the verdict row, attach the photo, maybe roll an auto template. Called once per NEW punch (a replay never reaches it).
 * Every step that can fail for a reason other than a bug (no photo, a bad photo) degrades to "no photo" and says so in the log: the punch is already recorded.
 *
 * The order of the gates matters and is the S4 contract:
 *  1. CONSENT (M7): no live consent -> verdict 'flagged', NO embedding stored, NO photo kept (the intake object is removed). The punch itself stands.
 *  2. OVERRIDE: a manager's own passcode; verdict 'override', no embedding needed.
 *  3. MATCH: `verifyFacePunch`.
 *  4. SERVER NONCE (H2): a would-be 'matched' needs a nonce this server signed for this terminal + person + passcode, fresh, claimed for the first time, and the punch must have arrived
 *     ONLINE. Anything else -> 'flagged' ('no_server_challenge'). A nonce that verifies is claimed even when the punch is held, so a replay can never claim it later.
 */
/**
 * T-659 S4 fix pass (M-rollback): the punch photo is COPIED to its canonical path inside the transaction, but the intake object is only deleted AFTER the transaction commits. The caller (the
 * relay, the online route) owns the ledger: `commit()` once its transaction has committed (intake copies go), `abandon()` if it failed (the canonical copies go, best effort, intake stays so
 * the next attempt finds the photo). A savepoint that rolls back inside `ingestEvents` abandons just its own entries. Logs name the clientPunchId and a reason only, never a path.
 */
export interface PhotoLedger {
  /** Position to hand back to `abandonFrom` if the work since rolls back. */
  mark(): number;
  record(entry: { storage: StorageDriver; canonical: string; intake: string; clientPunchId: string }): void;
  /** Delete the canonical copies recorded since `mark`; the intake objects stay. */
  abandonFrom(mark: number): Promise<void>;
  /** The transaction committed: delete the intake copies. */
  commit(): Promise<void>;
  /** The transaction failed: delete every canonical copy still recorded. */
  abandon(): Promise<void>;
}

export function createPhotoLedger(): PhotoLedger {
  let entries: { storage: StorageDriver; canonical: string; intake: string; clientPunchId: string }[] = [];
  return {
    mark: () => entries.length,
    record: (e) => {
      entries.push(e);
    },
    async abandonFrom(mark) {
      const dropped = entries.splice(mark);
      for (const e of dropped) {
        await e.storage.remove(e.canonical).catch((err) => logger.warn({ clientPunchId: e.clientPunchId, why: 'canonical_cleanup_failed', err: String(err).slice(0, 80) }, 'face punch: could not remove the orphan photo copy'));
      }
    },
    async commit() {
      const done = entries;
      entries = [];
      for (const e of done) await e.storage.remove(e.intake).catch(() => undefined);
    },
    async abandon() {
      await this.abandonFrom(0);
    },
  };
}

export async function recordFacePunchOutcome(tx: Tx, input: FacePunchRecordInput, deps: { storage?: StorageDriver; photoLedger?: PhotoLedger } = {}): Promise<FacePunchRecordResult> {
  const e = input.event;
  const storage = deps.storage ?? resolveStorageDriver();
  const nowMs = input.nowMs ?? Date.now();
  const consented = await attendanceFaceRepo.hasLiveConsent(tx, input.orgId, input.personId);
  const embedding = consented && Array.isArray(e.faceEmbedding) ? (e.faceEmbedding as number[]) : null;
  const quality = typeof e.faceQuality === 'number' ? e.faceQuality : 0;
  const kind = FACE_CHALLENGE_KINDS.includes(e.challengeKind as FaceChallengeKind) ? (e.challengeKind as FaceChallengeKind) : null;
  const nonceText = typeof e.challengeNonce === 'string' ? e.challengeNonce : null;

  // Is the nonce this server's own, for this very person and passcode, for the kind the tablet says it performed? (Signature only; fresh + unused are decided below.)
  const subject: FaceNonceSubject | null = typeof e.facePasscode === 'string' ? { orgId: input.orgId, terminalId: input.terminalId, personId: input.personId, passcode: e.facePasscode } : null;
  const vouched = nonceText && subject ? readFaceChallengeNonce(subject, nonceText) : null;
  const signedForThisKind = Boolean(vouched && vouched.kind === kind);
  let nonceSource: FaceNonceSource | null = nonceText ? 'terminal' : null;
  let nonceEarned = false;
  if (nonceText && signedForThisKind && vouched) {
    const seconds = (await ruleValue(tx, input.orgId, 'attendance.face_challenge_seconds', input.shiftDay)).count();
    const ageMs = nowMs - vouched.issuedAtMs;
    const fresh = ageMs >= -5_000 && ageMs <= (seconds + FACE_NONCE_SLACK_SECONDS) * 1000;
    // Claim it (burns it) whenever the signature is genuine, so a replay can never use it later; it EARNS 'server' only when it was fresh, first-use and the punch is online.
    const first = await attendanceFaceRepo.claimNonce(tx, { orgId: input.orgId, terminalId: input.terminalId, nonceDigest: faceNonceDigest(nonceText) });
    if (first && fresh && input.via === 'online') {
      nonceEarned = true;
      nonceSource = 'server';
    }
  }

  let verdict: FaceVerdictResult | FaceOverrideVerdict;
  let heldBecause: FacePunchRecordResult['heldBecause'] = null;
  if (input.overrideApproverId) {
    verdict = { verdict: 'override', bestScore: null, matchedTemplateId: null, reason: 'manager_override' };
  } else if (!consented) {
    verdict = { verdict: 'flagged', bestScore: null, matchedTemplateId: null, threshold: 0, reason: 'no_consent' };
    heldBecause = 'no_consent';
  } else {
    verdict = await verifyFacePunch(tx, { orgId: input.orgId, personId: input.personId, embedding, onDate: input.shiftDay });
    // A face with no earned server challenge was not liveness-checked here: never 'matched', always in front of a manager.
    if (verdict.verdict === 'matched' && !(kind !== null && nonceEarned)) {
      verdict = { verdict: 'flagged', bestScore: verdict.bestScore, matchedTemplateId: verdict.matchedTemplateId, threshold: verdict.threshold, reason: 'no_server_challenge' };
      heldBecause = 'no_server_challenge';
    }
  }

  const { id: punchFaceId } = await recordPunchFace(tx, {
    orgId: input.orgId,
    storeId: input.storeId,
    personId: input.personId,
    punchId: input.punchId,
    punchDate: input.shiftDay,
    embedding,
    verdict,
    facts: {
      challengeKind: kind,
      challengeNonce: nonceText ? nonceText.slice(0, 200) : null,
      nonceSource,
      challengeStartedAt: typeof e.challengeStartedAt === 'number' ? new Date(e.challengeStartedAt) : null,
      challengeCompletedAt: typeof e.challengeCompletedAt === 'number' ? new Date(e.challengeCompletedAt) : null,
      overrideApproverId: input.overrideApproverId,
    },
  });

  let photo: FacePunchRecordResult['photo'] = 'none';
  if (e.hasPhoto === true) {
    if (!consented) {
      // M7: no consent, no picture kept. Take the intake object away so it does not wait for the lifecycle rule.
      await storage.remove(punchPhotoIntakePath(input.terminalId, input.clientPunchId)).catch(() => undefined);
    } else {
      photo = await attachPhoto(tx, input, punchFaceId, storage, deps.photoLedger);
    }
  }

  let autoTemplateAdded = false;
  if (verdict.verdict === 'matched' && embedding && kind !== null) {
    autoTemplateAdded = await rollAutoTemplate(tx, { orgId: input.orgId, personId: input.personId, embedding, quality, verdict });
  }
  return { verdict: verdict.verdict, nonceSource, photo, autoTemplateAdded, heldBecause };
}

async function attachPhoto(tx: Tx, input: FacePunchRecordInput, punchFaceId: string, storage: StorageDriver, ledger?: PhotoLedger): Promise<'stored' | 'none' | 'rejected'> {
  const path = punchPhotoPath(input.orgId, input.terminalId, input.clientPunchId);
  const intake = punchPhotoIntakePath(input.terminalId, input.clientPunchId);
  let bytes: Uint8Array;
  let fromIntake = true;
  try {
    bytes = await storage.get(intake).catch(async (err) => {
      // A retry after a partly finished ingest: the intake copy is already moved, the canonical one is there.
      fromIntake = false;
      return storage.get(path).catch(() => {
        throw err;
      });
    });
  } catch (err) {
    // The tablet said it uploaded one and nothing is there (upload still on its way, or refused by the rules). The punch stands without a photo.
    logger.warn({ clientPunchId: input.clientPunchId, err: String(err).slice(0, 200) }, 'face punch: the photo is not in storage; recorded without it');
    return 'none';
  }
  // H2: a REAL JPEG, decoded here (header, canvas size, end-of-image, full pixel decode), within the size limit. A renamed file, a polyglot or a bomb is removed and never stored.
  const inspected = inspectPunchJpeg(bytes, { maxBytes: PURPOSE_LIMITS.punch_photo.maxBytes });
  if (!inspected.ok) {
    logger.warn({ clientPunchId: input.clientPunchId, size: bytes.length, why: inspected.why }, 'face punch: the photo is not a JPEG that decodes within the limits; removed');
    await storage.remove(intake).catch(() => undefined);
    return 'rejected';
  }
  // Move it: copy to the canonical path (server-only), and after the rows are written take the intake copy away.
  // Inside the transaction only COPY. With a ledger the intake object is deleted after the commit; without one (a caller that has not adopted it) the old immediate delete remains.
  if (fromIntake) await storage.put({ path, bytes, contentType: 'image/jpeg' });
  if (fromIntake && ledger) ledger.record({ storage, canonical: path, intake, clientPunchId: input.clientPunchId });
  const { id } = await filesRepo.insertFile(tx, {
    id: randomUUID(),
    orgId: input.orgId,
    storeId: input.storeId,
    purpose: 'punch_photo',
    storagePath: path,
    contentType: 'image/jpeg',
    byteSize: bytes.length,
    checksum: createHash('sha256').update(bytes).digest('hex'),
    uploadedBy: input.personId,
  });
  await filesRepo.linkFile(tx, input.orgId, id, punchFaceId);
  await attendanceFaceRepo.setPunchFacePhoto(tx, input.orgId, punchFaceId, id);
  if (fromIntake && !ledger) await storage.remove(intake).catch(() => undefined);
  return 'stored';
}

/** Used by tests and the guard: the rule keys this file reads, so a literal can never replace one. */
export const FACE_CLOCK_RULE_KEYS = ['attendance.face_challenge_seconds', 'attendance.face_match_threshold'] as const;
