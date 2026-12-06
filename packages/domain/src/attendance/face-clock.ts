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
 * A quarantined face event is stored WITHOUT the passcodes and the embedding (`redactFaceEvent`): a wrong passcode must not leave a real one, and a biometric must
 * not sit in the quarantine table. The cost is that Retry cannot heal a face event; the person punches again.
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import {
  AuthenticationError,
  AuthorizationError,
  CLOCK_PASSCODE_REFUSED,
  authorize,
  resolveClockTerminal,
  issueFaceChallengeNonce,
  readFaceChallengeNonce,
  verifyClockPasscode,
} from '@shareat/auth';
import { attendanceConfigRepo, attendanceFaceRepo, clockTerminalsRepo, employmentRepo, filesRepo, personsRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { FACE_CHALLENGE_KINDS, type FaceChallengeKind, type FaceNonceSource } from '@shareat/db/schema';
import { PURPOSE_LIMITS } from '../files/limits';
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
}

/** The fields an inbox document may carry that the ingestor scrubs after reading (the Firestore driver deletes these keys). */
export const FACE_SECRET_FIELDS = ['facePasscode', 'overridePasscode', 'faceEmbedding'] as const;

/** Why a face event is malformed, or null. Pure. The shared event checks (clientPunchId, terminal, intent) are the ingestor's. */
export function faceEventErrors(e: Record<string, unknown>): string | null {
  const problems: string[] = [];
  if (typeof e.facePasscode !== 'string' || !/^\d{6}$/.test(e.facePasscode)) problems.push('facePasscode is not six digits');
  if (e.overridePasscode !== undefined && e.overridePasscode !== null && (typeof e.overridePasscode !== 'string' || !/^\d{6}$/.test(e.overridePasscode))) {
    problems.push('overridePasscode is not six digits');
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

// ---------------------------------------------------------------------------------------------------------------------
// "Who is this" - the online step before the camera opens
// ---------------------------------------------------------------------------------------------------------------------
export interface FaceBeginResult {
  /** A photo-free greeting: the first name, nothing more. */
  firstName: string;
  /** The person's staff code, as it already appears on the roster the tablet mirrors: lets the tablet pick clock in or out and ask a slicer "working as". Not a secret. */
  staffCode: string | null;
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
export async function beginFaceClock(input: { terminalId: string; storeId: string; passcode: string }): Promise<FaceBeginResult> {
  // The org comes from the terminal's own row (the auth door), never from the request: a tablet that proved only its Firebase identity cannot name an organisation.
  const found = await resolveClockTerminal(null, { deviceId: input.terminalId, storeId: input.storeId });
  if (!found) throw refuse('beginFaceClock: terminal not live', 'This tablet is not set up for clocking. Ask your manager.');
  const orgId = found.orgId;
  return withOrgPrincipal(orgId, async (tx) => {
    const terminal = await clockTerminalsRepo.getTerminal(tx, input.terminalId);
    if (!terminal || terminal.revokedAt || terminal.storeId !== input.storeId) throw refuse('beginFaceClock: terminal not live', 'This tablet is not set up for clocking. Ask your manager.');
    const config = await attendanceConfigRepo.findForDay(tx, terminal.storeId, toShiftDay(new Date()));
    if (!config || !config.credentialFace) throw refuse('beginFaceClock: face off', 'Face clock-in is switched off for this store.');
    const { personId } = await verifyClockPasscode(null, { orgId, storeId: terminal.storeId, terminalId: terminal.id, passcode: input.passcode });
    const employment = await employmentRepo.findOpenEmployment(tx, personId, terminal.storeId);
    if (!employment) throw new AuthenticationError(CLOCK_PASSCODE_REFUSED);
    const person = await personsRepo.getPersonById(tx, orgId, personId);
    const parts = await personsRepo.getNameParts(tx, orgId, personId);
    const live = await attendanceFaceRepo.listLiveMeta(tx, orgId, personId);
    const seconds = (await ruleValue(tx, orgId, 'attendance.face_challenge_seconds', toBusinessDate())).count();
    const kind = FACE_CHALLENGE_KINDS[randomInt(0, FACE_CHALLENGE_KINDS.length)] as FaceChallengeKind;
    return {
      firstName: firstNameOf(person?.displayName ?? '', parts?.firstName ?? null),
      staffCode: employment.staffCode ?? null,
      enrolled: live.some((t) => t.source === 'enrolment'),
      challenge: { kind, nonce: issueFaceChallengeNonce({ orgId, terminalId: terminal.id, kind, issuedAtMs: Date.now() }), seconds },
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The ingestor's face path
// ---------------------------------------------------------------------------------------------------------------------
export type FacePassOutcome =
  | { ok: true; personId: string; employmentId: string; overrideApproverId: string | null }
  | { ok: false; detail: string };

/**
 * Who is punching, from the passcode(s) on the event. The staff passcode must belong to someone with an open employment at the terminal's store; an override's
 * manager passcode must belong to somebody else who holds `manage_attendance` here. Both go through the throttled door. Never throws for a refusal: a wrong
 * passcode is `{ ok: false }` and the ingestor quarantines (and records nothing).
 */
export async function resolveFacePasscodes(
  tx: Tx,
  input: { orgId: string; storeId: string; terminalId: string; passcode: string; overridePasscode: string | null },
): Promise<FacePassOutcome> {
  let personId: string;
  try {
    personId = (await verifyClockPasscode(null, { orgId: input.orgId, storeId: input.storeId, terminalId: input.terminalId, passcode: input.passcode })).personId;
  } catch (err) {
    if (err instanceof AuthenticationError) return { ok: false, detail: 'The passcode on this clock-in is wrong, so nothing was recorded.' };
    throw err;
  }
  const employment = await employmentRepo.findOpenEmployment(tx, personId, input.storeId);
  if (!employment) return { ok: false, detail: 'That passcode belongs to nobody with an open job at this store, so nothing was recorded.' };
  if (input.overridePasscode === null) return { ok: true, personId, employmentId: employment.id, overrideApproverId: null };

  let managerId: string;
  try {
    managerId = (await verifyClockPasscode(null, { orgId: input.orgId, storeId: input.storeId, terminalId: input.terminalId, passcode: input.overridePasscode })).personId;
  } catch (err) {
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
  event: Record<string, unknown>;
}

export interface FacePunchRecordResult {
  verdict: FaceVerdictResult['verdict'] | 'override';
  nonceSource: FaceNonceSource | null;
  photo: 'stored' | 'none' | 'rejected';
  autoTemplateAdded: boolean;
}

const jpegMagic = (b: Uint8Array): boolean => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/**
 * After `recordPunch`: match, store the verdict row, attach the photo, maybe roll an auto template. Called once per NEW punch (a replay never reaches it).
 * Every step that can fail for a reason other than a bug (no photo, a bad photo) degrades to "no photo" and says so in the log: the punch is already recorded.
 */
export async function recordFacePunchOutcome(tx: Tx, input: FacePunchRecordInput, deps: { storage?: StorageDriver } = {}): Promise<FacePunchRecordResult> {
  const e = input.event;
  const embedding = Array.isArray(e.faceEmbedding) ? (e.faceEmbedding as number[]) : null;
  const quality = typeof e.faceQuality === 'number' ? e.faceQuality : 0;
  const kind = FACE_CHALLENGE_KINDS.includes(e.challengeKind as FaceChallengeKind) ? (e.challengeKind as FaceChallengeKind) : null;
  const nonceText = typeof e.challengeNonce === 'string' ? e.challengeNonce : null;

  // A nonce is 'server' only when this server issued it, for this terminal, for the very kind the tablet says it performed.
  const vouched = nonceText ? readFaceChallengeNonce(input.orgId, input.terminalId, nonceText) : null;
  const nonceSource: FaceNonceSource | null = nonceText ? (vouched && vouched.kind === kind ? 'server' : 'terminal') : null;

  let verdict: FaceVerdictResult | FaceOverrideVerdict;
  if (input.overrideApproverId) {
    verdict = { verdict: 'override', bestScore: null, matchedTemplateId: null, reason: 'manager_override' };
  } else {
    verdict = await verifyFacePunch(tx, { orgId: input.orgId, personId: input.personId, embedding, onDate: input.shiftDay });
    // A face with no challenge on record was not liveness-checked: never 'matched', always in front of a manager.
    if (verdict.verdict === 'matched' && kind === null) {
      verdict = { verdict: 'flagged', bestScore: verdict.bestScore, matchedTemplateId: verdict.matchedTemplateId, threshold: verdict.threshold, reason: 'below_threshold' };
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
  if (e.hasPhoto === true) photo = await attachPhoto(tx, input, punchFaceId, deps.storage ?? resolveStorageDriver());

  let autoTemplateAdded = false;
  if (verdict.verdict === 'matched' && embedding && kind !== null) {
    autoTemplateAdded = await rollAutoTemplate(tx, { orgId: input.orgId, personId: input.personId, embedding, quality, verdict });
  }
  return { verdict: verdict.verdict, nonceSource, photo, autoTemplateAdded };
}

async function attachPhoto(tx: Tx, input: FacePunchRecordInput, punchFaceId: string, storage: StorageDriver): Promise<'stored' | 'none' | 'rejected'> {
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
  if (!jpegMagic(bytes) || bytes.length > PURPOSE_LIMITS.punch_photo.maxBytes) {
    logger.warn({ clientPunchId: input.clientPunchId, size: bytes.length }, 'face punch: the photo is not a JPEG within the size limit; removed');
    await storage.remove(intake).catch(() => undefined);
    return 'rejected';
  }
  // Move it: copy to the canonical path (server-only), and after the rows are written take the intake copy away.
  if (fromIntake) await storage.put({ path, bytes, contentType: 'image/jpeg' });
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
  if (fromIntake) await storage.remove(intake).catch(() => undefined);
  return 'stored';
}

/** Used by tests and the guard: the rule keys this file reads, so a literal can never replace one. */
export const FACE_CLOCK_RULE_KEYS = ['attendance.face_challenge_seconds', 'attendance.face_match_threshold'] as const;
