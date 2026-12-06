/**
 * The only place SQL is written for face clock-in. T-659 S1.
 *
 * ⛔ SERVER-ONLY. `listLiveForMatch` is the ONE read that returns an embedding, and its one caller is `verifyFacePunch`
 * (packages/domain/src/attendance/face.ts), which compares and discards. Nothing in `packages/domain/src/sync` may import this module
 * (a test scans for it): a template that reaches the publisher reaches a device, and bible s5.3 forbids that.
 * Every other read returns metadata a manager may see (`FaceTemplateMeta`): never a vector.
 */
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Decimal } from '@shareat/core/money';
import type { Tx } from '../client';
import {
  attendanceFaceConsents,
  attendanceFaceNotices,
  attendanceFaceTemplates,
  attendancePunchFaces,
  type FaceChallengeKind,
  type FaceNonceSource,
  type FaceTemplateSource,
  type FaceVerdict,
} from '../../schema/attendance-face';

export interface FaceNoticeRow {
  id: string;
  orgId: string;
  version: number;
  body: string;
  createdBy: string | null;
  createdAt: Date;
}

export interface FaceConsentRow {
  id: string;
  orgId: string;
  personId: string;
  noticeId: string;
  storeId: string;
  ackMethod: string;
  recordedBy: string;
  acknowledgedAt: Date;
  revokedAt: Date | null;
}

/** What a manager may see about a template. ⛔ No embedding. */
export interface FaceTemplateMeta {
  id: string;
  personId: string;
  source: FaceTemplateSource;
  quality: string;
  createdAt: Date;
  createdBy: string | null;
  revokedAt: Date | null;
}

export interface FaceMatchCandidate {
  id: string;
  source: FaceTemplateSource;
  embedding: number[];
}

const META = {
  id: attendanceFaceTemplates.id,
  personId: attendanceFaceTemplates.personId,
  source: attendanceFaceTemplates.source,
  quality: attendanceFaceTemplates.quality,
  createdAt: attendanceFaceTemplates.createdAt,
  createdBy: attendanceFaceTemplates.createdBy,
  revokedAt: attendanceFaceTemplates.revokedAt,
} as const;

/** Serialises enrolment and the auto-template roll for ONE person (released at commit), so two tablets cannot both pass the cap. */
export async function lockPerson(tx: Tx, personId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'face:' + personId}, 0))`);
}

export async function latestNotice(tx: Tx, orgId: string): Promise<FaceNoticeRow | undefined> {
  const [row] = await tx
    .select()
    .from(attendanceFaceNotices)
    .where(eq(attendanceFaceNotices.orgId, orgId))
    .orderBy(desc(attendanceFaceNotices.version))
    .limit(1);
  return row as FaceNoticeRow | undefined;
}

export async function insertNotice(tx: Tx, input: { orgId: string; version: number; body: string; createdBy: string }): Promise<FaceNoticeRow> {
  const [row] = await tx.insert(attendanceFaceNotices).values(input).returning();
  return row as FaceNoticeRow;
}

export async function insertConsent(
  tx: Tx,
  input: { orgId: string; personId: string; noticeId: string; storeId: string; recordedBy: string },
): Promise<FaceConsentRow> {
  const [row] = await tx
    .insert(attendanceFaceConsents)
    .values({ ...input, ackMethod: 'passcode' })
    .returning();
  return row as FaceConsentRow;
}

/** The LIVE (not revoked) consent of this person for this notice version. A revoked one is invisible here: a fresh acknowledgement is needed. */
export async function findConsent(tx: Tx, orgId: string, personId: string, noticeId: string): Promise<FaceConsentRow | undefined> {
  const [row] = await tx
    .select()
    .from(attendanceFaceConsents)
    .where(and(eq(attendanceFaceConsents.orgId, orgId), eq(attendanceFaceConsents.personId, personId), eq(attendanceFaceConsents.noticeId, noticeId), isNull(attendanceFaceConsents.revokedAt)))
    .limit(1);
  return row as FaceConsentRow | undefined;
}

/** Mark every live consent of a person revoked (face data revoked: a new acknowledgement with their own passcode is required). Returns how many. */
export async function revokeConsents(tx: Tx, orgId: string, personId: string): Promise<number> {
  const rows = await tx
    .update(attendanceFaceConsents)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(attendanceFaceConsents.orgId, orgId), eq(attendanceFaceConsents.personId, personId), isNull(attendanceFaceConsents.revokedAt)))
    .returning({ id: attendanceFaceConsents.id });
  return rows.length;
}

/** Wipe the embedding and the photo link of every punch-face row of a person (the punch itself stays). Returns how many rows changed. */
export async function wipePunchFacesOfPerson(tx: Tx, orgId: string, personId: string): Promise<number> {
  const rows = await tx
    .update(attendancePunchFaces)
    .set({ embedding: null, photoFileId: null })
    .where(and(eq(attendancePunchFaces.orgId, orgId), eq(attendancePunchFaces.personId, personId), or(isNotNull(attendancePunchFaces.embedding), isNotNull(attendancePunchFaces.photoFileId))))
    .returning({ id: attendancePunchFaces.id });
  return rows.length;
}

export async function insertTemplate(
  tx: Tx,
  input: { orgId: string; personId: string; consentId: string; source: FaceTemplateSource; quality: Decimal<'5,4'>; embedding: number[]; createdBy: string | null },
): Promise<FaceTemplateMeta> {
  const [row] = await tx.insert(attendanceFaceTemplates).values(input).returning(META);
  return row as FaceTemplateMeta;
}

/** Live templates of one person, oldest first, WITHOUT vectors. */
export async function listLiveMeta(tx: Tx, orgId: string, personId: string): Promise<FaceTemplateMeta[]> {
  const rows = await tx
    .select(META)
    .from(attendanceFaceTemplates)
    .where(and(eq(attendanceFaceTemplates.orgId, orgId), eq(attendanceFaceTemplates.personId, personId), isNull(attendanceFaceTemplates.revokedAt)))
    .orderBy(asc(attendanceFaceTemplates.createdAt), asc(attendanceFaceTemplates.id));
  return rows as FaceTemplateMeta[];
}

/** ⛔ The ONE read that returns vectors. 1:1 only: it takes the person the passcode named and nobody else's. */
export async function listLiveForMatch(tx: Tx, orgId: string, personId: string): Promise<FaceMatchCandidate[]> {
  const rows = await tx
    .select({ id: attendanceFaceTemplates.id, source: attendanceFaceTemplates.source, embedding: attendanceFaceTemplates.embedding })
    .from(attendanceFaceTemplates)
    .where(and(eq(attendanceFaceTemplates.orgId, orgId), eq(attendanceFaceTemplates.personId, personId), isNull(attendanceFaceTemplates.revokedAt)));
  return rows.flatMap((r) => (r.embedding ? [{ id: r.id, source: r.source, embedding: r.embedding }] : []));
}

/** Revoke and wipe in one statement (the CHECK demands both together). Returns false when it was already revoked. */
export async function revokeTemplate(tx: Tx, input: { orgId: string; id: string; by: string | null; reason: string }): Promise<boolean> {
  const rows = await tx
    .update(attendanceFaceTemplates)
    .set({ embedding: null, revokedAt: sql`now()`, revokedBy: input.by, revokeReason: input.reason })
    .where(and(eq(attendanceFaceTemplates.orgId, input.orgId), eq(attendanceFaceTemplates.id, input.id), isNull(attendanceFaceTemplates.revokedAt)))
    .returning({ id: attendanceFaceTemplates.id });
  return rows.length === 1;
}

export async function insertPunchFace(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    personId: string;
    punchId: string;
    photoFileId?: string | null;
    embedding?: number[] | null;
    bestScore?: Decimal<'6,5'> | null;
    matchedTemplateId?: string | null;
    challengeKind?: FaceChallengeKind | null;
    challengeNonce?: string | null;
    nonceSource?: FaceNonceSource | null;
    challengeStartedAt?: Date | null;
    challengeCompletedAt?: Date | null;
    verdict: FaceVerdict;
    purgeAfter: string;
    /** T-659 S2: an 'override' punch is born reviewed by the manager who typed their passcode (the DB CHECKs demand all three together). */
    reviewedBy?: string | null;
    reviewedAt?: Date | null;
    reviewOutcome?: 'approved' | 'rejected' | null;
  },
): Promise<{ id: string }> {
  const [row] = await tx.insert(attendancePunchFaces).values(input).returning({ id: attendancePunchFaces.id });
  // `!` is safe: a plain INSERT ... RETURNING yields exactly one row or throws.
  return { id: row!.id };
}

/** T-659 S2: attach the stored photo to its punch-face row (one statement, only while the row has none). */
export async function setPunchFacePhoto(tx: Tx, orgId: string, punchFaceId: string, photoFileId: string): Promise<boolean> {
  const rows = await tx
    .update(attendancePunchFaces)
    .set({ photoFileId })
    .where(and(eq(attendancePunchFaces.orgId, orgId), eq(attendancePunchFaces.id, punchFaceId), isNull(attendancePunchFaces.photoFileId)))
    .returning({ id: attendancePunchFaces.id });
  return rows.length === 1;
}
