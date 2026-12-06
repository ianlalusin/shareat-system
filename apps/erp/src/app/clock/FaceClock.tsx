'use client';
// busiest-first: the keypad is the whole screen until a passcode is typed, then the camera step, then the result; one operator flow, no side cards. (T-683)

/**
 * The clock terminal in FACE mode: passcode keypad -> "who is this" (online) -> one random camera step -> automatic capture -> queued punch. T-659 S2.
 * Spec: C:/shareat/659-spec.md S2. Tablet-first: the keypad keys are 64 px, the sentence is read from arm's length, and there is no shutter button and no gallery.
 *
 * ⛔ Same rule as the rest of `/clock`: NOTHING here may import the server (`apps/erp/tests/clock-route-is-client-only.test.ts` walks this file too). The one online call is a
 * plain `fetch` to `/api/clock/face/begin` (`face/api.ts`); offline the keypad still works and the punch is queued.
 *
 * The passcode is never checked on the device (no hash lives here). It rides with the punch and the SERVER verifies it; a wrong one records nothing. The face is the second
 * factor and only ever FLAGS a punch: the person is told "your manager will check this photo", never a score, and is never blocked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ref as storageRef, uploadBytes } from 'firebase/storage';
import { terminalFirebase, terminalStorage } from '../../lib/terminal/firebase';
import {
  mintClientPunchId,
  mustChooseWorkedAs,
  watchFaceVerdicts,
  writeFacePunch,
  type FacePunchEvent,
  type MirroredRoster,
  type PunchIntent,
  type WorkedAs,
} from '../../lib/terminal/lane';
import { CHALLENGE_SENTENCE, ChallengeTracker, type ChallengeKind } from '../../lib/terminal/face/challenge';
import { beginFaceClockRemote, localChallenge, type BeginAnswer } from '../../lib/terminal/face/api';
import { loadFaceEngine, type FaceEngine } from '../../lib/terminal/face/engine';
import { captureFaceJpeg } from '../../lib/terminal/face/photo';
import { UploadError, classifyUploadError, flushQueue, indexedDbQueueStore } from '../../lib/terminal/face/queue';
import { Banner, Button } from '@/components/ui';

const clockText = (ms: number): string => new Date(ms).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });

/** The lines a person reads. Plain words, no scores. */
export const FACE_LINES = {
  matched: (name: string, at: string) => `Clocked in, ${name}. ${at}`,
  flagged: 'Clocked in. Your manager will check this photo.',
  override: (name: string, at: string) => `Clocked in, ${name}. ${at}. Your manager approved this.`,
  askManager: 'Ask your manager',
} as const;

// ── The keypad ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function Keypad({ title, hint, error, busy, onComplete, onCancel }: { title: string; hint: string; error: string | null; busy: boolean; onComplete: (code: string) => void; onCancel?: () => void }) {
  const [digits, setDigits] = useState('');
  const press = (d: string) => {
    if (busy || digits.length >= 6) return;
    const next = digits + d;
    setDigits(next);
    if (next.length === 6) {
      onComplete(next);
      setDigits('');
    }
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const key = 'min-h-16 rounded-xl border border-field-border bg-field text-2xl font-semibold text-ink active:bg-neutral-200 disabled:opacity-50 dark:active:bg-neutral-700';
  return (
    <div className="mx-auto w-full max-w-sm space-y-4">
      <div className="text-center">
        <p className="text-xl font-semibold">{title}</p>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{hint}</p>
      </div>
      <div className="flex justify-center gap-4" role="img" aria-label={`${digits.length} of 6 digits typed`}>
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full border-2 ${i < digits.length ? 'border-ink bg-ink' : 'border-neutral-400'}`} />
        ))}
      </div>
      {error && <Banner tone="error">{error}</Banner>}
      <div className="grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button key={k} type="button" disabled={busy} onClick={() => press(k)} className={key}>
            {k}
          </button>
        ))}
        <button type="button" disabled={busy || digits.length === 0} onClick={() => setDigits('')} className={`${key} text-base`}>
          Clear
        </button>
        <button type="button" disabled={busy} onClick={() => press('0')} className={key}>
          0
        </button>
        <button type="button" disabled={busy || digits.length === 0} onClick={() => setDigits((d) => d.slice(0, -1))} className={`${key} text-base`}>
          Delete
        </button>
      </div>
      {onCancel && (
        <Button type="button" variant="secondary" onClick={onCancel} className="min-h-12 w-full justify-center">
          Cancel
        </Button>
      )}
    </div>
  );
}

// ── The camera step ──────────────────────────────────────────────────────────────────────────────────────────────────────────
interface Captured {
  embedding: number[] | null;
  quality: number;
  photo: Blob | null;
  startedAt: number;
  completedAt: number;
}

function CameraStep({
  kind,
  seconds,
  engine,
  onCaptured,
  onTimeout,
  onUnavailable,
}: {
  kind: ChallengeKind;
  seconds: number;
  engine: Promise<FaceEngine>;
  onCaptured: (c: Captured) => void;
  onTimeout: () => void;
  onUnavailable: () => void;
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
    </div>
  );
}

// ── The whole flow ───────────────────────────────────────────────────────────────────────────────────────────────────────────
type Stage =
  | { s: 'keypad'; error: string | null }
  | { s: 'checking' }
  | { s: 'asking'; name: string; passcode: string; answer: BeginAnswer | null }
  | { s: 'camera'; passcode: string; answer: BeginAnswer | null; intent: PunchIntent; workedAs?: WorkedAs; name: string | null }
  | { s: 'timeout'; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs }
  | { s: 'nocamera'; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs; why: 'camera' | 'not_enrolled' | 'engine' }
  | { s: 'manager'; passcode: string; intent: PunchIntent; name: string | null; workedAs?: WorkedAs; error: string | null }
  | { s: 'done'; name: string | null; at: string; punchId: string; line: 'saved' | 'override' };

export interface FaceClockProps {
  /** The organisation from the mirrored store config (a claim the server checks). Absent on an old mirror document: the tablet then skips "who is this" and works as if offline. */
  orgId?: string | undefined;
  deviceId: string;
  storeId: string;
  online: boolean;
  roster: MirroredRoster[];
  /** Staff codes of people on shift right now (from the mirrored day feed): decides clock in or clock out, as the badge path does. */
  onShiftCodes: ReadonlySet<string>;
  getIdToken: () => Promise<string>;
  /** How many face punches wait on this device (photo not yet sent). */
  onQueueSize?: (n: number) => void;
}

export function FaceClock({ orgId, deviceId, storeId, online, roster, onShiftCodes, getIdToken, onQueueSize }: FaceClockProps) {
  const [stage, setStage] = useState<Stage>({ s: 'keypad', error: null });
  const [engineState, setEngineState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [flagNote, setFlagNote] = useState<string | null>(null);
  const engine = useRef<Promise<FaceEngine> | null>(null);
  const issued = useRef(new Set<string>());
  const lastVerdict = useRef<Map<string, string>>(new Map());
  const flushing = useRef(false);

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
          try {
            await uploadBytes(storageRef(terminalStorage(), `punch-photos/${deviceId}/${id}.jpg`), blob, { contentType: 'image/jpeg' });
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
  }, [deviceId, onQueueSize]);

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

  // The server's one-word answer about a punch THIS tablet filed (never a score).
  useEffect(() => {
    return watchFaceVerdicts(terminalFirebase().db, deviceId, (id, verdict) => {
      lastVerdict.current.set(id, verdict);
      if (!issued.current.has(id)) return;
      if (verdict === 'flagged' || verdict === 'no_face') setFlagNote(FACE_LINES.flagged);
    });
  }, [deviceId]);

  useEffect(() => {
    if (!flagNote) return;
    const t = setTimeout(() => setFlagNote(null), 15_000);
    return () => clearTimeout(t);
  }, [flagNote]);

  // The result screen clears itself, so the next person starts at the keypad.
  useEffect(() => {
    if (stage.s !== 'done') return;
    const t = setTimeout(() => setStage({ s: 'keypad', error: null }), 6000);
    return () => clearTimeout(t);
  }, [stage]);

  const rosterByCode = useCallback((code: string | null) => (code ? roster.find((r) => r.staffCode === code) : undefined), [roster]);

  /** Queue the punch (photo + event) and show the result. Never waits for the network. */
  const finish = useCallback(
    async (input: {
      passcode: string;
      intent: PunchIntent;
      workedAs?: WorkedAs;
      name: string | null;
      answer: BeginAnswer | null;
      captured: Captured | null;
      overridePasscode?: string;
    }) => {
      const clientPunchId = mintClientPunchId();
      const c = input.captured;
      const event: FacePunchEvent = {
        clientPunchId,
        occurredAt: c?.completedAt ?? Date.now(),
        deviceId,
        storeId,
        assertedIntent: input.intent,
        facePasscode: input.passcode,
        ...(c?.embedding ? { faceEmbedding: c.embedding, faceQuality: c.quality } : {}),
        ...(input.answer ? { challengeKind: input.answer.challenge.kind, challengeNonce: input.answer.challenge.nonce } : {}),
        ...(c ? { challengeStartedAt: c.startedAt, challengeCompletedAt: c.completedAt } : {}),
        ...(c?.photo ? { hasPhoto: true } : {}),
        ...(input.overridePasscode ? { overridePasscode: input.overridePasscode } : {}),
        ...(input.workedAs ? { workedAs: input.workedAs } : {}),
      };
      await indexedDbQueueStore.put({ clientPunchId, createdAt: event.occurredAt, photo: c?.photo ?? null, event });
      issued.current.add(clientPunchId);
      setStage({ s: 'done', name: input.name, at: clockText(event.occurredAt), punchId: clientPunchId, line: input.overridePasscode ? 'override' : 'saved' });
      void flush();
    },
    [deviceId, storeId, flush],
  );

  async function submitPasscode(passcode: string) {
    setStage({ s: 'checking' });
    let answer: BeginAnswer | null = null;
    let name: string | null = null;
    let code: string | null = null;
    if (online && orgId) {
      const outcome = await beginFaceClockRemote(await getIdToken(), passcode, orgId);
      if (outcome.kind === 'refused') return setStage({ s: 'keypad', error: outcome.message });
      if (outcome.kind === 'ok') {
        answer = outcome.answer;
        name = outcome.answer.firstName;
        code = outcome.answer.staffCode;
      }
    }
    const intent: PunchIntent = code && onShiftCodes.has(code) ? 'out' : 'in';
    const who = rosterByCode(code);
    if (answer && !answer.enrolled) return setStage({ s: 'nocamera', passcode, intent, name, why: 'not_enrolled' });
    if (who && mustChooseWorkedAs(intent, who)) return setStage({ s: 'asking', name: name ?? who.displayName, passcode, answer });
    openCamera(passcode, answer, intent, name);
  }

  function openCamera(passcode: string, answer: BeginAnswer | null, intent: PunchIntent, name: string | null, workedAs?: WorkedAs) {
    if (engineState === 'failed') return setStage({ s: 'nocamera', passcode, intent, name, ...(workedAs ? { workedAs } : {}), why: 'engine' });
    // Offline (or no answer in time): the tablet picks the step itself; the server will mark that nonce as a terminal's.
    const chosen = answer ?? { firstName: '', staffCode: null, enrolled: true, challenge: localChallenge(Math.random(), Date.now()) };
    setStage({ s: 'camera', passcode, answer: chosen, intent, name, ...(workedAs ? { workedAs } : {}) });
  }

  async function submitManager(manager: string) {
    if (stage.s !== 'manager') return;
    if (manager === stage.passcode) return setStage({ ...stage, error: 'A person cannot approve their own clock-in. Ask your manager to type their own code.' });
    await finish({ passcode: stage.passcode, intent: stage.intent, name: stage.name, answer: null, captured: null, overridePasscode: manager, ...(stage.workedAs ? { workedAs: stage.workedAs } : {}) });
  }

  // ── Render ──
  if (stage.s === 'checking') {
    return <p className="py-8 text-center text-xl font-semibold">Checking…</p>;
  }
  if (stage.s === 'asking') {
    const a = stage;
    return (
      <div className="w-full space-y-4 text-center">
        <p className="text-2xl font-semibold leading-tight">{a.name}</p>
        <p className="text-sm uppercase tracking-widest text-neutral-500">Working today as</p>
        <div className="grid grid-cols-2 gap-4">
          <Button type="button" variant="primary" className="min-h-14 justify-center text-base" onClick={() => openCamera(a.passcode, a.answer, 'in', a.name, 'slicer')}>
            Slicer
          </Button>
          <Button type="button" variant="secondary" className="min-h-14 justify-center text-base" onClick={() => openCamera(a.passcode, a.answer, 'in', a.name, 'regular')}>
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
          void finish({ passcode: st.passcode, intent: st.intent, name: st.name, answer: ans, captured, ...(st.workedAs ? { workedAs: st.workedAs } : {}) });
        }}
        onTimeout={() => setStage({ s: 'timeout', passcode: st.passcode, intent: st.intent, name: st.name, ...(st.workedAs ? { workedAs: st.workedAs } : {}) })}
        onUnavailable={() => setStage({ s: 'nocamera', passcode: st.passcode, intent: st.intent, name: st.name, ...(st.workedAs ? { workedAs: st.workedAs } : {}), why: 'camera' })}
      />
    );
  }
  if (stage.s === 'timeout') {
    const t = stage;
    return (
      <div className="mx-auto w-full max-w-sm space-y-4 text-center">
        <p className="text-2xl font-semibold">Time is up</p>
        <p className="text-neutral-600 dark:text-neutral-400">The camera check was not finished. Try again, or ask your manager.</p>
        <Button type="button" variant="primary" className="min-h-14 w-full justify-center text-base" onClick={() => void submitPasscode(t.passcode)}>
          Try again
        </Button>
        <Button type="button" variant="secondary" className="min-h-12 w-full justify-center" onClick={() => setStage({ s: 'manager', passcode: t.passcode, intent: t.intent, name: t.name, error: null, ...(t.workedAs ? { workedAs: t.workedAs } : {}) })}>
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
          : 'The camera is not available.';
    return (
      <div className="mx-auto w-full max-w-sm space-y-4 text-center">
        <p className="text-2xl font-semibold">{FACE_LINES.askManager}</p>
        <p className="text-neutral-600 dark:text-neutral-400">{why} Your manager can clock you in with their own code.</p>
        <Button type="button" variant="primary" className="min-h-14 w-full justify-center text-base" onClick={() => setStage({ s: 'manager', passcode: n.passcode, intent: n.intent, name: n.name, error: null, ...(n.workedAs ? { workedAs: n.workedAs } : {}) })}>
          Manager types their code
        </Button>
        <Button type="button" variant="secondary" className="min-h-12 w-full justify-center" onClick={() => setStage({ s: 'keypad', error: null })}>
          Cancel
        </Button>
      </div>
    );
  }
  if (stage.s === 'manager') {
    const m = stage;
    return <Keypad title="Manager code" hint="Your manager types their own six digits to clock you in." error={m.error} busy={false} onComplete={(c) => void submitManager(c)} onCancel={() => setStage({ s: 'keypad', error: null })} />;
  }
  if (stage.s === 'done') {
    const d = stage;
    const verdict = lastVerdict.current.get(d.punchId);
    const flagged = verdict === 'flagged' || verdict === 'no_face';
    const line =
      d.line === 'override'
        ? FACE_LINES.override(d.name ?? 'thank you', d.at)
        : flagged
          ? FACE_LINES.flagged
          : d.name
            ? FACE_LINES.matched(d.name, d.at)
            : `Clocked in. ${d.at}`;
    return (
      <div className="space-y-2 text-center" aria-live="polite">
        <p className="text-3xl font-semibold leading-tight">{line}</p>
        {d.name === null && <p className="text-sm text-neutral-600 dark:text-neutral-400">Saved on this tablet. It will be checked when it syncs.</p>}
      </div>
    );
  }

  return (
    <div className="w-full space-y-4">
      <Keypad title="Type your passcode" hint="Six digits, then look at the camera." error={stage.s === 'keypad' ? stage.error : null} busy={false} onComplete={(c) => void submitPasscode(c)} />
      {engineState === 'loading' && <p className="text-center text-xs text-neutral-500">Getting the camera check ready…</p>}
      {engineState === 'failed' && <Banner tone="warning">The camera check could not start on this tablet. Ask your manager to clock you in.</Banner>}
      {flagNote && <Banner tone="success">{flagNote}</Banner>}
      {process.env.NODE_ENV !== 'production' && (
        <div className="flex flex-wrap justify-center gap-2 border-t border-neutral-200 pt-2 dark:border-neutral-800">
          {/* DEVELOPMENT ONLY (like the page's Simulate offline): a fake camera has no face, so these let a browser check reach each result line. */}
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'done', name: 'Ana', at: clockText(Date.now()), punchId: 'dev-matched', line: 'saved' })}>
            Dev: matched line
          </Button>
          <Button
            type="button"
            variant="secondary"
            className="text-xs"
            onClick={() => {
              lastVerdict.current.set('dev-flagged', 'flagged');
              setStage({ s: 'done', name: 'Ana', at: clockText(Date.now()), punchId: 'dev-flagged', line: 'saved' });
            }}
          >
            Dev: flagged line
          </Button>
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'done', name: 'Ana', at: clockText(Date.now()), punchId: 'dev-override', line: 'override' })}>
            Dev: override line
          </Button>
          <Button type="button" variant="secondary" className="text-xs" onClick={() => setStage({ s: 'nocamera', passcode: '000000', intent: 'in', name: 'Ana', why: 'camera' })}>
            Dev: ask manager
          </Button>
        </div>
      )}
    </div>
  );
}
