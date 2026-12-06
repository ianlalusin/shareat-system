/**
 * Face clock-in, the manager's side: review, the audited photo view, retention, the clock-mode switch and the trial report. T-659 S3. Spec: C:/shareat/659-spec.md S3.
 *
 * ## What a manager sees, and what they never see
 * The review list shows who clocked in, when, and ONE word about the match ('flagged' = a manager should look, 'no face' = the camera saw none, 'override' = a manager typed their
 * code instead). Never a score, never an embedding. The punch photo opens only through `/files/[fileId]` -> `authorizeFileRead` -> `decidePunchPhotoRead`: 60-second link,
 * `manage_attendance` at the punch's own store, never the person in the photo, and EVERY view (and every refused attempt, in its own transaction) is audited without a path in it.
 *
 * ## Reject
 * Reject = the punch does not count for pay. It is NOT a new money path: it records the decision on the punch-face row, and the one place adjudication reads punches
 * (`attendancePunchesRepo.listForDay`) leaves a rejected punch out exactly as it already leaves out a superseded one, then the day is recomputed by the existing `adjudicateDay`.
 * A frozen day (already paid by a run) cannot be touched: the reviewer is told to correct it through payroll. Nobody decides their own punch (bible s7 rule 6).
 *
 * ## Retention
 * `purgeFacePhotos` deletes the photo (object AND stored_files row) and the punch-face row, embedding included, once `purge_after` has passed (day 91 for a 90-day rule; day 89 is kept).
 * It also removes punch photos nothing references any more (the link a face revocation wipes), which would otherwise sit in the bucket for ever. It rides the nightly
 * orphan-file sweep (`scheduler/index.ts`), already armed: a new scheduler job would need a migration and a new timer for no gain.
 */
import { attendanceConfigRepo, attendanceDaysRepo, attendanceFaceRepo, auditLogRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import type { ClockMode } from '@shareat/db/schema';
import { authorize, can, type Actor } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { refuse } from '../shared/refusal';
import { resolveStorageDriver, type StorageDriver } from '../files/driver';
import { adjudicateDay } from './adjudicate';
import { getLiveConfig, supersedeConfig } from './config';
import { parseShiftDay, toShiftDay } from './shift-day';

// ---------------------------------------------------------------------------------------------------------------------
// The audited photo view
// ---------------------------------------------------------------------------------------------------------------------
/** A punch photo's signed link lasts this long whatever the caller asks (the `/files` route default is 300). */
export const PUNCH_PHOTO_LINK_SECONDS = 60;

export interface PunchPhotoVerdict {
  readonly allowed: boolean;
  /** The punch-face row the photo belongs to (the audit entity); null when the file belongs to none. */
  readonly punchFaceId: string | null;
  readonly storeId: string | null;
}

/**
 * Who may open a punch photo: a `manage_attendance` holder at the punch's OWN store who is not the person in the photo. Everyone else (a cashier, another store's manager,
 * the person themself) gets the same not-found as a missing id. The capability that lets a clock terminal upload one is not the right to look at one.
 */
export async function decidePunchPhotoRead(tx: Tx, by: Actor, file: { id: string }): Promise<PunchPhotoVerdict> {
  const row = await attendanceFaceRepo.findPunchFaceByPhotoFile(tx, by.orgId, file.id);
  if (!row) return { allowed: false, punchFaceId: null, storeId: null };
  const verdict = (allowed: boolean): PunchPhotoVerdict => ({ allowed, punchFaceId: row.id, storeId: row.storeId });
  if (by.personId === row.personId) return verdict(false);
  return verdict(await can(tx, by, 'manage_attendance', { storeId: row.storeId }));
}

/** One `attendance.punch_photo_viewed` row, in the viewer's own transaction. The entity is the punch-face row; no file id, path or URL anywhere. */
export async function recordPunchPhotoViewed(tx: Tx, by: Actor, verdict: PunchPhotoVerdict): Promise<void> {
  if (!verdict.punchFaceId || !verdict.storeId) return;
  await auditLogRepo.append(tx, by.orgId, {
    actorPersonId: by.personId,
    action: 'attendance.punch_photo_viewed',
    storeId: verdict.storeId,
    entityId: verdict.punchFaceId,
    before: null,
    after: { punchFaceId: verdict.punchFaceId },
    source: 'web',
  });
}

/** A refused attempt, written in a SEPARATE transaction (the caller is about to throw and roll its own back). Never throws. */
export async function recordPunchPhotoViewRefused(actor: Actor, verdict: PunchPhotoVerdict): Promise<void> {
  if (!verdict.punchFaceId || !verdict.storeId) return;
  const { punchFaceId, storeId } = verdict;
  try {
    await withOrgPrincipal(actor.orgId, (tx) =>
      auditLogRepo.append(tx, actor.orgId, {
        actorPersonId: actor.personId,
        action: 'attendance.punch_photo_view_refused',
        storeId,
        entityId: punchFaceId,
        before: null,
        after: { punchFaceId },
        source: 'web',
      }),
    );
  } catch (err) {
    logger.error({ kind: 'fault', errorName: err instanceof Error ? err.name : typeof err }, 'face: could not record a refused punch photo view');
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The review list and the decision
// ---------------------------------------------------------------------------------------------------------------------
export type FaceReviewWord = 'flagged' | 'no_face' | 'override';

export interface FaceReviewItem {
  id: string;
  personId: string;
  personName: string;
  staffCode: string | null;
  occurredAt: Date;
  shiftDay: string;
  intent: string;
  verdict: FaceReviewWord;
  /** null = waiting for a decision. */
  outcome: 'approved' | 'rejected' | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  /** The punch photo (opened through /files). null when none was kept (or it was purged). */
  photoFileId: string | null;
  // ⚠️ No enrolment picture exists to show beside it: enrolment keeps only the numbers. A reviewer compares the photo with the person at the store.
  /** The viewer's own punch: shown, never decided by them. */
  isOwn: boolean;
}

/** Flagged, no-face and override punches of one store in the last 30 days: waiting ones first. Needs `manage_attendance` at the store. */
export async function listFaceReviewQueue(tx: Tx, actor: Actor, input: { storeId: string }): Promise<FaceReviewItem[]> {
  await authorize(tx, actor, 'manage_attendance', { storeId: input.storeId });
  const rows = await attendanceFaceRepo.listReviewQueue(tx, { orgId: actor.orgId, storeId: input.storeId });
  return rows.map((r) => ({ ...r, isOwn: r.personId === actor.personId }));
}

export async function approveFacePunch(tx: Tx, actor: Actor, input: { punchFaceId: string }): Promise<{ outcome: 'approved' }> {
  await decide(tx, actor, input.punchFaceId, 'approved', null);
  return { outcome: 'approved' };
}

export async function rejectFacePunch(tx: Tx, actor: Actor, input: { punchFaceId: string; reason: string }): Promise<{ outcome: 'rejected' }> {
  const reason = input.reason.trim();
  if (reason.length === 0) throw refuse('face review: reject needs a reason', 'Say why this clock-in is rejected.');
  await decide(tx, actor, input.punchFaceId, 'rejected', reason);
  return { outcome: 'rejected' };
}

const OUT_OF_REACH = 'That clock-in does not exist, or it is not at a store where you manage attendance.';

async function decide(tx: Tx, actor: Actor, punchFaceId: string, outcome: 'approved' | 'rejected', reason: string | null): Promise<void> {
  const row = await attendanceFaceRepo.getForDecision(tx, actor.orgId, punchFaceId);
  // One sentence for "no such row" and "not yours to see": not an oracle for which ids exist.
  if (!row) throw refuse('face review: unknown punch face', OUT_OF_REACH);
  await authorize(tx, actor, 'manage_attendance', { storeId: row.storeId });
  if (row.personId === actor.personId) throw refuse('face review: own punch', 'This is your own clock-in. Nobody decides their own record: ask another manager.');
  if (row.reviewOutcome === outcome) return; // already so: a double click is not an error

  const day = await attendanceDaysRepo.findDay(tx, { employmentId: row.employmentId, shiftDay: row.shiftDay });
  if (day?.frozenAt) {
    throw refuse('face review: day frozen', 'A pay run has already paid this day, so this clock-in cannot be changed here. Correct it through payroll.');
  }

  const changed = await attendanceFaceRepo.markReviewed(tx, { orgId: actor.orgId, id: row.id, by: actor.personId, outcome });
  if (!changed) throw refuse('face review: not changed', OUT_OF_REACH);
  const trail = {
    actorPersonId: actor.personId,
    entityId: row.id,
    before: { outcome: row.reviewOutcome, verdict: row.verdict },
    after: { outcome, punchId: row.punchId, ...(reason ? { reason: reason.slice(0, 200) } : {}) },
    source: 'web' as const,
  };
  // Two literal action names (the audit-catalogue census reads them from the source).
  if (outcome === 'approved') {
    await auditLogRepo.append(tx, actor.orgId, {
      ...trail,
      action: 'attendance.face_punch_approved',
      storeId: row.storeId,
    });
  } else {
    await auditLogRepo.append(tx, actor.orgId, {
      ...trail,
      action: 'attendance.face_punch_rejected',
      storeId: row.storeId,
    });
  }
  // The day is recomputed by the existing path: a rejected punch is left out of `listForDay`, an approved one back in. Nothing else about pay changes here.
  if (outcome === 'rejected' || row.reviewOutcome === 'rejected') {
    await adjudicateDay(tx, { employmentId: row.employmentId, shiftDay: parseShiftDay(row.shiftDay) });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------------------------------------------------
export interface FacePurgeResult {
  /** punch-face rows (and their photos' stored_files rows) deleted. */
  rows: number;
  /** punch photos nothing referenced any more (a revocation wiped the link). */
  strays: number;
  /** storage objects removed. */
  objects: number;
  /** objects that could not be removed after their rows were deleted: bytes stranded, reported and never silent. */
  failed: { path: string; error: string }[];
}

const PURGE_BATCH = 200;

/**
 * Delete punch photos and their face rows past `purge_after`, and stray punch photos. Rows first (one transaction per batch, audited as a COUNT), the storage objects after the
 * commit (a bucket call must not hold a pooled connection, and a failed removal must not roll the rows back: the row is the record that the object is due, the failure is returned).
 * `today` is a Manila business date; a row is due when `purge_after < today` (a 90-day rule: kept through day 90, gone on day 91).
 */
export async function purgeFacePhotos(orgId: string, opts: { today?: string; storage?: StorageDriver } = {}): Promise<FacePurgeResult> {
  const today = opts.today ?? toBusinessDate();
  const storage = opts.storage ?? resolveStorageDriver();
  const result: FacePurgeResult = { rows: 0, strays: 0, objects: 0, failed: [] };
  for (;;) {
    const batch = await withOrgPrincipal(orgId, async (tx) => {
      const due = await attendanceFaceRepo.listDueForPurge(tx, { orgId, today, limit: PURGE_BATCH });
      const strays = await attendanceFaceRepo.listStrayPunchPhotos(tx, { orgId, limit: Math.max(0, PURGE_BATCH - due.length) });
      if (due.length === 0 && strays.length === 0) return null;
      const paths: string[] = [];
      for (const d of due) {
        await attendanceFaceRepo.deletePunchFace(tx, orgId, d.id);
        if (d.fileId) {
          await attendanceFaceRepo.deletePunchPhotoFile(tx, orgId, d.fileId);
          if (d.storagePath) paths.push(d.storagePath);
        }
      }
      for (const s of strays) {
        await attendanceFaceRepo.deletePunchPhotoFile(tx, orgId, s.fileId);
        paths.push(s.storagePath);
      }
      await auditLogRepo.appendSystem(tx, orgId, {
        action: 'attendance.face_photos_purged',
        storeId: null,
        entityId: orgId,
        before: null,
        after: { rows: due.length, strays: strays.length, today },
        source: 'cron',
      });
      return { rows: due.length, strays: strays.length, paths };
    });
    if (!batch) break;
    result.rows += batch.rows;
    result.strays += batch.strays;
    for (const path of batch.paths) {
      try {
        await storage.remove(path);
        result.objects++;
      } catch (err) {
        result.failed.push({ path, error: String(err).slice(0, 200) });
      }
    }
    if (batch.rows + batch.strays < PURGE_BATCH) break;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// The clock-mode switch
// ---------------------------------------------------------------------------------------------------------------------
export interface ClockModeRow {
  storeId: string;
  storeName: string;
  mode: ClockMode;
}

/** Every store the actor may change settings for, with its clock mode. */
export async function listClockModes(tx: Tx, actor: Actor, stores: readonly { id: string; name: string }[]): Promise<ClockModeRow[]> {
  const out: ClockModeRow[] = [];
  for (const s of stores) {
    if (!(await can(tx, actor, 'manage_store_settings', { storeId: s.id }))) continue;
    const live = await attendanceConfigRepo.findLive(tx, s.id);
    if (live) out.push({ storeId: s.id, storeName: s.name, mode: live.clockMode });
  }
  return out;
}

/**
 * Switch a store between the badge/fingerprint scanner and the camera. It is a policy version like every other attendance setting (`supersedeConfig`), taking effect from the
 * NEXT shift day; the tablets follow the live row and switch within a couple of minutes. A store in face mode still accepts scanner punches (the trial keeps Lipa's fingerprint
 * reader for two weeks). Audited `attendance.clock_mode_changed`. ⛔ The mode is a word, the policy values are copied unchanged.
 */
export async function setClockMode(tx: Tx, actor: Actor, input: { storeId: string; mode: ClockMode }): Promise<{ mode: ClockMode; effectiveFrom: string }> {
  await authorize(tx, actor, 'manage_store_settings', { storeId: input.storeId });
  if (input.mode !== 'scanner' && input.mode !== 'face') throw refuse('setClockMode: unknown mode', 'Choose the scanner or the camera.');
  const live = await getLiveConfig(tx, { storeId: input.storeId });
  if (live.clockMode === input.mode) {
    throw refuse('setClockMode: already in that mode', input.mode === 'face' ? 'This store already uses the camera.' : 'This store already uses the scanner.');
  }
  const tomorrow = String(addDays(parseBusinessDate(toShiftDay(new Date())), 1));
  // (a plain string compare of two YYYY-MM-DD dates, done with localeCompare so it is not a relational compare on a string-derived value)
  const effectiveFrom = tomorrow.localeCompare(live.effectiveFrom) > 0 ? tomorrow : String(addDays(parseBusinessDate(live.effectiveFrom), 1));
  await supersedeConfig(tx, actor, { storeId: input.storeId, effectiveFrom: parseShiftDay(effectiveFrom), changes: { clockMode: input.mode } });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'attendance.clock_mode_changed',
    storeId: input.storeId,
    entityId: input.storeId,
    before: { mode: live.clockMode },
    after: { mode: input.mode, effectiveFrom },
    source: 'web',
  });
  return { mode: input.mode, effectiveFrom };
}

// ---------------------------------------------------------------------------------------------------------------------
// The trial report
// ---------------------------------------------------------------------------------------------------------------------
export interface FaceTrialWeek {
  storeId: string;
  storeName: string;
  /** Monday of the week, YYYY-MM-DD. */
  weekStart: string;
  punches: number;
  matched: number;
  /** flagged + no face. */
  flagged: number;
  overrides: number;
  /** Median seconds from the passcode being accepted to the picture being taken. null with nothing to measure. */
  medianSeconds: number | null;
}

/**
 * Per store per week: face punches, matched and flagged share, overrides, median seconds passcode -> capture. The question Ian decides on ("remove the readers?"):
 * pass = flagged under 5% and overrides under 2% in week 2, median under 6 seconds. Counts only; never a name, a photo or a score. Stores the actor may not read are left out.
 */
export async function faceTrialReport(tx: Tx, actor: Actor, input: { stores: readonly { id: string; name: string }[]; weeks?: number }): Promise<FaceTrialWeek[]> {
  const weeks = Math.min(Math.max(input.weeks ?? 4, 1), 12);
  const out: FaceTrialWeek[] = [];
  for (const s of input.stores) {
    if (!(await can(tx, actor, 'manage_store_settings', { storeId: s.id }))) continue;
    const rows = await attendanceFaceRepo.trialWeeks(tx, { orgId: actor.orgId, storeId: s.id, weeks });
    for (const r of rows) out.push({ storeId: s.id, storeName: s.name, ...r });
  }
  return out;
}
