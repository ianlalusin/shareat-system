/**
 * The Lane B ingestor: inbox events become punches, or become visible. T-182.
 * `docs/tasks/182-lane-b-ingestor.md`, bible §5.1 and §5.4.
 *
 * ⭐ **Transport-free.** It is handed events and never reads Firestore itself, which is what lets
 * the whole loop be tested without an emulator — and why `packages/sync-firestore` is the only
 * place `firebase-admin` appears.
 *
 * ## The pattern: idempotent consumer
 *
 * The event carries a client-generated key; the consumer writes behind a `UNIQUE` constraint; a
 * replay is a silent no-op. Bible §4.2 rule 10 states it directly — *"This replaces debounce/
 * throttle guesswork"* — and T-156 already built the target: `recordPunch` returns
 * `alreadyProcessed: true` as a **success**, because an ingestor that errors on a re-delivery
 * retries forever.
 */
import { formatBusinessDateTime, toBusinessDate } from '@shareat/core/datetime';
import { errorFields, logger } from '@shareat/core/logger';
import { activateTerminal } from '../attendance/terminals';
import { humanDate } from '../shared/refusal';
import { isDeterministicDbFault, isTransientDbFault, realReasonOf } from '../shared/pg-fault';
import { sql } from 'drizzle-orm';
import {
  attendanceConfigRepo,
  attendanceCredentialsRepo,
  attendancePunchesRepo,
  clockTerminalsRepo,
  employmentRepo,
  inboxQuarantineRepo,
  productionRepo,
  type Tx,
} from '@shareat/db';
import type {
  CredentialKind,
  PunchIntent,
  PunchMethod,
  QuarantineReason,
} from '@shareat/db/schema';
import { CREDENTIAL_KINDS, PUNCH_INTENTS, PUNCH_METHODS } from '@shareat/db/schema';

/**
 * Which credential each method implies.
 *
 * ⛔ `face` and `manual` map to **nothing**, on purpose. A face template is never mirrored
 * (bible §5.3), so no device can have matched one locally; and a manual entry is a back-office act
 * with a named human behind it (T-156), not something a terminal files, so the shape check refuses
 * `manual`. ⭐ T-659 S2: `face` is accepted, but as a different SHAPE: the tablet sends the passcode and
 * the selfie's embedding (it matched nothing), and the SERVER matches. See `attendance/face-clock.ts`.
 */
const METHOD_CREDENTIAL: Record<PunchMethod, CredentialKind | null> = {
  nfc: 'card',
  qr: 'card',
  fingerprint: 'fingerprint',
  // T-659 S2: `face` is no longer refused outright. It is a different shape (a passcode + a selfie embedding, no scanned credential), handled by the face path below.
  face: null,
  manual: null,
};
import { FACE_DEFER_MAX_MS, FACE_INBOX_TTL_DAYS } from '@shareat/core/face-constants';
import { recordPunch } from '../attendance/punches';
import { faceEventErrors, openFaceEvent, recordFacePunchOutcome, type PhotoLedger, redactFaceEvent, resolveFacePasscodes, type FaceVia } from '../attendance/face-clock';
import type { StorageDriver } from '../files/driver';
import { toShiftDay } from '../attendance/shift-day';
import { adjudicateDay, FrozenDayError } from '../attendance/adjudicate';

/**
 * What a Lane B transport must do. T-204/DEF-132 — this is the missing half T-182's own Contract
 * §2 already named ("packages/sync-firestore — reads /inbox, stamps processedAt, deletes
 * nothing") and never built. Same shape as `MirrorDriver` in `./publisher.ts`: faked in tests,
 * real in `packages/sync-firestore`.
 */
/**
 * T-659 S2 / S4: the verdict of a new face punch. Inside the server and in the ONLINE route's answer to the tablet that just clocked in it is one of four words (never a score).
 * What the relay writes BACK to a Firestore document is only ever the word 'recorded' (S4, H2): a document readable by anyone with the inbox must say nothing about the match.
 */
export type FaceVerdictWord = 'matched' | 'flagged' | 'no_face' | 'override';
export type FaceWriteBack = 'recorded';

export interface InboxDriver {
  /** Unprocessed /inbox docs, capped at `limit`. No ordering guarantee. */
  readUnprocessed(input: { limit: number }): Promise<{ docId: string; data: unknown }[]>;
  /** Stamp processedAt (+ the punch id, when there is one) on one document. Never deletes. */
  markProcessed(input: { docId: string; punchId: string | null; faceVerdict?: FaceWriteBack }): Promise<void>;
  /**
   * T-659 S4 (M3): delete inbox documents whose `expireAt` has passed, decided or not (the backstop under the Firestore TTL policy, which only runs when someone has enabled it on the
   * project). Returns how many. Optional so a test driver need not implement it.
   */
  scrubExpired?(input: { limit: number }): Promise<number>;
  /** T-663 C2: record how many runs in a row a temporary database fault has stopped this document (written back so the count survives between runs). Optional so a test driver need not implement it. */
  noteTransient?(input: { docId: string; attempts: number }): Promise<void>;
}

/**
 * One document from `/inbox`, exactly as it arrived.
 *
 * ⭐⭐ **T-185 removed `employmentId` from this shape, and that removal is the point of T-185.**
 *
 * Landmine #22, from discovery 05's known gaps about v1: *"punches are authorized by possession of
 * `matchToken` alone — neither `clockByFingerprintAction` nor `clockByFaceAction` re-runs a
 * biometric match server-side; a leaked token … can punch indefinitely until the token is
 * rotated."* T-182 shipped the shape of the fix and said so in its own comment, but it still took
 * the CONCLUSION from the device: the terminal said who punched, and the server only checked that
 * the person named was real, open and at this store.
 *
 * Now the device reports what it **scanned**, and the server decides whose it is. A tablet can no
 * longer name a colleague.
 */
export interface InboxEvent {
  clientPunchId: string;
  occurredAt: number;
  deviceId: string;
  storeId: string;
  /** `card` or `fingerprint` — the two a device can match locally. */
  credentialKind: string;
  /** The card id scanned, or the match token the reader resolved. Never a person. */
  credentialRef: string;
  method: string;
  assertedIntent: string;
  /**
   * T-635 S2. What a slicer chose at clock-in: `slicer` or `regular`. OPTIONAL: an event without it (an old terminal, a queued punch, a person who is not a
   * slicer) means regular, and still ingests.
   */
  workedAs?: string;
  [key: string]: unknown;
}

export interface IngestReport {
  seen: number;
  ingested: number;
  alreadyProcessed: number;
  quarantined: number;
  /** ⭐ Events that were stuck and are now through, with no human action. */
  healed: number;
  /**
   * ⛔ Re-deliveries of an event a manager already DISCARDED. Counted rather than silently skipped,
   * because a device stuck in a redelivery loop on a discarded event is itself worth seeing.
   */
  refusedDiscarded: number;
  byReason: Partial<Record<QuarantineReason, number>>;
  /** `clientPunchId` -> the punch it became, for the transport to stamp back. */
  processed: Record<string, string>;
  /** T-659 S2: `clientPunchId` -> the verdict word of a NEW face punch. S4: the RELAY stamps only 'recorded' back; the word itself goes to the tablet only through the online route's own answer. */
  faceVerdicts: Record<string, FaceVerdictWord>;
  /**
   * T-659 S4 (M6): events left UNPROCESSED on purpose and to be retried, with why: a throttle pause on the passcode pad, or a sealed event the server has no key for yet. The transport
   * must NOT stamp these processed.
   */
  deferred: Record<string, string>;
  /**
   * T-663 S-01: events a TRANSIENT database fault (dropped connection, deadlock, busy lock, out of resources) stopped. Not quarantined and
   * not decided - the relay must not stamp them processed, so the next run reads them again. Keyed by clientPunchId.
   */
  transient: Record<string, string>;
  /** T-659 S4: ONLINE face punches the server refused for a definite reason (a wrong passcode) and did not quarantine: `clientPunchId` -> the sentence for the person. */
  refused: Record<string, string>;
  /** T-761 (C3): for an ONLINE refusal, the server's numbers behind the sentence: tries left and the seconds to wait. Absent when there are none. */
  refusedHints?: Record<string, { triesLeft?: number; waitSeconds?: number }>;
  /**
   * T-204/DEF-134 — a genuinely NEW punch (never a replay) recomputes the `attendance_days` row
   * for the day it lands in. This is the count of times that recompute actually ran.
   */
  adjudicated: number;
  /**
   * The recompute FAILED — most commonly because the day is already frozen by a paid pay run.
   * ⛔ The punch itself is still safely recorded either way; a failed recompute is counted here,
   * never thrown, never silently dropped (bible §15.6).
   */
  adjudicationFailed: number;
  /** `kind: 'frozen'` is the quiet, expected refusal; `'unexpected'` was logged and is raised in the lane health (T-663 S-04). */
  adjudicationFailures: { clientPunchId: string; detail: string; kind: AdjudicationFailureKind }[];
}

/**
 * T-663 S-13: `store_mismatch` has two different causes with different fixes (the check constraint on `reason_code` allows no third code without a migration, so the cause rides in the
 * detail): the TERMINAL is at another store than the event claims, or the PERSON's employment is at another store than the terminal. The lane health reads this marker.
 */
export const EMPLOYMENT_OTHER_STORE_DETAIL = 'The credential this event names belongs to an employment at a different store.';

/**
 * T-663 C3: an `internal_error` that Retry cannot cure (a data fault that fails identically every time, or a store with no attendance config for the day) keeps its code (the check
 * constraint allows no new one without a migration) and starts its detail with this marker. The lane health reads it: no Retry button, its own sentence, the marker not shown.
 */
export const INTERNAL_FINAL_MARK = '[will not pass on retry] ';

export type AdjudicationFailureKind = 'frozen' | 'unexpected';

/**
 * T-663 S-04: the punch is saved, only the recompute failed. A frozen-day refusal stays quiet (a replayed old punch on a paid day). Any other exception is a real fault
 * (a deadlock, a lost connection, a bug): it is logged here and the scheduler raises it as a failure of the run.
 */
export function describeAdjudicationFailure(err: unknown, clientPunchId: string): { detail: string; kind: AdjudicationFailureKind } {
  const detail = String(err).slice(0, 300);
  if (err instanceof FrozenDayError) return { detail, kind: 'frozen' };
  logger.error({ ...errorFields(err), clientPunchId }, 'ingest: day recompute failed after the punch was saved');
  return { detail, kind: 'unexpected' };
}

/** Ordinary device clock skew; beyond it the device is broken, not imprecise. Matches T-156. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Ingest a batch. Every event is attempted; **one bad event never stops the batch**, because a
 * single malformed document from one tablet must not hold up a whole store's day.
 *
 * ⭐ That promise is kept by a **savepoint per event**, not by the `try` alone — see the comment in
 * the loop for the failure that proved the difference.
 */
/** T-659 S2: what the face path needs from outside the database (the photo bucket). Tests pass an in-memory driver; the relay passes nothing and gets the house driver. */
export interface IngestDeps {
  storage?: StorageDriver;
  /** T-659 S4 fix pass: see `PhotoLedger`. The caller that owns the transaction creates one, passes it here, then calls `commit()` after the commit or `abandon()` if it failed. */
  photoLedger?: PhotoLedger;
  /** How a face event arrived. Default 'relay' (the Firestore inbox); the online route passes 'online'. Only 'online' can earn a 'matched' verdict. */
  faceVia?: FaceVia;
  /** Tests: the server's private seal key (default: the environment's). */
  faceSealPrivateKey?: string | null;
  /** Tests: the server clock for the nonce freshness check. */
  nowMs?: number;
}

export async function ingestEvents(
  tx: Tx,
  events: readonly unknown[],
  deps: IngestDeps = {},
): Promise<IngestReport> {
  const report: IngestReport = {
    seen: events.length,
    ingested: 0,
    alreadyProcessed: 0,
    quarantined: 0,
    healed: 0,
    refusedDiscarded: 0,
    byReason: {},
    processed: {},
    faceVerdicts: {},
    deferred: {},
    transient: {},
    refused: {},
    adjudicated: 0,
    adjudicationFailed: 0,
    adjudicationFailures: [],
  };

  for (const raw of events) {
    // ⭐ ONE SAVEPOINT PER EVENT — `tx.transaction()` is a nested transaction, which on Postgres is
    // a savepoint. It is what makes the promise above true.
    //
    // ⚠️ Found by T-183, in code T-182 shipped. The catch below contained a LOGIC error fine — a
    // bad method, an unknown terminal — because those are decided in TypeScript before any statement
    // runs. A DATABASE error is different: Postgres aborts the whole transaction on the first
    // failing statement, so the quarantine INSERT in the catch could not run either, and
    // `ingestEvents` THREW instead of quarantining. One tablet sending `employmentId: "y"` would
    // have taken a whole store's day of punches down with it — exactly the failure this ingestor
    // exists to prevent, hiding inside the code meant to prevent it.
    const photoMark = deps.photoLedger?.mark() ?? 0;
    try {
      const outcome = await tx.transaction((inner) => ingestOne(inner as Tx, raw, deps));
      if (outcome.kind === 'ingested') {
        report.ingested++;
        report.processed[outcome.clientPunchId] = outcome.punchId;
        if (outcome.faceVerdict) report.faceVerdicts[outcome.clientPunchId] = outcome.faceVerdict;
        if (outcome.healed) report.healed++;
        if (outcome.adjudicated) report.adjudicated++;
        if (outcome.adjudicationFailure) {
          report.adjudicationFailed++;
          report.adjudicationFailures.push({
            clientPunchId: outcome.clientPunchId,
            detail: outcome.adjudicationFailure.detail,
            kind: outcome.adjudicationFailure.kind,
          });
        }
      } else if (outcome.kind === 'already') {
        report.alreadyProcessed++;
        report.processed[outcome.clientPunchId] = outcome.punchId;
      } else if (outcome.kind === 'discarded') {
        report.refusedDiscarded++;
      } else if (outcome.kind === 'deferred') {
        report.deferred[outcome.clientPunchId] = outcome.detail;
      } else if (outcome.kind === 'refused') {
        report.refused[outcome.clientPunchId] = outcome.detail;
        if (outcome.hints) (report.refusedHints ??= {})[outcome.clientPunchId] = outcome.hints;
      } else {
        report.quarantined++;
        report.byReason[outcome.reason] = (report.byReason[outcome.reason] ?? 0) + 1;
      }
    } catch (error) {
      // ⛔ Even an unexpected failure is quarantined rather than lost. §5.4 rule 5.
      // The savepoint has already rolled back by the time we get here, so the OUTER transaction is
      // usable again and the write below actually happens — which is the whole point. Without it
      // this insert is itself refused with "current transaction is aborted", and the evidence is
      // lost along with the rest of the batch.
      // The savepoint rolled back: a photo copied to its canonical path inside it has no row behind it. Remove the copy; the intake object stays.
      await deps.photoLedger?.abandonFrom(photoMark);
      const event = raw as Partial<InboxEvent>;
      const failedPunchId = String(event?.clientPunchId ?? `unparseable-${Date.now()}-${Math.random()}`);
      // T-663 S-01: a fault that will pass on its own is NOT a verdict on the event. Quarantining it would stamp it processed and a good punch
      // would sit in the manager's queue for a database hiccup. Leave it undecided, say so, and let the next run read it again.
      // An event whose id cannot be read cannot be matched back to its document on the next run: it is quarantined below, never left (and never stamped processed with no trace).
      if (isTransientDbFault(error) && typeof event?.clientPunchId === 'string' && event.clientPunchId !== '') {
        logger.warn({ ...errorFields(error), clientPunchId: failedPunchId }, 'ingest: transient database fault, event left for the next run');
        report.transient[failedPunchId] = realReasonOf(error);
        continue;
      }
      logger.error({ ...errorFields(error), clientPunchId: failedPunchId }, 'ingest: event failed, quarantined as internal_error');
      await quarantine(tx, {
        // T-659 S2: a face event is stored without its passcodes and embedding.
        raw: redactFaceEvent(raw),
        clientPunchId: failedPunchId,
        reason: 'internal_error',
        // T-663 C3: a database fault that fails the same way every time (a bad value, a constraint) will not pass on Retry: the marker tells the lane health not to offer it.
        detail: `${isDeterministicDbFault(error) ? INTERNAL_FINAL_MARK : ''}${realReasonOf(error)}`.slice(0, 500),
      });
      report.quarantined++;
      report.byReason.internal_error = (report.byReason.internal_error ?? 0) + 1;
    }
  }

  return report;
}

type Outcome =
  | {
      kind: 'ingested';
      clientPunchId: string;
      punchId: string;
      healed: boolean;
      /** T-204/DEF-134 — see `IngestReport.adjudicated`. */
      adjudicated: boolean;
      /** Set only when the recompute failed. See `IngestReport.adjudicationFailed`. */
      adjudicationFailure: { detail: string; kind: AdjudicationFailureKind } | null;
      /** T-659 S2: set for a new face punch. */
      faceVerdict?: FaceVerdictWord;
    }
  | { kind: 'already'; clientPunchId: string; punchId: string }
  | { kind: 'discarded'; clientPunchId: string }
  /** T-659 S4: neither processed nor quarantined; the transport leaves the document and it is read again later. */
  | { kind: 'deferred'; clientPunchId: string; detail: string }
  /** T-659 S4: an ONLINE face punch refused outright (wrong passcode): nothing recorded, nothing parked, the person is told. */
  | { kind: 'refused'; clientPunchId: string; detail: string; hints?: { triesLeft?: number; waitSeconds?: number } }
  | { kind: 'quarantined'; reason: QuarantineReason };

async function ingestOne(tx: Tx, rawIn: unknown, deps: IngestDeps): Promise<Outcome> {
  // ---- 1. Shape ---------------------------------------------------------------------
  // T-659 S2: everything that can be stored from here on (a quarantine row) is the REDACTED copy of a face event: no passcodes, no embedding.
  let raw = redactFaceEvent(rawIn);
  let event = rawIn as Partial<InboxEvent>;
  const clientPunchId = typeof event?.clientPunchId === 'string' ? event.clientPunchId.trim() : '';
  if (!clientPunchId) {
    // Without the idempotency key there is nothing to key a quarantine row on either, so a
    // synthetic one is minted. ⚠️ It cannot heal — nothing will ever re-deliver under that id —
    // which is exactly why the key is required by the security rules before the write happens.
    await quarantine(tx, {
      raw,
      clientPunchId: `no-key-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      reason: 'malformed',
      detail: 'The event carries no clientPunchId, so it has no identity and cannot be deduplicated.',
    });
    return { kind: 'quarantined', reason: 'malformed' };
  }

  // ⛔ T-183 invariant 4. A manager already looked at this event, discarded it, and gave a reason.
  // Another delivery of the same key must not quietly resurrect it as a punch — the decision to
  // lose a shift is a human one, and re-running the checks after it would overturn that decision
  // on nobody's authority.
  const discarded = await inboxQuarantineRepo.findDiscarded(tx, clientPunchId);
  if (discarded) return { kind: 'discarded', clientPunchId };

  // T-659 S4: a face event's secrets are opened HERE (online: already in the request; relay: sealed, opened with the server key), before anything reads the passcode.
  const faceVia: FaceVia = deps.faceVia ?? 'relay';
  if (event?.method === 'face') {
    const opened = await openFaceEvent(rawIn as Record<string, unknown>, faceVia, deps.faceSealPrivateKey === undefined ? {} : { privateKey: deps.faceSealPrivateKey });
    if (opened.kind === 'defer') return deferFace(tx, rawIn, raw, clientPunchId, opened.detail);
    if (opened.kind === 'bad') return quarantineAnd(tx, raw, clientPunchId, 'malformed', opened.detail);
    event = opened.event as Partial<InboxEvent>;
    // T-761 (1.6): the redacted copy a quarantine keeps holds the claimed Employee ID (not a secret: the PIN, the embedding and the blob stay out), so a wrong offline PIN can still be shown to a manager.
    const claimed = (opened.event as { employeeId?: unknown }).employeeId;
    if (typeof claimed === 'string' && raw && typeof raw === 'object') raw = { ...(raw as Record<string, unknown>), claimedEmployeeId: claimed };
  }

  const missing = shapeErrors(event);
  if (missing) {
    return quarantineAnd(tx, raw, clientPunchId, 'malformed', missing);
  }

  const occurredAt = new Date(event.occurredAt as number);
  if (occurredAt.getTime() > Date.now() + FUTURE_TOLERANCE_MS) {
    return quarantineAnd(
      tx, raw, clientPunchId, 'future_timestamp',
      `Punched at ${occurredAt.toISOString()}, which is more than five minutes ahead of this server. ` +
        'The device clock is wrong.',
    );
  }

  // ---- 2. The terminal --------------------------------------------------------------
  const terminal = await clockTerminalsRepo.getTerminal(tx, String(event.deviceId));
  if (!terminal) {
    return quarantineAnd(tx, raw, clientPunchId, 'unknown_device',
      `No clock terminal ${event.deviceId}. It was never provisioned, or belongs to another org.`);
  }
  if (terminal.revokedAt) {
    return quarantineAnd(tx, raw, clientPunchId, 'revoked_device',
      `Terminal "${terminal.label}" was revoked on ${humanDate(toBusinessDate(terminal.revokedAt))} ` +
        `(${terminal.revokeReason}).`, terminal.storeId, terminal.id);
  }
  if (terminal.storeId !== event.storeId) {
    return quarantineAnd(tx, raw, clientPunchId, 'store_mismatch',
      `Terminal "${terminal.label}" belongs to another store than the one this event claims.`,
      terminal.storeId, terminal.id);
  }

  // ---- 3. The credential, resolved SERVER-SIDE ----------------------------------------
  //
  // ⭐⭐ This is what closes landmine #22. The device says what it scanned; the server says whose
  // it is.
  //
  // ⚠️ Resolved as of the punch's OWN timestamp, not as of now. A punch made at 14:00 on a card
  // revoked at 15:00 is valid — a real person with a live badge, before the revocation existed. It
  // is the same rule the kill switch below already follows (the config in force on the punch's own
  // shift day), so this module keeps one principle instead of two.
  //
  // ⛔ The converse is the half that matters: a badge revoked at 15:00 cannot punch at 15:01, even
  // from a terminal that has been offline for a week and still holds it in its mirror.
  // ⭐ T-659 S2 - the FACE path. A replay is answered BEFORE the passcode is checked (a re-delivery must not charge the throttle or re-verify), then the passcode names
  // the person (verified here, never on the device) and, for a manager override, the manager. A wrong passcode records nothing.
  const isFace = event.method === 'face';
  let overrideApproverId: string | null = null;
  let resolvedEmploymentId: string | null = null;
  if (isFace) {
    const already = await attendancePunchesRepo.findByClientPunchId(tx, clientPunchId);
    if (already) return { kind: 'already', clientPunchId, punchId: already.id };
    const pass = await resolveFacePasscodes(tx, {
      orgId: terminal.orgId,
      storeId: terminal.storeId,
      terminalId: terminal.id,
      passcode: String(event.facePasscode),
      overridePasscode: typeof event.overridePasscode === 'string' ? event.overridePasscode : null,
      employeeId: typeof event.employeeId === 'string' ? event.employeeId : null,
      overrideEmployeeId: typeof event.overrideEmployeeId === 'string' ? event.overrideEmployeeId : null,
    });
    if (!pass.ok) {
      // M6: a throttle pause is "slow down", not "wrong": the document stays and is read again after the cooldown. ONLINE the person is simply told; nothing is parked.
      // T-761 (C3): ONLINE, a try inside the short wait is answered at once ("wait a few seconds"); it is not queued. OFFLINE it is deferred like any throttle, and the relay retries it.
      if (pass.wait && faceVia === 'online') return { kind: 'refused', clientPunchId, detail: pass.sentence ?? pass.detail, hints: { ...(pass.waitSeconds !== undefined ? { waitSeconds: pass.waitSeconds } : {}) } };
      if (pass.retry) return deferFace(tx, rawIn, raw, clientPunchId, pass.detail, terminal.storeId, terminal.id);
      // T-761 (1.6b): past the claimed ID's daily ceiling nothing was checked; ONLINE the person is told, OFFLINE the event is parked unevaluated for the manager (the item itself was raised by the door).
      if (faceVia === 'online') return { kind: 'refused', clientPunchId, detail: pass.sentence ?? pass.detail, ...(pass.triesLeft !== undefined || pass.waitSeconds !== undefined ? { hints: { ...(pass.triesLeft !== undefined ? { triesLeft: pass.triesLeft } : {}), ...(pass.waitSeconds !== undefined ? { waitSeconds: pass.waitSeconds } : {}) } } : {}) };
      if (pass.ceiling) return quarantineAnd(tx, raw, clientPunchId, 'unknown_credential', `${claimedNote(event, pass.claimedId)}${pass.detail}`.slice(0, 500), terminal.storeId, terminal.id);
      // T-761 (1.6): a wrong offline PIN records nothing but is not lost: the row names the ID, the in/out and the time.
      if (pass.pinWrong && pass.claimedId) return quarantineAnd(tx, raw, clientPunchId, 'unknown_credential', `${claimedNote(event, pass.claimedId)}the PIN did not match`, terminal.storeId, terminal.id);
      return quarantineAnd(tx, raw, clientPunchId, 'unknown_credential', pass.detail, terminal.storeId, terminal.id);
    }
    overrideApproverId = pass.overrideApproverId;
    resolvedEmploymentId = pass.employmentId;
  }
  const credential = isFace
    ? null
    : await attendanceCredentialsRepo.resolveCredentialAt(tx, {
        storeId: terminal.storeId,
        kind: event.credentialKind as CredentialKind,
        ref: String(event.credentialRef),
        at: occurredAt,
      });
  if (!isFace && !credential) {
    return quarantineAnd(tx, raw, clientPunchId, 'unknown_credential',
      `No ${event.credentialKind} credential at this store was live at ${occurredAt.toISOString()}. ` +
        'It may not be enrolled yet, or it may have been revoked before the punch was made.',
      terminal.storeId, terminal.id);
  }

  const employment = await employmentRepo.getEmployment(tx, (resolvedEmploymentId ?? credential?.employmentId) as string);
  if (!employment || employment.endedOn !== null) {
    return quarantineAnd(tx, raw, clientPunchId, 'unknown_credential',
      'That credential resolves to an employment that has ended. The badge outlived the job — ' +
        'revoke it.', terminal.storeId, terminal.id);
  }
  if (employment.storeId !== terminal.storeId) {
    return quarantineAnd(tx, raw, clientPunchId, 'store_mismatch',
      EMPLOYMENT_OTHER_STORE_DETAIL,
      terminal.storeId, terminal.id);
  }

  // ---- 4. The kill switch, read from the config IN FORCE ON THE PUNCH'S OWN DAY -------
  //
  // ⭐ Re-checked on EVERY event, replays included. v1's `assertMethodEnabled` carries the scar:
  // the check "was previously skippable by supplying atMs", so a backdated replay could use a
  // method an admin had disabled.
  const shiftDay = toShiftDay(occurredAt);
  const config = await attendanceConfigRepo.findForDay(tx, terminal.storeId, shiftDay);
  if (!config) {
    return quarantineAnd(tx, raw, clientPunchId, 'internal_error',
      `${INTERNAL_FINAL_MARK}No attendance config governed ${shiftDay} at this store, so no punch can be judged against it.`,
      terminal.storeId, terminal.id);
  }
  const method = event.method as PunchMethod;
  if (!methodEnabled(method, config)) {
    return quarantineAnd(tx, raw, clientPunchId, 'method_disabled',
      `"${method}" clock-in was switched off for this store on ${shiftDay}.`,
      terminal.storeId, terminal.id);
  }

  // ---- 4b. T-635 S2: a slicer tap from someone who is not a slicer is stored as REGULAR (BOSS, 25 Nov) ------
  // A wrong tap must never zero a regular staff member's daily pay. The person has to hold the Slicer position at this store on the punch's own shift day.
  let workedAs: 'slicer' | 'regular' | null = event.workedAs === 'slicer' || event.workedAs === 'regular' ? event.workedAs : null;
  if (workedAs === 'slicer' && !(await productionRepo.slicerEmploymentOn(tx, employment.orgId, employment.personId, employment.storeId, shiftDay))) {
    logger.warn({ clientPunchId, employmentId: employment.id, shiftDay }, 'ingest: a slicer clock-in from someone without the Slicer position was stored as regular');
    workedAs = 'regular';
  }

  // ---- 5. Record ---------------------------------------------------------------------
  const { punch, alreadyProcessed } = await recordPunch(tx, {
    clientPunchId,
    employmentId: employment.id,
    occurredAt,
    method,
    assertedIntent: event.assertedIntent as PunchIntent,
    workedAs,
    source: 'offline_replay',
    deviceId: terminal.id,
  });

  // T-659 S2: the verdict row, the photo and a possible auto template belong to a NEW punch only (a replay was answered above).
  let faceVerdict: FaceVerdictWord | undefined;
  if (isFace && !alreadyProcessed) {
    const outcome = await recordFacePunchOutcome(
      tx,
      {
        orgId: employment.orgId,
        storeId: terminal.storeId,
        terminalId: terminal.id,
        clientPunchId,
        punchId: punch.id,
        personId: employment.personId,
        shiftDay,
        overrideApproverId,
        event: event as Record<string, unknown>,
        via: faceVia,
        ...(deps.nowMs !== undefined ? { nowMs: deps.nowMs } : {}),
      },
      { ...(deps.storage ? { storage: deps.storage } : {}), ...(deps.photoLedger ? { photoLedger: deps.photoLedger } : {}) },
    );
    faceVerdict = outcome.verdict;
  }

  // DEF-1077: a pasted-token tablet never goes through exchangeClockToken, so activate it on its first verified punch.
  if (!terminal.activatedAt) {
    await activateTerminal(tx, { terminalId: terminal.id });
  }
  await clockTerminalsRepo.touchLastSeen(tx, terminal.id, new Date());

  // ⭐ If this event was previously stuck, it just healed — with no human action. That is the
  // difference between a quarantine and a dead letter.
  const healed = await inboxQuarantineRepo.resolveIngested(tx, clientPunchId);

  // ⭐⭐ T-204/DEF-134: this is the ONLY place in the running system that computes an
  // `attendance_days` row for a day nobody has touched before — the ingestor is where a punch
  // first lands, so it is also where the day it belongs to should first get computed.
  //
  // ⛔ Gated on `!alreadyProcessed` — a REPLAY must not re-adjudicate. The day was already
  // computed when the punch first arrived, and `adjudicateDay` refuses to recompute a FROZEN day
  // (one already locked into a pay run). A redelivered old punch must never throw on a day
  // payroll has already closed — it must just quietly do nothing more, exactly like the rest of
  // this function's replay handling.
  let adjudicated = false;
  let adjudicationFailure: { detail: string; kind: AdjudicationFailureKind } | null = null;
  if (!alreadyProcessed) {
    try {
      // ⭐ ANOTHER SAVEPOINT — same reasoning as the outer loop's own comment in `ingestEvents`:
      // `adjudicateDay` touches the database, and a thrown error already aborts the enclosing
      // transaction on Postgres. Without this nested savepoint, a frozen-day refusal here would
      // abort the SAME transaction `recordPunch` just committed within, discarding the punch that
      // was correctly recorded a moment ago. The punch write must survive even when the recompute
      // doesn't — `tx.transaction()` is a SAVEPOINT (as it already is one level up), so the outer
      // transaction stays usable after this one rolls back.
      await tx.transaction((inner) =>
        adjudicateDay(inner as Tx, { employmentId: employment.id, shiftDay, onOverlap: 'flag' }), // T-710 F2: a punch is a fact; an overlap with the other store flags the day for review instead of crediting it
      );
      adjudicated = true;
    } catch (error) {
      // Not fatal to the punch — it is already safely recorded. Counted, not thrown, not
      // silently dropped either (bible §15.6). Frozen = quiet; anything else is logged (T-663 S-04).
      adjudicationFailure = describeAdjudicationFailure(error, clientPunchId);
    }
  }

  return alreadyProcessed
    ? { kind: 'already', clientPunchId, punchId: punch.id }
    : { kind: 'ingested', clientPunchId, punchId: punch.id, healed, adjudicated, adjudicationFailure, ...(faceVerdict ? { faceVerdict } : {}) };
}

/** "ID 12 tried to clock in at 08:02; " - the claimed ID, the in/out intent and the device time of an offline punch whose PIN did not match. No secret is in it. */
function claimedNote(event: Partial<InboxEvent>, claimedId: string | undefined): string {
  if (!claimedId) return '';
  const at = typeof event.occurredAt === 'number' ? formatBusinessDateTime(new Date(event.occurredAt), { timeStyle: 'short' }) : 'an unreadable time';
  return `ID ${Number(claimedId)} tried to clock ${event.assertedIntent === 'out' ? 'out' : 'in'} at ${at}; `;
}

function shapeErrors(event: Partial<InboxEvent>): string | null {
  const problems: string[] = [];
  if (typeof event.occurredAt !== 'number' || !Number.isFinite(event.occurredAt)) {
    problems.push('occurredAt is not a timestamp');
  }
  if (typeof event.deviceId !== 'string' || !event.deviceId) problems.push('deviceId is missing');
  if (typeof event.storeId !== 'string' || !event.storeId) problems.push('storeId is missing');
  const faceEvent = event.method === 'face';
  if (faceEvent) {
    // T-659 S2: a face punch carries the passcode (facePasscode), not a scanned credential; credentialKind is the word 'face' and credentialRef a fixed placeholder.
    if (event.credentialKind !== 'face') problems.push('a face punch carries credentialKind "face"');
    const faceProblems = faceEventErrors(event as Record<string, unknown>);
    if (faceProblems) problems.push(faceProblems);
  } else if (!CREDENTIAL_KINDS.includes(event.credentialKind as CredentialKind)) {
    problems.push(
      `credentialKind "${String(event.credentialKind)}" is not one of ${CREDENTIAL_KINDS.join(', ')}`,
    );
  }
  if (!faceEvent && (typeof event.credentialRef !== 'string' || !event.credentialRef)) {
    problems.push('credentialRef is missing — the event says nothing was scanned');
  }
  if (!PUNCH_METHODS.includes(event.method as PunchMethod)) {
    problems.push(`method "${String(event.method)}" is not one of ${PUNCH_METHODS.join(', ')}`);
  } else if (!faceEvent && METHOD_CREDENTIAL[event.method as PunchMethod] !== event.credentialKind) {
    // ⛔ A device cannot file a `manual` entry — that is a back-office act with a named human
    // behind it (T-156) — and it cannot file a `face` punch either, because face templates are
    // never mirrored (bible §5.3), so no device can have matched one locally. Both map to null
    // above and are refused here rather than silently accepted with a credential they cannot have.
    problems.push(
      `method "${String(event.method)}" cannot carry a ${String(event.credentialKind)} credential`,
    );
  }
  if (!PUNCH_INTENTS.includes(event.assertedIntent as PunchIntent)) {
    problems.push(`assertedIntent "${String(event.assertedIntent)}" is not recognised`);
  }
  // T-635 S2: absent (or null) is fine and means regular; a value that is neither word is a malformed event, quarantined like any other.
  if (event.workedAs !== undefined && event.workedAs !== null && event.workedAs !== 'slicer' && event.workedAs !== 'regular') {
    problems.push(`workedAs "${String(event.workedAs)}" is not recognised`);
  }
  return problems.length ? problems.join('; ') : null;
}

function methodEnabled(method: PunchMethod, config: { credentialNfc: boolean; credentialFingerprint: boolean; credentialFace: boolean }): boolean {
  // ⭐ `manual` is a back-office entry by a manager, not a terminal credential, and has no switch.
  if (method === 'manual') return true;
  if (method === 'fingerprint') return config.credentialFingerprint;
  if (method === 'face') return config.credentialFace;
  // `nfc` and `qr` are both the CARD, which is one operational thing with one switch.
  return config.credentialNfc;
}

/**
 * T-659 S4 fix pass: when the face event reached the inbox, for the deferral cap. The relay stamps `receivedAt` (the Firestore create time); failing that, `expireAt` is the tablet's write time plus the TTL.
 * Null when it is missing (the event then simply stays deferred; the expiry backstop still removes it).
 */
function faceReceivedAtMs(rawIn: unknown): number | null {
  const d = rawIn as { expireAt?: unknown; receivedAt?: unknown } | null;
  // The relay's own read stamps the document's server create time here (a tablet cannot write this key); it is the true arrival time, even for a punch queued offline for days.
  if (typeof d?.receivedAt === 'number' && Number.isFinite(d.receivedAt)) return d.receivedAt;
  const e = d?.expireAt as { toMillis?: () => number } | Date | number | null | undefined;
  let expireMs: number | null = null;
  if (e instanceof Date) expireMs = e.getTime();
  else if (typeof e === 'number') expireMs = e;
  else if (e && typeof e.toMillis === 'function') expireMs = e.toMillis();
  if (expireMs !== null && Number.isFinite(expireMs)) return expireMs - FACE_INBOX_TTL_DAYS * 86_400_000;
  // No `occurredAt` fallback: the device clock is the tablet's, and an offline punch is legitimately old when it arrives. No write time, no cap (the expiry backstop still applies).
  return null;
}

/** A face event may be deferred for at most 24 hours; after that it is quarantined (reason 'face_deferred_too_long') so a manager sees it, and the relay stops re-reading it. */
async function deferFace(tx: Tx, rawIn: unknown, raw: unknown, clientPunchId: string, detail: string, storeId?: string, deviceId?: string): Promise<Outcome> {
  const receivedAt = faceReceivedAtMs(rawIn);
  if (receivedAt !== null && Date.now() - receivedAt > FACE_DEFER_MAX_MS) {
    return quarantineAnd(tx, raw, clientPunchId, 'face_deferred_too_long', `Deferred for more than 24 hours (${detail}).`.slice(0, 500), storeId, deviceId);
  }
  return { kind: 'deferred', clientPunchId, detail };
}

async function quarantineAnd(
  tx: Tx,
  raw: unknown,
  clientPunchId: string,
  reason: QuarantineReason,
  detail: string,
  storeId?: string,
  deviceId?: string,
): Promise<Outcome> {
  await quarantine(tx, { raw, clientPunchId, reason, detail, storeId, deviceId });
  return { kind: 'quarantined', reason };
}

/**
 * Insert, or bump an existing row. ⭐ Keyed on `clientPunchId`, so a device that keeps re-sending a
 * doomed event produces ONE row with a rising `attempts` rather than a growing pile — and the same
 * key is what lets it heal later.
 */
async function quarantine(
  tx: Tx,
  input: {
    raw: unknown;
    clientPunchId: string;
    reason: QuarantineReason;
    detail: string;
    storeId?: string;
    deviceId?: string;
  },
): Promise<void> {
  await inboxQuarantineRepo.upsertQuarantine(tx, {
    orgId: await currentOrg(tx),
    storeId: input.storeId ?? null,
    clientPunchId: input.clientPunchId,
    deviceId: input.deviceId ?? null,
    rawEvent: input.raw,
    reasonCode: input.reason,
    reasonDetail: input.detail,
  });
}

async function currentOrg(tx: Tx): Promise<string> {
  const r = (await tx.execute(sql`select app_current_org() as org`)) as unknown as { org: string }[];
  return String(r[0]!.org);
}

/**
 * T-663 C2: an event a TEMPORARY database fault has stopped on `TRANSIENT_PASS_LIMIT` runs in a row is not going to pass on its own. It is quarantined (reason `internal_error`:
 * the check constraint on `reason_code` allows no new code without a migration) with a detail that begins `transient_exhausted`, so a manager sees it and the relay stops re-reading it.
 */
export const TRANSIENT_PASS_LIMIT = 5;
export const TRANSIENT_EXHAUSTED = 'transient_exhausted';
export async function quarantineTransientExhausted(tx: Tx, raw: unknown, clientPunchId: string, passes: number, lastReason: string): Promise<void> {
  await quarantine(tx, {
    raw: redactFaceEvent(raw),
    clientPunchId,
    reason: 'internal_error',
    detail: `${TRANSIENT_EXHAUSTED}: the database was temporarily unavailable on ${passes} runs in a row (last: ${lastReason})`.slice(0, 500),
  });
}
