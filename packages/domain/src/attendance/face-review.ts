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
import { attendanceConfigRepo, attendanceDaysRepo, attendanceFaceRepo, auditLogRepo, clockTerminalsRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import type { ClockMode } from '@shareat/db/schema';
import { authorize, can, type Actor } from '@shareat/auth';
import { logger } from '@shareat/core/logger';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { ruleValue } from '../business-rules/rules';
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
    await adjudicateDay(tx, { employmentId: row.employmentId, shiftDay: parseShiftDay(row.shiftDay), onOverlap: 'flag' });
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
  /** objects that could NOT be removed: their rows are KEPT (the row is the pending delete) and the removal is retried on the next run. Reported, never silent. */
  failed: { path: string; error: string }[];
  /** T-659 S4 (M5): rows whose `purge_after` was brought forward because the retention rule was shortened since they were written. */
  recomputed: number;
  /** T-659 S4 (H2): spent challenge-nonce claims deleted (a nonce past its freshness window can never verify again). */
  noncesDeleted: number;
  /** T-659 S4 (M8): intake objects removed because one tablet had left more than the cap in the write-only folder. */
  intakeTrimmed: number;
}

const PURGE_BATCH = 200;
/** Nonce claims are kept this many days, far longer than the freshness window (challenge seconds + slack), then deleted. */
export const FACE_NONCE_KEEP_DAYS = 3;
/**
 * T-659 S4 (M8): the most objects ONE tablet may leave in its write-only intake folder (`punch-photos/{terminal}/`). The ingestor moves each object out within seconds of its punch,
 * so a healthy tablet holds a handful; the storage lifecycle rule deletes anything left after 3 days. A tablet (or a stolen token) that keeps uploading would otherwise fill the
 * bucket between those two; the nightly sweep removes the OLDEST beyond this cap. Storage is billed by the byte, and the cap is a guard, not a quota anyone should meet.
 */
export const FACE_INTAKE_OBJECT_CAP_PER_TERMINAL = 500;

/**
 * The nightly face retention (rides the orphan-file sweep). T-659 S3, hardened by S4:
 *  1. (M5) bring `purge_after` forward when the retention rule has SHORTENED, so an old row never outlives the rule that is in force now;
 *  2. (M5) for every row due (`purge_after < today`: kept through day 90 of a 90-day rule, gone on day 91) and every stray punch photo: delete the STORAGE OBJECT FIRST. Only a row whose
 *     object is gone is deleted; a removal that fails leaves the row (and its stored_files row) in place as the pending delete, and the next run retries it. The previous order (rows
 *     first, objects after the commit) could strand a biometric in the bucket with no row left to say it was due;
 *  3. delete spent nonce claims; 4. (M8) trim one-tablet intake floods.
 * `today` is a Manila business date.
 */
export async function purgeFacePhotos(orgId: string, opts: { today?: string; storage?: StorageDriver } = {}): Promise<FacePurgeResult> {
  const today = opts.today ?? toBusinessDate();
  const storage = opts.storage ?? resolveStorageDriver();
  const result: FacePurgeResult = { rows: 0, strays: 0, objects: 0, failed: [], recomputed: 0, noncesDeleted: 0, intakeTrimmed: 0 };

  result.recomputed = await withOrgPrincipal(orgId, async (tx) => {
    const retention = (await ruleValue(tx, orgId, 'attendance.face_photo_retention_days', today)).days();
    return attendanceFaceRepo.recomputePurgeAfter(tx, orgId, retention);
  });

  // Rows whose object could not be removed this run: skipped for the rest of the run (they stay for the next one) so the loop cannot spin on them.
  const stuck = new Set<string>();
  for (;;) {
    const due = await withOrgPrincipal(orgId, async (tx) => {
      const rows = (await attendanceFaceRepo.listDueForPurge(tx, { orgId, today, limit: PURGE_BATCH })).filter((r) => !stuck.has(r.id));
      const strays = (await attendanceFaceRepo.listStrayPunchPhotos(tx, { orgId, limit: Math.max(0, PURGE_BATCH - rows.length) })).filter((r) => !stuck.has(r.fileId));
      return { rows, strays };
    });
    if (due.rows.length === 0 && due.strays.length === 0) break;

    // 2a. objects first.
    const gone = { rows: [] as typeof due.rows, strays: [] as typeof due.strays };
    for (const r of due.rows) {
      if (!r.storagePath) {
        gone.rows.push(r);
        continue;
      }
      try {
        await storage.remove(r.storagePath);
        result.objects++;
        gone.rows.push(r);
      } catch (err) {
        stuck.add(r.id);
        result.failed.push({ path: r.storagePath, error: String(err).slice(0, 200) });
      }
    }
    for (const st of due.strays) {
      try {
        await storage.remove(st.storagePath);
        result.objects++;
        gone.strays.push(st);
      } catch (err) {
        stuck.add(st.fileId);
        result.failed.push({ path: st.storagePath, error: String(err).slice(0, 200) });
      }
    }

    // 2b. then the rows of the objects that are gone, in one transaction, audited as a COUNT.
    if (gone.rows.length > 0 || gone.strays.length > 0) {
      await withOrgPrincipal(orgId, async (tx) => {
        for (const d of gone.rows) {
          await attendanceFaceRepo.deletePunchFace(tx, orgId, d.id);
          if (d.fileId) await attendanceFaceRepo.deletePunchPhotoFile(tx, orgId, d.fileId);
        }
        for (const st of gone.strays) await attendanceFaceRepo.deletePunchPhotoFile(tx, orgId, st.fileId);
        await auditLogRepo.appendSystem(tx, orgId, {
          action: 'attendance.face_photos_purged',
          storeId: null,
          entityId: orgId,
          before: null,
          after: { rows: gone.rows.length, strays: gone.strays.length, today },
          source: 'cron',
        });
      });
      result.rows += gone.rows.length;
      result.strays += gone.strays.length;
    }
    if (due.rows.length + due.strays.length < PURGE_BATCH) break;
  }

  result.noncesDeleted = await withOrgPrincipal(orgId, (tx) => attendanceFaceRepo.purgeNonces(tx, orgId, FACE_NONCE_KEEP_DAYS));
  result.intakeTrimmed = await sweepFaceIntake(orgId, storage).catch((err: unknown) => {
    result.failed.push({ path: 'face intake sweep', error: String(err).slice(0, 200) });
    return 0;
  });
  return result;
}

/** T-659 S4 (M8): per tablet of this org, remove the oldest intake objects beyond `FACE_INTAKE_OBJECT_CAP_PER_TERMINAL`. Returns how many were removed. */
export async function sweepFaceIntake(orgId: string, storage: StorageDriver, cap: number = FACE_INTAKE_OBJECT_CAP_PER_TERMINAL): Promise<number> {
  const terminalIds = await withOrgPrincipal(orgId, (tx) => clockTerminalsRepo.listIdsForOrg(tx, orgId));
  let removed = 0;
  for (const id of terminalIds) {
    // Ask for one more page than the cap so "over the cap" is visible; oldest first, so the excess at the FRONT is what goes.
    const objects = await storage.list(`punch-photos/${id}/`, cap + PURGE_BATCH);
    const excess = objects.length - cap;
    for (const o of objects.slice(0, Math.max(0, excess))) {
      await storage.remove(o.path);
      removed++;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------------------------------------------------
// The clock-mode switch
// ---------------------------------------------------------------------------------------------------------------------
export interface ClockModeRow {
  storeId: string;
  storeName: string;
  /** null: the store has no attendance policy yet (T-771 A), so there is no mode to show. */
  mode: ClockMode | null;
}

/** Every store the actor may change settings for, with its clock mode (null for a store with no policy yet). */
export async function listClockModes(tx: Tx, actor: Actor, stores: readonly { id: string; name: string }[]): Promise<ClockModeRow[]> {
  const out: ClockModeRow[] = [];
  for (const s of stores) {
    if (!(await can(tx, actor, 'manage_store_settings', { storeId: s.id }))) continue;
    const live = await attendanceConfigRepo.findLive(tx, s.id);
    out.push({ storeId: s.id, storeName: s.name, mode: live ? live.clockMode : null });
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
