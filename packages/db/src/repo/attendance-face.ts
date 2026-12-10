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
  attendanceFaceNonces,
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

// ---------------------------------------------------------------------------------------------------------------------
// T-659 S3 - review, the audited photo view, retention and the trial report. Still SERVER-ONLY and still never returns a vector.
// ---------------------------------------------------------------------------------------------------------------------

/** The punch-face row a photo belongs to (who may open it is decided in the domain). Metadata only. */
export async function findPunchFaceByPhotoFile(tx: Tx, orgId: string, fileId: string): Promise<{ id: string; storeId: string; personId: string } | undefined> {
  const [row] = await tx
    .select({ id: attendancePunchFaces.id, storeId: attendancePunchFaces.storeId, personId: attendancePunchFaces.personId })
    .from(attendancePunchFaces)
    .where(and(eq(attendancePunchFaces.orgId, orgId), eq(attendancePunchFaces.photoFileId, fileId)))
    .limit(1);
  return row;
}

export interface FaceReviewRow {
  id: string;
  personId: string;
  personName: string;
  staffCode: string | null;
  occurredAt: Date;
  shiftDay: string;
  intent: string;
  verdict: 'flagged' | 'no_face' | 'override';
  outcome: 'approved' | 'rejected' | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  photoFileId: string | null;
}

/** Flagged, no-face and override punches of one store in the last 30 days, waiting ones first. ⛔ No embedding, no score. */
export async function listReviewQueue(tx: Tx, input: { orgId: string; storeId: string }): Promise<FaceReviewRow[]> {
  const rows = (await tx.execute(sql`
    select f.id, f.person_id as "personId", pe.display_name as "personName", e.staff_code as "staffCode",
           p.occurred_at as "occurredAt", p.shift_day::text as "shiftDay", p.asserted_intent as "intent",
           f.verdict, f.review_outcome as "outcome", rv.display_name as "decidedByName", f.reviewed_at as "decidedAt",
           f.photo_file_id as "photoFileId"
    from attendance_punch_faces f
      join attendance_punches p on p.id = f.punch_id
      join persons pe on pe.id = f.person_id
      left join employments e on e.id = p.employment_id
      left join persons rv on rv.id = f.reviewed_by
    where f.org_id = ${input.orgId}::uuid and f.store_id = ${input.storeId}::uuid
      and f.verdict in ('flagged', 'no_face', 'override')
      and p.occurred_at > now() - interval '30 days'
    order by (f.review_outcome is null) desc, p.occurred_at desc
    limit 200`)) as unknown as (Omit<FaceReviewRow, 'occurredAt' | 'decidedAt'> & { occurredAt: string | Date; decidedAt: string | Date | null })[];
  return rows.map((r) => ({ ...r, occurredAt: new Date(r.occurredAt), decidedAt: r.decidedAt ? new Date(r.decidedAt) : null }));
}

export interface FaceDecisionRow {
  id: string;
  storeId: string;
  personId: string;
  punchId: string;
  employmentId: string;
  shiftDay: string;
  verdict: FaceVerdict;
  reviewOutcome: 'approved' | 'rejected' | null;
}

export async function getForDecision(tx: Tx, orgId: string, id: string): Promise<FaceDecisionRow | undefined> {
  const rows = (await tx.execute(sql`
    select f.id, f.store_id as "storeId", f.person_id as "personId", f.punch_id as "punchId", p.employment_id as "employmentId",
           p.shift_day::text as "shiftDay", f.verdict, f.review_outcome as "reviewOutcome"
    from attendance_punch_faces f join attendance_punches p on p.id = f.punch_id
    where f.org_id = ${orgId}::uuid and f.id = ${id}::uuid
    for update of f`)) as unknown as FaceDecisionRow[];
  return rows[0];
}

/** Record a decision (one statement; a decision may be changed later: an approved override can be rejected). */
export async function markReviewed(tx: Tx, input: { orgId: string; id: string; by: string; outcome: 'approved' | 'rejected' }): Promise<boolean> {
  const rows = await tx
    .update(attendancePunchFaces)
    .set({ reviewedBy: input.by, reviewedAt: sql`now()`, reviewOutcome: input.outcome })
    .where(and(eq(attendancePunchFaces.orgId, input.orgId), eq(attendancePunchFaces.id, input.id)))
    .returning({ id: attendancePunchFaces.id });
  return rows.length === 1;
}

/** Face rows past their retention (`purge_after` strictly before `today`), oldest first, with the photo they point at. */
export async function listDueForPurge(tx: Tx, input: { orgId: string; today: string; limit: number }): Promise<{ id: string; fileId: string | null; storagePath: string | null }[]> {
  return (await tx.execute(sql`
    select f.id, f.photo_file_id as "fileId", sf.storage_path as "storagePath"
    from attendance_punch_faces f left join stored_files sf on sf.id = f.photo_file_id
    where f.org_id = ${input.orgId}::uuid and f.purge_after < ${input.today}::date
    order by f.purge_after, f.id
    limit ${input.limit}`)) as unknown as { id: string; fileId: string | null; storagePath: string | null }[];
}

/** Punch photos no face row references any more (a revocation wipes the link): a day old, so a photo mid-ingest is never taken. */
export async function listStrayPunchPhotos(tx: Tx, input: { orgId: string; limit: number }): Promise<{ fileId: string; storagePath: string }[]> {
  if (input.limit <= 0) return [];
  return (await tx.execute(sql`
    select sf.id as "fileId", sf.storage_path as "storagePath"
    from stored_files sf
    where sf.org_id = ${input.orgId}::uuid and sf.purpose = 'punch_photo' and sf.uploaded_at < now() - interval '1 day'
      and not exists (select 1 from attendance_punch_faces f where f.photo_file_id = sf.id)
    order by sf.uploaded_at, sf.id
    limit ${input.limit}`)) as unknown as { fileId: string; storagePath: string }[];
}

export async function deletePunchFace(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = await tx.delete(attendancePunchFaces).where(and(eq(attendancePunchFaces.orgId, orgId), eq(attendancePunchFaces.id, id))).returning({ id: attendancePunchFaces.id });
  return rows.length === 1;
}

/** Delete a punch photo's stored_files row once nothing references it. Only the punch_photo purpose: this is not a general file delete. */
export async function deletePunchPhotoFile(tx: Tx, orgId: string, fileId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    delete from stored_files where org_id = ${orgId}::uuid and id = ${fileId}::uuid and purpose = 'punch_photo'
      and not exists (select 1 from attendance_punch_faces f where f.photo_file_id = stored_files.id)
    returning id`)) as unknown as { id: string }[];
  return rows.length === 1;
}

export interface FaceTrialWeekRow {
  weekStart: string;
  punches: number;
  matched: number;
  flagged: number;
  overrides: number;
  medianSeconds: number | null;
}

/**
 * Per Manila week (Monday start), newest first, the last `weeks` weeks that have any face punch. Median seconds from the passcode being accepted to the picture being taken:
 * for a punch whose challenge the SERVER issued, the gap between the nonce's issue time and the capture (the nonce carries its issue time in milliseconds, signed);
 * otherwise the gap from the camera step starting to the capture. Clamped to 0..120 s so one wrong tablet clock cannot move the median. Counts only.
 */
export async function trialWeeks(tx: Tx, input: { orgId: string; storeId: string; weeks: number }): Promise<FaceTrialWeekRow[]> {
  const rows = (await tx.execute(sql`
    select x.week_start::text as "weekStart", count(*)::int as punches,
           count(*) filter (where x.verdict = 'matched')::int as matched,
           count(*) filter (where x.verdict in ('flagged', 'no_face'))::int as flagged,
           count(*) filter (where x.verdict = 'override')::int as overrides,
           (percentile_cont(0.5) within group (order by x.secs) filter (where x.secs is not null))::float8 as "medianSeconds"
    from (
      select date_trunc('week', p.occurred_at at time zone 'Asia/Manila')::date as week_start, f.verdict,
             case
               when f.verdict = 'override' then null
               when f.nonce_source = 'server' and f.challenge_completed_at is not null and f.challenge_nonce ~ '^v2\\.[a-z_]+\\.[0-9]+\\.'
                 then least(120, greatest(0, extract(epoch from f.challenge_completed_at) - split_part(f.challenge_nonce, '.', 3)::numeric / 1000))
               when f.challenge_completed_at is not null and f.challenge_started_at is not null
                 then least(120, greatest(0, extract(epoch from (f.challenge_completed_at - f.challenge_started_at))))
             end as secs
      from attendance_punch_faces f join attendance_punches p on p.id = f.punch_id
      where f.org_id = ${input.orgId}::uuid and f.store_id = ${input.storeId}::uuid
        and p.occurred_at >= (date_trunc('week', now() at time zone 'Asia/Manila') - ((${input.weeks}::int - 1) * interval '7 days')) at time zone 'Asia/Manila'
    ) x
    group by x.week_start
    order by x.week_start desc`)) as unknown as FaceTrialWeekRow[];
  return rows.map((r) => ({ ...r, medianSeconds: r.medianSeconds === null ? null : Math.round(r.medianSeconds * 10) / 10 }));
}

// ---------------------------------------------------------------------------------------------------------------------
// T-659 S4 - nonces, consent at ingest, retention recompute, enrolment status.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Claim a server-issued challenge nonce, once. One INSERT against the unique index (org_id, nonce_digest): true = first claim, false = the nonce was already used (a replay).
 * Only the SHA-256 digest is stored.
 */
export async function claimNonce(tx: Tx, input: { orgId: string; terminalId: string; nonceDigest: string }): Promise<boolean> {
  const rows = await tx
    .insert(attendanceFaceNonces)
    .values(input)
    .onConflictDoNothing({ target: [attendanceFaceNonces.orgId, attendanceFaceNonces.nonceDigest] })
    .returning({ id: attendanceFaceNonces.id });
  return rows.length === 1;
}

/** Delete nonce claims older than `days` (a nonce past the freshness window can never verify, so its claim is dead weight). Returns how many. */
export async function purgeNonces(tx: Tx, orgId: string, days: number): Promise<number> {
  const rows = (await tx.execute(sql`
    delete from attendance_face_nonces where org_id = ${orgId}::uuid and claimed_at < now() - make_interval(days => ${days}::int) returning id`)) as unknown as unknown[];
  return rows.length;
}

/** Does this person hold a LIVE (not revoked) consent, for any notice version? The ingestor's gate: no consent, no embedding and no photo are kept (BOSS M7). */
export async function hasLiveConsent(tx: Tx, orgId: string, personId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: attendanceFaceConsents.id })
    .from(attendanceFaceConsents)
    .where(and(eq(attendanceFaceConsents.orgId, orgId), eq(attendanceFaceConsents.personId, personId), isNull(attendanceFaceConsents.revokedAt)))
    .limit(1);
  return Boolean(row);
}

/** Bring `purge_after` forward when the retention rule has SHORTENED: a row may never outlive (its creation day + the current retention). Returns how many rows moved. Never pushes a date later. */
export async function recomputePurgeAfter(tx: Tx, orgId: string, retentionDays: number): Promise<number> {
  // Measured from the punch's own shift day, exactly as the row's purge_after was first set (`facePurgeAfter`), so an offline punch synced days late is not given extra days.
  const rows = (await tx.execute(sql`
    update attendance_punch_faces f set purge_after = p.shift_day + ${retentionDays}::int
      from attendance_punches p
     where p.id = f.punch_id and f.org_id = ${orgId}::uuid and f.purge_after > p.shift_day + ${retentionDays}::int
    returning f.id`)) as unknown as unknown[];
  return rows.length;
}

/** For the tablet's enrolment screen: per open employment of a store, whether a live enrolment exists and whether the person has a live consent. Names are NOT here (the tablet's roster mirror has them). */
export async function enrolmentStatusForStore(tx: Tx, input: { orgId: string; storeId: string }): Promise<{ employmentId: string; enrolled: boolean; consented: boolean }[]> {
  return (await tx.execute(sql`
    select e.id as "employmentId",
           exists (select 1 from attendance_face_templates t where t.org_id = e.org_id and t.person_id = e.person_id and t.revoked_at is null and t.source = 'enrolment') as enrolled,
           exists (select 1 from attendance_face_consents c where c.org_id = e.org_id and c.person_id = e.person_id and c.revoked_at is null) as consented
      from employments e
     where e.org_id = ${input.orgId}::uuid and e.store_id = ${input.storeId}::uuid and e.ended_on is null`)) as unknown as { employmentId: string; enrolled: boolean; consented: boolean }[];
}
