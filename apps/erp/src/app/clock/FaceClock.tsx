'use client';
// busiest-first: the keypad is the whole screen until a passcode is typed, then the camera step, then the result; one operator flow, no side cards. (T-683)

/**
 * T-761 S1: the keypad asks the Employee ID first, then the PIN (the ID says who, the PIN proves it; a PIN alone finds nobody). The camera is never required: on every "no camera" stage, and on a plain
 * "Use ID and PIN" button under the camera, the person finishes without a face and the punch lands on the manager's check list as "ID and PIN only".
 *
 * The clock terminal in FACE mode: passcode keypad -> "who is this" (online) -> one random camera step -> automatic capture -> queued punch. T-659 S2.
 * Spec: C:/shareat/659-spec.md S2. Tablet-first: the keypad keys are 64 px, the sentence is read from arm's length, and there is no shutter button and no gallery.
 *
 * ⛔ Same rule as the rest of `/clock`: NOTHING here may import the server (`apps/erp/tests/clock-route-is-client-only.test.ts` walks this file too). The online calls are plain `fetch`es
 * to this app's routes (`face/api.ts`, `face/online.ts`).
 *
 * The passcode is never checked on the device (no hash lives here). T-659 S4 (BOSS H2): ONLINE the punch is POSTed to `/api/clock/face/punch` and the server verifies it directly; nothing is
 * parked. OFFLINE the passcode(s) and the embedding are SEALED to the server public key and only the ciphertext is queued (IndexedDB) and filed (Firestore): there is never a clear
 * passcode or face vector at rest on the tablet or in the inbox. A wrong passcode records nothing. The face is the second factor and only ever FLAGS a punch: the person is told "your
 * manager will check this photo", never a score, and is never blocked. The manager-run ENROLMENT lives in `FaceEnrol.tsx` (online only).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ref as storageRef, uploadBytes } from 'firebase/storage';
import { terminalFirebase, terminalStorage } from '../../lib/terminal/firebase';
import { isNetworkFailure, withinTokenWait } from '../../lib/terminal/identity';
import { PHOTO_CAPTURE_OFF_LINE } from '../../lib/terminal/face/photo-bucket';
import { mintClientPunchId, mustChooseWorkedAs, writeFacePunch, type FacePunchEvent, type MirroredRoster, type PunchIntent, type WorkedAs } from '../../lib/terminal/lane';
import { CHALLENGE_SENTENCE, ChallengeTracker, type ChallengeKind } from '../../lib/terminal/face/challenge';
import { beginFaceClockRemote, localChallenge, type BeginAnswer } from '../../lib/terminal/face/api';
import { loadFaceEngine, type FaceEngine } from '../../lib/terminal/face/engine';
import { captureFaceJpeg } from '../../lib/terminal/face/photo';
import { fetchSealKey, postFacePunch } from '../../lib/terminal/face/online';
import { cacheSealKey, cachedSealKey, sealFaceSecrets, type FaceSecrets } from '../../lib/terminal/face/seal';
import { FaceEnrol } from './FaceEnrol';
import { UploadError, classifyUploadError, flushQueue, indexedDbQueueStore } from '../../lib/terminal/face/queue';
import { Banner, Button } from '@/components/ui';
import { IdPinPad, Keypad } from './Keypad';
import { PIN_MISS_WAIT_SECONDS, staffNumberKey } from '@shareat/core/pin-rules';
import { waitFromNow } from '../../lib/pin-wait';

export { IdPinPad, Keypad };

const clockText = (ms: number): string => new Date(ms).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });

/** The lines a person reads. Plain words, no scores. */
export const FACE_LINES = {
  plain: (intent: PunchIntent, at: string) => `Clocked ${intent}. ${at}`,
  matched: (intent: PunchIntent, name: string, at: string) => `Clocked ${intent}, ${name}. ${at}`,
  flagged: (intent: PunchIntent) => `Clocked ${intent}. Your manager will check this photo.`,
  override: (intent: PunchIntent, name: string, at: string) => `Clocked ${intent}, ${name}. ${at}. Your manager approved this.`,
  askManager: 'Ask your manager',
  idPin: (intent: PunchIntent) => `Clocked ${intent} with your ID and PIN. Your manager will check this.`,
} as const;

/** T-774 S3: an expired ID token cannot be refreshed with no internet, even while the browser still says online. Null = carry on offline; any other failure is thrown, so a disabled tablet never says "Saved". */
async function tokenOrNull(getIdToken: () => Promise<string>): Promise<string | null> {
  try {
    return await withinTokenWait(getIdToken());
  } catch (err) {
    if (isNetworkFailure(err)) return null;
    throw err;
  }
}

const SIGN_IN_FAILED = 'This tablet could not check its sign-in. Ask a manager.';

// ── The camera step ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Captured {
  embedding: number[] | null;
  quality: number;
  photo: Blob | null;
  startedAt: number;
  completedAt: number;
}

export function CameraStep({
  kind,
  seconds,
  engine,
  onCaptured,
  onTimeout,
  onUnavailable,
  onNoFace,
}: {
  kind: ChallengeKind;
  seconds: number;
  engine: Promise<FaceEngine>;
  onCaptured: (c: Captured) => void;
  onTimeout: () => void;
  onUnavailable: () => void;
  /** T-761: finish with the Employee ID and PIN alone (no face). Shown as a plain button under the camera. */
  onNoFace?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [left, setLeft] = useState(seconds);
  const [phase, setPhase] = useState<'starting' | 'running'>('starting');
  const startedRef = useRef(0);
  const callbacks = useRef({ onCaptured, onTimeout, onUnavailable });
  callbacks.current = { onCaptured, onTimeout, onUnavailable };

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    void (async () => {
      const el = video.current;
      if (!el) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      } catch {
        if (!stopped) callbacks.current.onUnavailable();
        return;
      }
      if (stopped) return stream.getTracks().forEach((t) => t.stop());
      el.srcObject = stream;
      let eng: FaceEngine;
      try {
        await el.play();
        eng = await engine;
      } catch {
        if (!stopped) callbacks.current.onUnavailable();
        return;
      }
      const tracker = new ChallengeTracker(kind, seconds, Date.now());
      startedRef.current = tracker.startedAtMs;
      setPhase('running');
      while (!stopped) {
        const st = tracker.feed(await eng.read(el), Date.now());
        if (stopped) return;
        if (st.state === 'failed') return callbacks.current.onTimeout();
        if (st.state === 'done') {
          // The frame that completed the challenge IS the capture: its embedding, and its face cropped to a small JPEG.
          const described = await eng.describe(el);
          const photo = described ? await captureFaceJpeg(el, described.box) : null;
          if (stopped) return;
          return callbacks.current.onCaptured({ embedding: described?.embedding ?? null, quality: described?.quality ?? 0, photo, startedAt: tracker.startedAtMs, completedAt: st.at });
        }
        setHint(st.hint);
        await new Promise((r) => requestAnimationFrame(() => r(null)));
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [engine, kind, seconds]);

  useEffect(() => {
    if (phase !== 'running') return;
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil(seconds - (Date.now() - startedRef.current) / 1000))), 250);
    return () => clearInterval(t);
  }, [phase, seconds]);

  return (
    <div className="mx-auto w-full max-w-md space-y-4">
      <p className="text-center text-2xl font-semibold leading-snug" aria-live="polite">
        {phase === 'starting' ? 'Getting the camera ready…' : CHALLENGE_SENTENCE[kind]}
      </p>
      <div className="relative overflow-hidden rounded-xl border border-neutral-300 bg-black dark:border-neutral-700">
        <video ref={video} playsInline muted autoPlay className="aspect-[4/3] w-full object-cover [transform:scaleX(-1)]" />
        {phase === 'running' && (
          <div className="absolute inset-x-0 bottom-0 h-2 bg-neutral-800" role="progressbar" aria-label="Time left" aria-valuemin={0} aria-valuemax={seconds} aria-valuenow={left}>
            <div className="h-full bg-green-500 transition-[width] duration-200" style={{ width: `${(left / seconds) * 100}%` }} />
          </div>
        )}
      </div>
      <p className="min-h-6 text-center text-sm text-neutral-600 dark:text-neutral-400">{hint ?? (phase === 'running' ? `${left} seconds left` : '')}</p>
      {onNoFace && (
        <Button type="button" variant="secondary" icon={null} onClick={onNoFace} title="Use PIN, not the camera" aria-label="Use PIN, not the camera" className="min-h-12 w-full justify-center">
          Use PIN
        </Button>
      )}
    </div>
  );
}

// ── The whole flow ───────────────────────────────────────────────────────────────────────────────────────────────────────────
type Stage =
  | { s: 'keypad'; error: string | null }
  | { s: 'checking' }
  /** No answer from the server, so the tablet does not guess: the person says in or out. */
  | { s: 'which'; employeeId: string; passcode: string }
  | { s: 'asking'; name: string | null; employeeId: string; passcode: string; answer: BeginAnswer | null }
  | { s: 'camera'; employeeId: string; passcode: string; answer: BeginAnswer | null; intent: PunchIntent; workedAs?: WorkedAs; name: string | null }
  | { s: 'timeout'; employeeId: string; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs }
  | { s: 'nocamera'; employeeId: string; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs; why: 'camera' | 'not_enrolled' | 'engine' | 'sealed' }
  | { s: 'manager'; employeeId: string; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs; error: string | null }
  | { s: 'enrol' }
  | { s: 'done'; intent: PunchIntent; name: string | null; at: string; line: 'matched' | 'flagged' | 'override' | 'queued' | 'idpin' };

export interface FaceClockProps {
  deviceId: string;
  storeId: string;
  online: boolean;
  roster: MirroredRoster[];
  /** Staff codes of people on shift right now (from the mirrored day feed): decides clock in or clock out, as the badge path does. The server names the person by employment id; the roster maps it to a code. */
  onShiftCodes: ReadonlySet<string>;
  getIdToken: () => Promise<string>;
  /** How many face punches wait on this device (photo not yet sent). */
  onQueueSize?: (n: number) => void;
  /** The private bucket for selfies, named by the SERVER (never NEXT_PUBLIC_*). `null`: face capture is off on this page, and the punch goes by PIN only. */
  photoBucket: string | null;
  /** True while someone is part way through, so a held app update does not reload under them. */
  onBusy?: (busy: boolean) => void;
}

export function FaceClock({ deviceId, storeId, online, roster, onShiftCodes, getIdToken, onQueueSize, photoBucket, onBusy }: FaceClockProps) {
  const [stage, setStage] = useState<Stage>({ s: 'keypad', error: null });
  // T-761 (C3): after a wrong try the pads are disabled for the server's short wait (the server refuses a try inside it anyway).
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const startWait = (seconds: number | undefined) => {
    if (seconds !== undefined) setWaitUntil(waitFromNow(seconds));
  };
  const [engineState, setEngineState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const engine = useRef<Promise<FaceEngine> | null>(null);
  const flushing = useRef(false);
  /** One passcode entry is one attempt: one punch id, sent at most once. */
  const attempt = useRef<{ clientPunchId: string; sent: boolean } | null>(null);

  useEffect(() => {
    onBusy?.(stage.s !== 'keypad');
  }, [stage.s, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);

  // Load the models once per page session, at mount, so the first person does not wait for them.
  useEffect(() => {
    engine.current = loadFaceEngine();
    engine.current.then(() => setEngineState('ready')).catch(() => setEngineState('failed'));
  }, []);

  const flush = useCallback(async () => {
    if (flushing.current) return;
    flushing.current = true;
    try {
      await flushQueue({
        store: indexedDbQueueStore,
        online: () => navigator.onLine,
        uploadPhoto: async (id, blob) => {
          if (!photoBucket) throw new UploadError('permanent', 'photo capture is off');
          try {
            await uploadBytes(storageRef(terminalStorage(photoBucket), `punch-photos/${deviceId}/${id}.jpg`), blob, { contentType: 'image/jpeg' });
          } catch (err) {
            throw new UploadError(classifyUploadError(err, navigator.onLine), String(err));
          }
        },
        fileEvent: (e) => {
          void writeFacePunch(terminalFirebase().db, e).catch(() => undefined);
        },
      });
    } finally {
      flushing.current = false;
      onQueueSize?.((await indexedDbQueueStore.list()).length);
    }
  }, [deviceId, onQueueSize, photoBucket]);

  useEffect(() => {
    void flush();
    const t = setInterval(() => void flush(), 20_000);
    const again = () => void flush();
    window.addEventListener('online', again);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', again);
    };
  }, [flush]);

  // Keep the server public key (for sealing offline punches) fresh whenever the tablet is online. A public key is not a secret; it is only cached so a tablet that is offline right now can still seal.
  useEffect(() => {
    if (!online) return;
    let live = true;
    void (async () => {
      const token = await tokenOrNull(getIdToken).catch(() => null);
      const key = token ? await fetchSealKey(token) : null;
      if (live && key) cacheSealKey(key);
    })();
    return () => {
      live = false;
    };
  }, [online, getIdToken]);

  // A question nobody answers records nothing and says so.
  useEffect(() => {
    if (stage.s !== 'which' && stage.s !== 'asking') return;
    const t = setTimeout(() => setStage({ s: 'keypad', error: 'No choice was made, so nothing was recorded. Type your Employee ID again.' }), 30_000);
    return () => clearTimeout(t);
  }, [stage]);

  // The result screen clears itself, so the next person starts at the keypad.
  useEffect(() => {
    if (stage.s !== 'done') return;
    const t = setTimeout(() => setStage({ s: 'keypad', error: null }), 6000);
    return () => clearTimeout(t);
  }, [stage]);

  const rosterByEmployment = useCallback((employmentId: string | null) => (employmentId ? roster.find((r) => r.employmentId === employmentId) : undefined), [roster]);

  /**
   * Record the punch and show the result. ONLINE: upload the photo to the write-only intake folder, then POST the punch (the server verifies the passcode and decides the verdict; nothing is
   * parked, nothing secret is stored here). If the server cannot be reached, or the pad is paused, SEAL the secrets and queue only the ciphertext. A wrong passcode is told to the person
   * and records nothing. Never waits on a network that is not there: offline goes straight to the sealed queue.
   */
  const record = useCallback(
    async (clientPunchId: string, input: {
      employeeId: string;
      passcode: string;
      intent: PunchIntent;
      workedAs?: WorkedAs;
      name: string | null;
      answer: BeginAnswer | null;
      captured: Captured | null;
      overridePasscode?: string;
      overrideEmployeeId?: string;
    }) => {
      // No private bucket: face capture is off, so the selfie and the face vector are dropped here and the punch goes by passcode only.
      const c = photoBucket || !input.captured ? input.captured : { ...input.captured, photo: null, embedding: null, quality: 0 };
      const occurredAt = c?.completedAt ?? Date.now();
      const secrets: FaceSecrets = {
        facePasscode: input.passcode,
        employeeId: input.employeeId,
        ...(input.overridePasscode ? { overridePasscode: input.overridePasscode, ...(input.overrideEmployeeId ? { overrideEmployeeId: input.overrideEmployeeId } : {}) } : {}),
        ...(c?.embedding ? { faceEmbedding: c.embedding, faceQuality: c.quality } : {}),
        ...(input.answer ? { challengeKind: input.answer.challenge.kind, challengeNonce: input.answer.challenge.nonce } : {}),
        ...(c ? { challengeStartedAt: c.startedAt, challengeCompletedAt: c.completedAt } : {}),
      };
      const plain = { clientPunchId, occurredAt, assertedIntent: input.intent, ...(input.workedAs ? { workedAs: input.workedAs } : {}) };
      const override = Boolean(input.overridePasscode);

      const token = online ? await tokenOrNull(getIdToken) : null;
      if (token) {
        let hasPhoto = false;
        let photoNetworkFailed = false;
        if (c?.photo) {
          try {
            await uploadBytes(storageRef(terminalStorage(photoBucket!), `punch-photos/${deviceId}/${clientPunchId}.jpg`), c.photo, { contentType: 'image/jpeg' });
            hasPhoto = true;
          } catch (err) {
            // A rule refusal means the photo will never go (the punch still must); a network failure sends the whole punch down the sealed queue so the photo can follow it.
            photoNetworkFailed = classifyUploadError(err, navigator.onLine) === 'network';
          }
        }
        if (!photoNetworkFailed) {
          const outcome = await postFacePunch(token, { ...plain, ...(hasPhoto ? { hasPhoto: true } : {}), ...secrets });
          if (outcome.kind === 'recorded') {
            // No camera step was done (the person used the ID and PIN alone): say so, not "your manager will check this photo".
            const line = override ? 'override' : !c && (outcome.verdict === 'flagged' || outcome.verdict === 'no_face') ? 'idpin' : outcome.verdict === 'flagged' || outcome.verdict === 'no_face' ? 'flagged' : 'matched';
            return setStage({ s: 'done', intent: input.intent, name: input.name, at: clockText(occurredAt), line });
          }
          if (outcome.kind === 'wrong_passcode' || outcome.kind === 'rejected') {
            startWait(outcome.waitSeconds ?? (outcome.kind === 'wrong_passcode' ? PIN_MISS_WAIT_SECONDS : undefined));
            return setStage({ s: 'keypad', error: outcome.message });
          }
          // 'paused' and 'offline' fall through to the sealed queue below.
        }
      }

      // Sealed queue. No key, no sealing: the punch is NOT parked in the clear.
      // The punch's own id, in/out intent and time go INSIDE the seal too (the server checks each against the event it arrived on).
      const faceCipher = await sealFaceSecrets({ clientPunchId, deviceId, occurredAt }, { ...secrets, sealedClientPunchId: clientPunchId, sealedIntent: input.intent, sealedOccurredAt: occurredAt }, cachedSealKey());
      if (!faceCipher && attempt.current) attempt.current.sent = false;
      if (!faceCipher) return setStage({ s: 'nocamera', employeeId: '', passcode: '', intent: input.intent, name: input.name, why: 'sealed', ...(input.workedAs ? { workedAs: input.workedAs } : {}) });
      const event: FacePunchEvent = { clientPunchId, occurredAt, deviceId, storeId, assertedIntent: input.intent, faceCipher, ...(c?.photo ? { hasPhoto: true } : {}), ...(input.workedAs ? { workedAs: input.workedAs } : {}) };
      await indexedDbQueueStore.put({ clientPunchId, createdAt: occurredAt, photo: c?.photo ?? null, event });
      setStage({ s: 'done', intent: input.intent, name: input.name, at: clockText(occurredAt), line: 'queued' });
      void flush();
    },
    [deviceId, storeId, online, getIdToken, flush, photoBucket],
  );

  /** Leaves the tappable stage before anything is awaited, so a second tap can neither be made nor file a second punch. */
  const finish = useCallback(
    async (input: Parameters<typeof record>[1]) => {
      const a = (attempt.current ??= { clientPunchId: mintClientPunchId(), sent: false });
      if (a.sent) return;
      a.sent = true;
      setStage({ s: 'checking' });
      try {
        await record(a.clientPunchId, input);
      } catch (err) {
        const signIn = String((err as { code?: unknown } | null)?.code ?? '').startsWith('auth/');
        setStage({ s: 'keypad', error: signIn ? SIGN_IN_FAILED : 'That could not be saved. Try again.' });
      }
    },
    [record],
  );

  async function submitPasscode(employeeId: string, passcode: string) {
    attempt.current = { clientPunchId: mintClientPunchId(), sent: false };
    setStage({ s: 'checking' });
    let answer: BeginAnswer | null = null;
    let name: string | null = null;
    let employmentId: string | null = null;
    let token: string | null = null;
    try {
      token = online ? await tokenOrNull(getIdToken) : null;
    } catch {
      return setStage({ s: 'keypad', error: SIGN_IN_FAILED });
    }
    if (token) {
      const outcome = await beginFaceClockRemote(token, employeeId, passcode);
      if (outcome.kind === 'refused') {
        startWait(outcome.waitSeconds);
        return setStage({ s: 'keypad', error: outcome.message });
      }
      if (outcome.kind === 'ok') {
        answer = outcome.answer;
        name = outcome.answer.firstName;
        employmentId = outcome.answer.employmentId;
      }
    }
    if (!answer) return setStage({ s: 'which', employeeId, passcode });
    const who = rosterByEmployment(employmentId);
    const intent: PunchIntent = who?.staffCode && onShiftCodes.has(who.staffCode) ? 'out' : 'in';
    if (!answer.enrolled) return setStage({ s: 'nocamera', employeeId, passcode, intent, name, why: 'not_enrolled' });
    if (who && mustChooseWorkedAs(intent, who)) return setStage({ s: 'asking', name: name ?? who.displayName, employeeId, passcode, answer });
    openCamera(employeeId, passcode, answer, intent, name);
  }

  /** No answer from the server: the typed Employee ID is looked up in the mirrored roster (`SE-007` is 7) so a slicer is still asked. An ID it does not know is asked if the store has any slicer. */
  function chooseIntent(employeeId: string, passcode: string, intent: PunchIntent) {
    const who = roster.find((r) => /^SE-[0-9]+$/.test(r.staffCode ?? '') && staffNumberKey(r.staffCode!.slice(3)) === staffNumberKey(employeeId));
    const ask = who ? mustChooseWorkedAs(intent, who) : intent === 'in' && roster.some((r) => r.isSlicer === true);
    if (ask) return setStage({ s: 'asking', name: who?.displayName ?? null, employeeId, passcode, answer: null });
    openCamera(employeeId, passcode, null, intent, null);
  }

  function openCamera(employeeId: string, passcode: string, answer: BeginAnswer | null, intent: PunchIntent, name: string | null, workedAs?: WorkedAs) {
    if (engineState === 'failed') return setStage({ s: 'nocamera', employeeId, passcode, intent, name, ...(workedAs ? { workedAs } : {}), why: 'engine' });
    // Offline (or no answer in time): the tablet picks the step itself; the server will mark that nonce as a terminal's.
    const chosen = answer ?? { firstName: '', employmentId: null, enrolled: true, challenge: localChallenge(Math.random(), Date.now()) };
    setStage({ s: 'camera', employeeId, passcode, answer: chosen, intent, name, ...(workedAs ? { workedAs } : {}) });
  }

  /** A person finishes without a face: ID and PIN only. Recorded as "ID and PIN only" on the manager's check list. */
  function finishWithIdAndPin(st: { employeeId: string; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs }) {
    void finish({ employeeId: st.employeeId, passcode: st.passcode, intent: st.intent, name: st.name, answer: null, captured: null, ...(st.workedAs ? { workedAs: st.workedAs } : {}) });
  }

  async function submitManager(managerId: string, manager: string) {
    if (stage.s !== 'manager') return;
    if (managerId === stage.employeeId) return setStage({ ...stage, error: 'A person cannot approve their own clock-in. Ask your manager to type their own Employee ID.' });
    await finish({ employeeId: stage.employeeId, passcode: stage.passcode, intent: stage.intent, name: stage.name, answer: null, captured: null, overridePasscode: manager, overrideEmployeeId: managerId, ...(stage.workedAs ? { workedAs: stage.workedAs } : {}) });
  }

  // ── Render ──
  if (stage.s === 'checking') {
    return <p className="py-8 text-center text-xl font-semibold">Checking…</p>;
  }
  if (stage.s === 'which') {
    const w = stage;
    return (
      <div className="w-full space-y-4 text-center">
        <p className="text-2xl font-semibold leading-tight">Clock in or out?</p>
        <div className="grid grid-cols-2 gap-4">
          <Button type="button" variant="primary" className="min-h-14 justify-center text-base" onClick={() => chooseIntent(w.employeeId, w.passcode, 'in')}>
            Clock in
          </Button>
          <Button type="button" variant="secondary" className="min-h-14 justify-center text-base" onClick={() => chooseIntent(w.employeeId, w.passcode, 'out')}>
            Clock out
          </Button>
        </div>
      </div>
    );
  }
  if (stage.s === 'asking') {
    const a = stage;
    return (
      <div className="w-full space-y-4 text-center">
        {a.name && <p className="text-2xl font-semibold leading-tight">{a.name}</p>}
        <p className="text-sm uppercase tracking-widest text-neutral-500">Working today as</p>
        <div className="grid grid-cols-2 gap-4">
          <Button type="button" variant="primary" className="min-h-14 justify-center text-base" onClick={() => openCamera(a.employeeId, a.passcode, a.answer, 'in', a.name, 'slicer')}>
            Slicer
          </Button>
          <Button type="button" variant="secondary" className="min-h-14 justify-center text-base" onClick={() => openCamera(a.employeeId, a.passcode, a.answer, 'in', a.name, 'regular')}>
            Regular staff
          </Button>
        </div>
      </div>
    );
  }
  if (stage.s === 'camera' && stage.answer) {
    const st = stage;
    const ans = stage.answer;
    return (
      <CameraStep
        kind={ans.challenge.kind}
        seconds={ans.challenge.seconds}
        engine={engine.current as Promise<FaceEngine>}
        onCaptured={(captured) => {
          // No readable face on the capture frame: the punch still stands (the server flags it); only a missing camera sends the person to the manager.
          void finish({ employeeId: st.employeeId, passcode: st.passcode, intent: st.intent, name: st.name, answer: ans, captured, ...(st.workedAs ? { workedAs: st.workedAs } : {}) });
        }}
        onNoFace={() => finishWithIdAndPin(st)}
        onTimeout={() => setStage({ s: 'timeout', employeeId: st.employeeId, passcode: st.passcode, intent: st.intent, name: st.name, ...(st.workedAs ? { workedAs: st.workedAs } : {}) })}
        onUnavailable={() => setStage({ s: 'nocamera', employeeId: st.employeeId, passcode: st.passcode, intent: st.intent, name: st.name, ...(st.workedAs ? { workedAs: st.workedAs } : {}), why: 'camera' })}
      />
    );
  }
  if (stage.s === 'timeout') {
    const t = stage;
    return (
      <div className="mx-auto w-full max-w-sm space-y-4 text-center">
        <p className="text-2xl font-semibold">Time is up</p>
        <p className="text-neutral-600 dark:text-neutral-400">The camera check was not finished. Try again, or ask your manager.</p>
        <Button type="button" variant="primary" className="min-h-14 w-full justify-center text-base" onClick={() => void submitPasscode(t.employeeId, t.passcode)}>
          Try again
        </Button>
        <Button type="button" variant="secondary" icon={null} title="Use PIN, not the camera" aria-label="Use PIN, not the camera" className="min-h-12 w-full justify-center" onClick={() => finishWithIdAndPin(t)}>
          Use PIN
        </Button>
        <Button type="button" variant="secondary" className="min-h-12 w-full justify-center" onClick={() => setStage({ s: 'manager', employeeId: t.employeeId, passcode: t.passcode, intent: t.intent, name: t.name, error: null, ...(t.workedAs ? { workedAs: t.workedAs } : {}) })}>
          {FACE_LINES.askManager}
        </Button>
        <Button type="button" variant="secondary" className="min-h-12 w-full justify-center" onClick={() => setStage({ s: 'keypad', error: null })}>
          Cancel
        </Button>
      </div>
    );
  }
  if (stage.s === 'nocamera') {
    const n = stage;
    const why =
      n.why === 'not_enrolled'
        ? 'Your face is not set up for the camera yet.'
        : n.why === 'engine'
          ? 'The camera check is not ready on this tablet.'
          : n.why === 'sealed'
            ? 'This tablet cannot save a clock-in without the network yet.'
            : 'The camera is not available.';
    return (
      <div className="mx-auto w-full max-w-sm space-y-4 text-center">
        <p className="text-2xl font-semibold">{n.why === 'sealed' ? FACE_LINES.askManager : 'No camera check'}</p>
        <p className="text-neutral-600 dark:text-neutral-400">{why} {n.why === 'sealed' ? 'Your manager can clock you in with their own ID and PIN.' : 'You can clock in with your ID and PIN, or your manager can clock you in with theirs.'}</p>
        {n.why !== 'sealed' && (
          <Button type="button" variant="primary" icon={null} title="Use PIN, not the camera" aria-label="Use PIN, not the camera" className="min-h-14 w-full justify-center text-base" onClick={() => finishWithIdAndPin(n)}>
            Use PIN
          </Button>
        )}
        <Button type="button" variant={n.why === 'sealed' ? 'primary' : 'secondary'} title="Manager ID and PIN" aria-label="Manager ID and PIN" className="min-h-14 w-full justify-center text-base" onClick={() => setStage({ s: 'manager', employeeId: n.employeeId, passcode: n.passcode, intent: n.intent, name: n.name, error: null, ...(n.workedAs ? { workedAs: n.workedAs } : {}) })}>
          Manager
        </Button>
        <Button type="button" variant="secondary" className="min-h-12 w-full justify-center" onClick={() => setStage({ s: 'keypad', error: null })}>
          Cancel
        </Button>
      </div>
    );
  }
  if (stage.s === 'manager') {
    const m = stage;
    return <IdPinPad title="Manager" idHint="Your manager types their own Employee ID." pinHint="Now their own PIN, to clock you in." error={m.error} busy={false} waitUntil={waitUntil} onComplete={(id, c) => void submitManager(id, c)} onCancel={() => setStage({ s: 'keypad', error: null })} />;
  }
  if (stage.s === 'enrol') {
    return <FaceEnrol deviceId={deviceId} roster={roster} getIdToken={getIdToken} onExit={() => setStage({ s: 'keypad', error: null })} />;
  }
  if (stage.s === 'done') {
    const d = stage;
    const line =
      d.line === 'override'
        ? FACE_LINES.override(d.intent, d.name ?? 'thank you', d.at)
        : d.line === 'flagged'
          ? FACE_LINES.flagged(d.intent)
          : d.line === 'idpin'
            ? FACE_LINES.idPin(d.intent)
            : d.line === 'matched' && d.name
              ? FACE_LINES.matched(d.intent, d.name, d.at)
              : FACE_LINES.plain(d.intent, d.at);
    return (
      <div className="space-y-2 text-center" aria-live="polite">
        <p className="text-3xl font-semibold leading-tight">{line}</p>
        {d.line === 'queued' && <p className="text-sm text-neutral-600 dark:text-neutral-400">Saved on this tablet. It will be checked when it syncs.</p>}
      </div>
    );
  }

  return (
    <div className="w-full space-y-4">
      <IdPinPad title="Clock in or out" idHint="Type your Employee ID." pinHint="Now your PIN, then look at the camera." error={stage.s === 'keypad' ? stage.error : null} busy={false} waitUntil={waitUntil} onComplete={(id, c) => void submitPasscode(id, c)} />
      {!photoBucket && <p className="text-center text-sm text-neutral-600 dark:text-neutral-400">{PHOTO_CAPTURE_OFF_LINE}</p>}
      {engineState === 'loading' && <p className="text-center text-xs text-neutral-500">Getting the camera check ready…</p>}
      {engineState === 'failed' && <Banner full tone="warning">The camera check could not start on this tablet. Ask your manager to clock you in.</Banner>}
      <Button type="button" variant="secondary" disabled={!online} onClick={() => setStage({ s: 'enrol' })} className="min-h-12 w-full justify-center">
        Manager: enrol or change a face
      </Button>
      {!online && <p className="text-center text-xs text-neutral-500">Enrolling a face needs the network.</p>}
      {process.env.NODE_ENV !== 'production' && (
        <div className="flex flex-wrap justify-center gap-2 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          {/* DEVELOPMENT ONLY (like the page's Simulate offline): a fake camera has no face, so these let a browser check reach each result line. */}
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'done', intent: 'in', name: 'Ana', at: clockText(Date.now()), line: 'matched' })}>
            Dev: matched line
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="text-xs"
            onClick={() => setStage({ s: 'done', intent: 'in', name: 'Ana', at: clockText(Date.now()), line: 'flagged' })}
          >
            Dev: flagged line
          </Button>
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'done', intent: 'in', name: 'Ana', at: clockText(Date.now()), line: 'override' })}>
            Dev: override line
          </Button>
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'nocamera', employeeId: '1', passcode: '000000', intent: 'in', name: 'Ana', why: 'camera' })}>
            Dev: ask manager
          </Button>
        </div>
      )}
    </div>
  );
}
