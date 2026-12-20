/**
 * The ONLINE face punch (T-659 S4, BOSS ruling H2). The clock tablet POSTs the punch to `/api/clock/face/punch` with its terminal ID token and the secrets (passcode(s), embedding,
 * challenge facts) in the request body. They are verified HERE, directly, in one transaction, and are never written to Firestore or IndexedDB: nothing is parked, so there is nothing
 * to harvest or replay. This is the only path on which a punch can earn 'matched' (see `recordFacePunchOutcome`): it is the one where the server's own clock saw the challenge nonce
 * come back inside its freshness window.
 *
 * It is the SAME ingestor the offline relay uses (`ingestEvents`), driven with `faceVia: 'online'` - one place decides a punch, so a rule cannot be fixed on one path and forgotten on
 * the other. What differs: a wrong passcode is answered to the person ("that did not work") instead of being parked in the quarantine, and a throttle pause is answered as a pause
 * (the tablet then seals the punch and queues it, and the relay retries it after the cooldown).
 */
import { CLOCK_ID_PAUSED, CLOCK_PASSCODE_PAUSED, CLOCK_PASSCODE_REFUSED, resolveClockTerminal } from '@shareat/auth';
import { PIN_MISS_WAIT_SENTENCE } from '@shareat/core/pin-rules';
import { withOrgPrincipal } from '@shareat/db';
import { ingestEvents, type FaceVerdictWord, type IngestDeps } from '../sync/ingestor';
import { createPhotoLedger, FACE_SEALED_KEYS } from './face-clock';

export type OnlineFacePunchResult =
  /** Recorded. `verdict` is the word the TABLET that is standing there is told (matched / flagged / no_face / override); `null` for a re-delivery of a punch already recorded. */
  | { ok: true; verdict: FaceVerdictWord | null }
  /** `triesLeft` / `waitSeconds` (T-761 C3): the server's numbers behind the sentence, for a screen that counts down. */
  | { ok: false; kind: 'wrong_passcode' | 'paused' | 'rejected' | 'terminal'; message: string; triesLeft?: number; waitSeconds?: number };

/** The plaintext fields of the request body the route accepts. Anything else is dropped: a client cannot name its own `deviceId`, `storeId`, `method`... */
const BODY_KEYS = ['clientPunchId', 'occurredAt', 'assertedIntent', 'workedAs', 'hasPhoto', ...FACE_SEALED_KEYS] as const;

export async function recordOnlineFacePunch(
  input: { terminalId: string; storeId: string; body: Record<string, unknown> },
  deps: Pick<IngestDeps, 'storage' | 'nowMs'> = {},
): Promise<OnlineFacePunchResult> {
  const found = await resolveClockTerminal(null, { deviceId: input.terminalId, storeId: input.storeId });
  if (!found) return { ok: false, kind: 'terminal', message: 'This tablet is not set up for clocking. Ask your manager.' };
  // deviceId / storeId come from the VERIFIED token, never from the body; method and the placeholder credential are fixed.
  const event: Record<string, unknown> = { deviceId: input.terminalId, storeId: input.storeId, method: 'face', credentialKind: 'face', credentialRef: 'face' };
  for (const k of BODY_KEYS) if (input.body[k] !== undefined) event[k] = input.body[k];
  const id = typeof event.clientPunchId === 'string' ? event.clientPunchId : '';

  const photoLedger = createPhotoLedger();
  let report: Awaited<ReturnType<typeof ingestEvents>>;
  try {
    report = await withOrgPrincipal(found.orgId, (tx) => ingestEvents(tx, [event], { faceVia: 'online', photoLedger, ...deps }));
  } catch (err) {
    await photoLedger.abandon();
    throw err;
  }
  await photoLedger.commit();
  if (report.ingested === 1) return { ok: true, verdict: report.faceVerdicts[id] ?? null };
  if (report.alreadyProcessed === 1) return { ok: true, verdict: null };
  const refused = report.refused[id];
  // T-761: a refusal the person must read in other words (the claimed ID's daily ceiling: nothing was checked) is not a wrong PIN and must not make the tablet queue the punch.
  if (refused === CLOCK_ID_PAUSED) return { ok: false, kind: 'rejected', message: CLOCK_ID_PAUSED };
  const hints = report.refusedHints?.[id];
  // T-761 (C3): a try inside the short wait is told to wait and is NOT queued (the tablet queues only 'paused' and 'offline').
  if (refused === PIN_MISS_WAIT_SENTENCE) return { ok: false, kind: 'rejected', message: PIN_MISS_WAIT_SENTENCE, ...(hints?.waitSeconds !== undefined ? { waitSeconds: hints.waitSeconds } : {}) };
  if (refused !== undefined) {
    return { ok: false, kind: 'wrong_passcode', message: refused.startsWith(CLOCK_PASSCODE_REFUSED) ? refused : CLOCK_PASSCODE_REFUSED, ...(hints?.triesLeft !== undefined ? { triesLeft: hints.triesLeft } : {}), ...(hints?.waitSeconds !== undefined ? { waitSeconds: hints.waitSeconds } : {}) };
  }
  if (report.transient[id] !== undefined) return { ok: false, kind: 'rejected', message: 'The server was busy and did not record this clock-in. Try again in a moment.' };
  if (report.deferred[id] !== undefined) return { ok: false, kind: 'paused', message: CLOCK_PASSCODE_PAUSED };
  return { ok: false, kind: 'rejected', message: 'This clock-in could not be recorded. Ask your manager.' };
}
