/**
 * Face clock-in, the server side: notice, consent, enrolment, revocation and the 1:1 match. T-659 S1. Spec: C:\shareat\659-spec.md.
 *
 * ## ⛔ What lives where
 * Bible s5.3 stands: a face template is never mirrored to a device. So the MATCH runs HERE. The tablet (S2) does the liveness challenge, takes the photo and
 * computes the selfie's embedding; `verifyFacePunch` compares it with the templates of the ONE person the passcode named. It is 1:1 by construction: the only
 * read that returns a vector (`attendanceFaceRepo.listLiveForMatch`) takes a person id, and there is no function here that searches across people.
 *
 * ## A mismatch FLAGS, it never blocks
 * `verifyFacePunch` returns a verdict; it does not throw on a low score and it does not decide whether the punch is recorded. The punch is recorded by S2's ingestor
 * whenever the passcode was right. 'flagged' puts it in front of a manager (S3).
 *
 * ## No hard-coded values
 * The threshold, the number of auto templates and the retention come from the business-rules door (`attendance.face_*`). Nothing in this file is a number a
 * business would tune. (EMBEDDING_DIM is the model's shape, not a policy; the enrolment shape - 3 captures, at most 5 live enrolment templates - is the spec's.)
 *
 * ## What the server does NOT judge
 * Image quality is the device's call (the face detector's confidence): the server stores the `quality` it was told, 0 to 1. What the server DOES check at
 * enrolment is that the captures are the same face as each other, by the same threshold, so two people's faces or a garbage frame cannot be enrolled as one person.
 */
import { decimal } from '@shareat/core/money';
import { ENROLMENT_CAPTURES_MAX, ENROLMENT_MIN_QUALITY } from './face-quality';
import { toBusinessDate, addDays, parseBusinessDate } from '@shareat/core/datetime';
import { AuthorizationError, authorize, verifySignerPin, type Actor } from '@shareat/auth';
import { attendanceFaceRepo, auditLogRepo, employmentRepo, type Tx } from '@shareat/db';
import { FACE_EMBEDDING_DIM, type FaceChallengeKind, type FaceNonceSource } from '@shareat/db/schema';
import { refuse } from '../shared/refusal';
import { ruleValue, loadRuleBook } from '../business-rules/rules';
import { RULE_ADMIN_CAPABILITY } from '../business-rules/registry';
import { EMBEDDING_DIM, cosineSimilarity, isValidEmbedding, scoreText } from './face-math';

// The leaf's copy of the model's size and the schema's copy are one number.
const _dimsAgree: typeof EMBEDDING_DIM extends typeof FACE_EMBEDDING_DIM ? true : never = true;
void _dimsAgree;

/** Enrolment takes at least this many captures (spec S1.3), and at most `ENROLMENT_CAPTURES_MAX` (S4: "3-5 captures"). */
export const ENROLMENT_CAPTURES = 3;
/** At most this many LIVE enrolment templates per person (spec S1.1). */
export const MAX_ENROLMENT_TEMPLATES = 5;

export interface FaceCapture {
  embedding: number[];
  /** 0 to 1: the detector's confidence for the frame, as the device judged it. */
  quality: number;
}

export interface FaceEnrolmentSummary {
  personId: string;
  enrolmentTemplates: number;
  autoTemplates: number;
  noticeVersion: number;
}

const FACE_RULE_KEYS = ['attendance.face_match_threshold', 'attendance.face_auto_templates', 'attendance.face_photo_retention_days'] as const;

/** The match threshold as a similarity in [0, 1] (the rule is a percent, exact in basis points). */
export async function faceMatchThreshold(tx: Tx, orgId: string, onDate: string = toBusinessDate()): Promise<number> {
  const v = await ruleValue(tx, orgId, 'attendance.face_match_threshold', onDate);
  return Number(v.basisPoints()) / 10_000;
}

/** The business date after which a face punch's photo and embedding are deleted (S3 purges). */
export async function facePurgeAfter(tx: Tx, orgId: string, punchDate: string): Promise<string> {
  const v = await ruleValue(tx, orgId, 'attendance.face_photo_retention_days', punchDate);
  return addDays(parseBusinessDate(punchDate), v.days());
}

// ---------------------------------------------------------------------------------------------------------------------
// The match
// ---------------------------------------------------------------------------------------------------------------------
export type FaceVerdictResult =
  | { verdict: 'matched'; bestScore: number; matchedTemplateId: string; threshold: number }
  | { verdict: 'flagged'; bestScore: number | null; matchedTemplateId: string | null; threshold: number; reason: 'below_threshold' | 'no_templates' | 'bad_embedding' | 'no_consent' | 'no_server_challenge' }
  | { verdict: 'no_face'; bestScore: null; matchedTemplateId: null; threshold: number; reason: 'no_embedding' };

/** T-659 S2: a manager typed their own passcode instead of a face (camera down, or the person objects to it). No score, no template. */
export interface FaceOverrideVerdict {
  verdict: 'override';
  bestScore: null;
  matchedTemplateId: null;
  reason: 'manager_override';
}

/**
 * 1:1 match of a selfie's embedding against the active templates (enrolment + auto) of the person the passcode named. Never throws on a low score.
 *  - no embedding at all (the device saw no face)      -> 'no_face'
 *  - a malformed vector (wrong length, NaN, all zeros)  -> 'flagged' (a broken device must not block a clock-in, and a manager should see it)
 *  - the person has no live template                    -> 'flagged' ('no_templates'), score null
 *  - best cosine similarity >= threshold                -> 'matched', else 'flagged'
 *
 * ⛔ INGESTOR-ONLY (S2 rule): the score and the match verdict are never returned through a server action or any response a device or browser can read. A caller
 * that can read the score can probe the match with forged embeddings. S2's ingestor calls this inside the sync transaction and shows the person only a sentence.
 */
export async function verifyFacePunch(
  tx: Tx,
  input: { orgId: string; personId: string; embedding: number[] | null | undefined; onDate?: string },
): Promise<FaceVerdictResult> {
  const threshold = await faceMatchThreshold(tx, input.orgId, input.onDate);
  if (input.embedding === null || input.embedding === undefined) {
    return { verdict: 'no_face', bestScore: null, matchedTemplateId: null, threshold, reason: 'no_embedding' };
  }
  if (!isValidEmbedding(input.embedding)) {
    return { verdict: 'flagged', bestScore: null, matchedTemplateId: null, threshold, reason: 'bad_embedding' };
  }
  const candidates = await attendanceFaceRepo.listLiveForMatch(tx, input.orgId, input.personId);
  let best: { id: string; score: number; enrolment: boolean } | null = null;
  for (const c of candidates) {
    if (!isValidEmbedding(c.embedding)) continue;
    const score = cosineSimilarity(input.embedding, c.embedding);
    const enrolment = c.source === 'enrolment';
    // On an exact tie the enrolment template is the match (an auto copy of it must not displace it).
    if (best === null || score > best.score || (score === best.score && enrolment && !best.enrolment)) best = { id: c.id, score, enrolment };
  }
  if (best === null) return { verdict: 'flagged', bestScore: null, matchedTemplateId: null, threshold, reason: 'no_templates' };
  if (best.score >= threshold) return { verdict: 'matched', bestScore: best.score, matchedTemplateId: best.id, threshold };
  return { verdict: 'flagged', bestScore: best.score, matchedTemplateId: best.id, threshold, reason: 'below_threshold' };
}

/**
 * After a 'matched' punch: may it add itself as a rolling 'auto' template? Only when the match was real, the BEST match was an enrolment template (never an auto one: no chains), the score cleared the threshold by
 * `attendance.face_auto_template_margin`, and the frame was at least as good as the WORST of the person's enrolment captures (the person's own enrolment is the bar). Keeps at most `attendance.face_auto_templates` autos, the oldest
 * revoked (and wiped) as a new one arrives. 0 turns the feature off. Returns whether a template was added.
 *
 * ⛔ INGESTOR-ONLY (S2 rule): never call this from a server action, and never return the score it was given. It returns only a boolean.
 */
export async function rollAutoTemplate(
  tx: Tx,
  input: { orgId: string; personId: string; embedding: number[]; quality: number; verdict: FaceVerdictResult },
): Promise<boolean> {
  if (input.verdict.verdict !== 'matched' || !isValidEmbedding(input.embedding) || !(input.quality >= 0 && input.quality <= 1)) return false;
  const rules = await loadRuleBook(tx, input.orgId, ['attendance.face_auto_templates', 'attendance.face_auto_template_margin']);
  const cap = rules.valueOn('attendance.face_auto_templates', toBusinessDate()).count();
  if (cap === 0) return false;
  // The score must clear the match threshold by the margin rule: a selfie that only just matched is not good enough to become a reference.
  const margin = Number(rules.valueOn('attendance.face_auto_template_margin', toBusinessDate()).basisPoints()) / 10_000;
  if (input.verdict.bestScore === null || input.verdict.bestScore < input.verdict.threshold + margin) return false;
  await attendanceFaceRepo.lockPerson(tx, input.personId);
  const live = await attendanceFaceRepo.listLiveMeta(tx, input.orgId, input.personId);
  const enrolments = live.filter((t) => t.source === 'enrolment');
  if (enrolments.length === 0) return false;
  // Never chain: the best match must have been an ENROLMENT template, not an auto one, or the reference could drift one look-alike at a time.
  if (!enrolments.some((t) => t.id === input.verdict.matchedTemplateId)) return false;
  const bar = Math.min(...enrolments.map((t) => Number(t.quality)));
  if (input.quality < bar) return false;
  const consentId = await anyConsentId(tx, input.orgId, input.personId);
  if (!consentId) return false;
  await attendanceFaceRepo.insertTemplate(tx, {
    orgId: input.orgId,
    personId: input.personId,
    consentId,
    source: 'auto',
    quality: decimal(input.quality.toFixed(4), '5,4'),
    embedding: input.embedding,
    createdBy: null,
  });
  const autos = (await attendanceFaceRepo.listLiveMeta(tx, input.orgId, input.personId)).filter((t) => t.source === 'auto');
  for (const old of autos.slice(0, Math.max(0, autos.length - cap))) {
    await attendanceFaceRepo.revokeTemplate(tx, { orgId: input.orgId, id: old.id, by: null, reason: 'Rolled off: a newer reference was added.' });
  }
  return true;
}

/** The consent every live template of this person hangs on (the one they gave for the notice that was current at enrolment). */
async function anyConsentId(tx: Tx, orgId: string, personId: string): Promise<string | null> {
  const notice = await attendanceFaceRepo.latestNotice(tx, orgId);
  if (!notice) return null;
  const consent = await attendanceFaceRepo.findConsent(tx, orgId, personId, notice.id);
  return consent?.id ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Notice and consent
// ---------------------------------------------------------------------------------------------------------------------
/** An admin writes a NEW version of the privacy notice. Nothing is edited: earlier consents keep pointing at the text they acknowledged. */
export async function publishFaceNotice(tx: Tx, actor: Actor, input: { body: string }): Promise<{ version: number }> {
  await authorize(tx, actor, RULE_ADMIN_CAPABILITY, {});
  const body = input.body.trim();
  if (body.length === 0 || body.length > 8000) throw refuse('face notice: body length', 'The notice must be between 1 and 8,000 characters.');
  const latest = await attendanceFaceRepo.latestNotice(tx, actor.orgId);
  const version = (latest?.version ?? 0) + 1;
  const row = await attendanceFaceRepo.insertNotice(tx, { orgId: actor.orgId, version, body, createdBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'attendance.face_notice_published',
    storeId: null,
    entityId: row.id,
    before: latest ? { version: latest.version } : null,
    after: { version },
    source: 'web',
  });
  return { version };
}

export async function currentFaceNotice(tx: Tx, orgId: string): Promise<{ id: string; version: number; body: string } | null> {
  const n = await attendanceFaceRepo.latestNotice(tx, orgId);
  return n ? { id: n.id, version: n.version, body: n.body } : null;
}

/**
 * Loads the employment, authorizes manage_attendance at ITS store, THEN says whether it ended. An unknown employment id gets the same refusal as an
 * unauthorised caller, so "not found" and "ended" are not visible to someone who may not manage that store.
 */
async function openEmployment(tx: Tx, actor: Actor, employmentId: string) {
  const employment = await employmentRepo.getEmployment(tx, employmentId);
  if (!employment) throw new AuthorizationError('face: unknown employment', 'manage_attendance');
  await authorize(tx, actor, 'manage_attendance', { storeId: employment.storeId });
  if (employment.endedOn !== null) throw refuse('face: employment ended', 'That employment has ended, so a face cannot be enrolled for it.');
  return employment;
}

/**
 * The staff member acknowledges the CURRENT notice with THEIR OWN passcode (the manager typed nothing but is at the keyboard: the passcode is the staff member's,
 * so the stamp is theirs, not the manager's click. v1's auto-stamp was review finding L1). Idempotent for the same notice version.
 * The wrong passcode (or somebody else's) is the one refusal sentence of `verifySignerPin`, throttled on the manager's bucket like every other PIN door.
 */
export async function acknowledgeFaceNotice(tx: Tx, actor: Actor, input: { employmentId: string; passcode: string }): Promise<{ consentId: string; noticeVersion: number }> {
  const employment = await openEmployment(tx, actor, input.employmentId);
  const notice = await attendanceFaceRepo.latestNotice(tx, employment.orgId);
  if (!notice) throw refuse('face: no notice', 'There is no privacy notice yet. Ask an administrator to publish one.');
  const existing = await attendanceFaceRepo.findConsent(tx, employment.orgId, employment.personId, notice.id);
  // The passcode is checked even when a consent exists, so the idempotent path is not a free oracle for "has this person consented".
  await verifySignerPin(tx, {
    orgId: employment.orgId,
    actorPersonId: actor.personId,
    expectedPersonId: employment.personId,
    acceptedStaffCodes: [],
    employeeId: '',
    pin: input.passcode,
  });
  if (existing) return { consentId: existing.id, noticeVersion: notice.version };
  const row = await attendanceFaceRepo.insertConsent(tx, {
    orgId: employment.orgId,
    personId: employment.personId,
    noticeId: notice.id,
    storeId: employment.storeId,
    recordedBy: actor.personId,
  });
  await auditLogRepo.append(tx, employment.orgId, {
    actorPersonId: employment.personId,
    action: 'face.consent_given',
    storeId: employment.storeId,
    entityId: employment.personId,
    before: null,
    after: { noticeId: notice.id, noticeVersion: notice.version },
    source: 'web',
  });
  return { consentId: row.id, noticeVersion: notice.version };
}

// ---------------------------------------------------------------------------------------------------------------------
// Enrolment and revocation
// ---------------------------------------------------------------------------------------------------------------------
/**
 * Enrol a face: exactly `ENROLMENT_CAPTURES` captures, after the person acknowledged the current notice. Re-enrolling replaces: the earlier enrolment templates are
 * revoked (and wiped) first, so at most `MAX_ENROLMENT_TEMPLATES` are ever live. The captures must be the same face as each other (cosine >= the match threshold
 * pairwise): the enrolment is refused whole otherwise, so one bad frame never half-enrols a person. Audited `attendance.face_enrolled`.
 */
export async function enrolFace(tx: Tx, actor: Actor, input: { employmentId: string; captures: readonly FaceCapture[] }): Promise<FaceEnrolmentSummary> {
  const employment = await openEmployment(tx, actor, input.employmentId);
  if (input.captures.length < ENROLMENT_CAPTURES || input.captures.length > ENROLMENT_CAPTURES_MAX) {
    throw refuse('face enrolment: capture count', `A face enrolment needs ${ENROLMENT_CAPTURES} to ${ENROLMENT_CAPTURES_MAX} captures.`);
  }
  for (const c of input.captures) {
    if (!isValidEmbedding(c.embedding)) throw refuse('face enrolment: bad embedding', 'One of the captures could not be read. Take the pictures again.');
    if (!(typeof c.quality === 'number' && c.quality >= 0 && c.quality <= 1)) throw refuse('face enrolment: bad quality', 'One of the captures has no quality score. Take the pictures again.');
    // S4: the quality check. A frame the detector was not sure about is not a template to match every morning for years.
    if (c.quality < ENROLMENT_MIN_QUALITY) throw refuse('face enrolment: low quality', 'One of the pictures was not clear enough. Move into better light, face the camera, and take them again.');
  }
  const notice = await attendanceFaceRepo.latestNotice(tx, employment.orgId);
  const consent = notice ? await attendanceFaceRepo.findConsent(tx, employment.orgId, employment.personId, notice.id) : undefined;
  if (!notice || !consent) {
    throw refuse('face enrolment: no consent', 'This person has not yet acknowledged the current privacy notice with their own passcode.');
  }
  const threshold = await faceMatchThreshold(tx, employment.orgId);
  for (let i = 0; i < input.captures.length; i++) {
    for (let j = i + 1; j < input.captures.length; j++) {
      if (cosineSimilarity((input.captures[i] as FaceCapture).embedding, (input.captures[j] as FaceCapture).embedding) < threshold) {
        throw refuse('face enrolment: captures disagree', 'The pictures do not look like the same person. Take all three again, one person only.');
      }
    }
  }

  await attendanceFaceRepo.lockPerson(tx, employment.personId);
  for (const t of await attendanceFaceRepo.listLiveMeta(tx, employment.orgId, employment.personId)) {
    if (t.source === 'enrolment') {
      await attendanceFaceRepo.revokeTemplate(tx, { orgId: employment.orgId, id: t.id, by: actor.personId, reason: 'Superseded by a re-enrolment.' });
    }
  }
  for (const c of input.captures) {
    await attendanceFaceRepo.insertTemplate(tx, {
      orgId: employment.orgId,
      personId: employment.personId,
      consentId: consent.id,
      source: 'enrolment',
      quality: decimal(c.quality.toFixed(4), '5,4'),
      embedding: c.embedding,
      createdBy: actor.personId,
    });
  }
  const live = await attendanceFaceRepo.listLiveMeta(tx, employment.orgId, employment.personId);
  const enrolmentTemplates = live.filter((t) => t.source === 'enrolment').length;
  if (enrolmentTemplates > MAX_ENROLMENT_TEMPLATES) throw refuse('face enrolment: too many', `At most ${MAX_ENROLMENT_TEMPLATES} enrolment faces per person.`);
  await auditLogRepo.append(tx, employment.orgId, {
    actorPersonId: actor.personId,
    action: 'attendance.face_enrolled',
    storeId: employment.storeId,
    entityId: employment.personId,
    before: null,
    after: { employmentId: employment.id, templates: input.captures.length, noticeVersion: notice.version },
    source: 'web',
  });
  return { personId: employment.personId, enrolmentTemplates, autoTemplates: live.filter((t) => t.source === 'auto').length, noticeVersion: notice.version };
}

/** Revoke every live face of a person (an objector, a leaver, a bad enrolment). The template vectors AND the punch-face embeddings/photo links are wiped, the consent is revoked; a reason is required. Audited `attendance.face_revoked`. */
export async function revokeFace(tx: Tx, actor: Actor, input: { employmentId: string; reason: string }): Promise<{ revoked: number }> {
  // An ended employment may still be revoked: a leaver's face is exactly what must go.
  const employment = await employmentRepo.getEmployment(tx, input.employmentId);
  if (!employment) throw new AuthorizationError('face: unknown employment', 'manage_attendance');
  await authorize(tx, actor, 'manage_attendance', { storeId: employment.storeId });
  const reason = input.reason.trim();
  if (!reason) throw refuse('face revoke: no reason', 'Revoking a face needs a reason.');
  await attendanceFaceRepo.lockPerson(tx, employment.personId);
  let revoked = 0;
  for (const t of await attendanceFaceRepo.listLiveMeta(tx, employment.orgId, employment.personId)) {
    if (await attendanceFaceRepo.revokeTemplate(tx, { orgId: employment.orgId, id: t.id, by: actor.personId, reason })) revoked++;
  }
  // The punch-face rows keep the punch but lose the biometric (embedding) and the photo link, and the consent is revoked: re-enrolment needs a fresh
  // acknowledgement with the staff member's OWN passcode.
  const punchFacesWiped = await attendanceFaceRepo.wipePunchFacesOfPerson(tx, employment.orgId, employment.personId);
  const consentsRevoked = await attendanceFaceRepo.revokeConsents(tx, employment.orgId, employment.personId);
  if (revoked > 0 || punchFacesWiped > 0 || consentsRevoked > 0) {
    await auditLogRepo.append(tx, employment.orgId, {
      actorPersonId: actor.personId,
      action: 'attendance.face_revoked',
      storeId: employment.storeId,
      entityId: employment.personId,
      before: { templates: revoked, punchFaces: punchFacesWiped, consents: consentsRevoked },
      after: { employmentId: employment.id, reason: reason.slice(0, 200) },
      source: 'web',
    });
  }
  return { revoked };
}

/** What a manager sees: enrolled or not, how many, which notice. ⛔ Never a vector. */
export async function faceStatus(tx: Tx, actor: Actor, employmentId: string): Promise<{ enrolled: boolean; enrolmentTemplates: number; autoTemplates: number; acknowledgedCurrentNotice: boolean }> {
  const employment = await employmentRepo.getEmployment(tx, employmentId);
  if (!employment) throw new AuthorizationError('face: unknown employment', 'manage_attendance');
  await authorize(tx, actor, 'manage_attendance', { storeId: employment.storeId });
  const live = await attendanceFaceRepo.listLiveMeta(tx, employment.orgId, employment.personId);
  const notice = await attendanceFaceRepo.latestNotice(tx, employment.orgId);
  const consent = notice ? await attendanceFaceRepo.findConsent(tx, employment.orgId, employment.personId, notice.id) : undefined;
  const enrolmentTemplates = live.filter((t) => t.source === 'enrolment').length;
  return { enrolled: enrolmentTemplates > 0, enrolmentTemplates, autoTemplates: live.length - enrolmentTemplates, acknowledgedCurrentNotice: Boolean(consent) };
}

/** The photo/challenge facts S2's ingestor passes with a punch; S1 only stores them (`recordPunchFace`). */
export interface PunchFaceFacts {
  photoFileId?: string | null;
  challengeKind?: FaceChallengeKind | null;
  challengeNonce?: string | null;
  nonceSource?: FaceNonceSource | null;
  challengeStartedAt?: Date | null;
  challengeCompletedAt?: Date | null;
  /** T-659 S2: set for a manager override (verdict 'override'): who approved it. The row is born reviewed 'approved' by them. */
  overrideApproverId?: string | null;
}

/**
 * Stores the verdict of a face punch next to the punch (one row per punch; a replay of the same punch is the caller's idempotency, `recordPunch` on clientPunchId).
 * S2's ingestor calls `verifyFacePunch`, then `recordPunch`, then this. `purge_after` is derived from the retention rule.
 *
 * ⛔ INGESTOR-ONLY (S2 rule): it stores the score; nothing may hand that score back through a server action. Managers see a verdict, never the number.
 */
export async function recordPunchFace(
  tx: Tx,
  input: { orgId: string; storeId: string; personId: string; punchId: string; punchDate: string; embedding: number[] | null; verdict: FaceVerdictResult | FaceOverrideVerdict; facts?: PunchFaceFacts },
): Promise<{ id: string }> {
  const purgeAfter = await facePurgeAfter(tx, input.orgId, input.punchDate);
  const v = input.verdict;
  const row = await attendanceFaceRepo.insertPunchFace(tx, {
    orgId: input.orgId,
    storeId: input.storeId,
    personId: input.personId,
    punchId: input.punchId,
    embedding: input.embedding && isValidEmbedding(input.embedding) ? input.embedding : null,
    bestScore: v.bestScore === null ? null : decimal(scoreText(v.bestScore), '6,5'),
    matchedTemplateId: v.matchedTemplateId,
    verdict: v.verdict,
    purgeAfter,
    ...(({ overrideApproverId: _approver, ...rest }) => rest)(input.facts ?? {}),
    ...(input.facts?.overrideApproverId ? { reviewedBy: input.facts.overrideApproverId, reviewedAt: new Date(), reviewOutcome: 'approved' as const } : {}),
  });
  if (input.facts?.overrideApproverId) {
    // An override is BORN approved: the manager's passcode is the approval. Audit it here (no photo path, no vector).
    await auditLogRepo.append(tx, input.orgId, {
      actorPersonId: input.facts.overrideApproverId,
      action: 'face.override_approved',
      storeId: input.storeId,
      entityId: row.id,
      before: null,
      after: { punchId: input.punchId, personId: input.personId },
      source: 'ingestor',
    });
  }
  return row;
}
