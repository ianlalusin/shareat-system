'use client';
// busiest-first: the manager's passcode, then who to enrol, then the notice, the staff member's own passcode, the pictures. One operator flow, no side cards. (T-683)

/**
 * Manager-run face ENROLMENT on the clock tablet. T-659 S4. Spec: C:/shareat/659-spec.md S4 (BOSS rulings, 6 Dec).
 *
 * ONLINE ONLY, tablet-first. The steps, each its own screen with a way back: the manager types their own code, the store's people with a status chip, the privacy notice is shown,
 * the STAFF MEMBER types their own passcode to agree (never the manager), three pictures each with a different liveness step, saved. Or: remove a person's face, with a reason.
 *
 * ⛔ Same rule as the rest of `/clock`: NOTHING here may import the server (`apps/erp/tests/clock-route-is-client-only.test.ts`). Every call is a plain `fetch` through `face/online.ts`.
 * ⛔ SECRETS. The manager's code lives in a React ref and nowhere else: never storage, never a URL, never a log. It is cleared on exit, on unmount and after 90 seconds with no tap.
 * What goes to the server per picture is the face vector and the detector's quality; the photo is dropped on the tablet and never uploaded in enrolment. No score is ever shown.
 * There is no file input: the pictures come from the live camera only, so a stored photo cannot be enrolled.
 *
 * The remove step is a two-step on-screen confirm (reason, then "Yes, remove"): `ConfirmDestructive` is a server-form component and cannot post a fetch from this client-only screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ENROLMENT_CAPTURES_MIN, ENROLMENT_MIN_QUALITY } from '@shareat/core/face-constants';
import type { MirroredRoster } from '../../lib/terminal/lane';
import { CHALLENGE_KINDS, type ChallengeKind } from '../../lib/terminal/face/challenge';
import { loadFaceEngine, type FaceEngine } from '../../lib/terminal/face/engine';
import { enrolCapture, enrolConsent, enrolRevoke, enrolStart, type EnrolOutcome, type EnrolStartData } from '../../lib/terminal/face/online';
import { Badge, Banner, Button, Input } from '@/components/ui';
import { CameraStep, type Captured } from './FaceClock';
import { IdPinPad, Keypad } from './Keypad';

export interface FaceEnrolProps {
  deviceId: string;
  roster: MirroredRoster[];
  getIdToken: () => Promise<string>;
  onExit: () => void;
}

/** Seconds allowed for one enrolment picture. Enrolment has no server-signed challenge, so this is the tablet's own, a little longer than a clock-in. */
const ENROL_CHALLENGE_SECONDS = 15;
/** No tap for this long and the manager's code is forgotten and the keypad comes back. */
const IDLE_MS = 90_000;
/** More people than this and the list gets a search box. */
const SEARCH_ABOVE = 12;

const NO_NETWORK = 'Enrolling needs the network.';
const BAD_PICTURE = 'Move into better light, face the camera, and try this picture again.';

const REMOVE_REASONS = ['Asked not to be photographed', 'Left the business', 'Bad enrolment, redo it'] as const;

type Notice = EnrolStartData['notice'];
type Flash = { tone: 'success' | 'error'; text: string } | null;
interface Person {
  employmentId: string;
  name: string;
  position: string | null;
  enrolled: boolean;
  consented: boolean;
}

type Step =
  | { s: 'manager'; error: string | null; busy: boolean }
  | { s: 'people'; message: Flash }
  | { s: 'notice'; person: Person }
  | { s: 'consent'; person: Person; error: string | null; busy: boolean }
  | { s: 'capture'; person: Person; kinds: ChallengeKind[]; index: number; run: number; retry: boolean }
  | { s: 'saving'; person: Person }
  | { s: 'timeout'; person: Person; kinds: ChallengeKind[]; index: number; retry: boolean }
  | { s: 'nocamera'; person: Person }
  | { s: 'refused'; person: Person; message: string }
  | { s: 'remove'; person: Person; reason: string | null; confirming: boolean; error: string | null; busy: boolean };

/** Three different liveness steps, in a random order (Fisher-Yates on the four kinds, the first three taken). */
function pickKinds(): ChallengeKind[] {
  const a = [...CHALLENGE_KINDS];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const x = a[i] as ChallengeKind;
    a[i] = a[j] as ChallengeKind;
    a[j] = x;
  }
  return a.slice(0, ENROLMENT_CAPTURES_MIN);
}

function Frame({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return <div className={`mx-auto w-full ${narrow ? 'max-w-sm' : 'max-w-md'} space-y-4`}>{children}</div>;
}

const BIG = 'min-h-14 w-full justify-center text-base';
const MID = 'min-h-12 w-full justify-center';

export function FaceEnrol({ roster, getIdToken, onExit }: FaceEnrolProps) {
  const [step, setStep] = useState<Step>({ s: 'manager', error: null, busy: false });
  const [data, setData] = useState<EnrolStartData | null>(null);
  const [query, setQuery] = useState('');
  const [taps, setTaps] = useState(0);
  const code = useRef('');
  // T-761: the manager's own Employee ID, held in memory with the PIN above and forgotten with it.
  const empId = useRef('');
  const engine = useRef<Promise<FaceEngine> | null>(null);
  const captures = useRef<{ embedding: number[]; quality: number }[]>([]);

  // The models load once per enrolment session, at mount, so the first picture does not wait for them. The code is forgotten on unmount.
  useEffect(() => {
    engine.current = loadFaceEngine();
    engine.current.catch(() => undefined);
    const held = code;
    const taken = captures;
    return () => {
      held.current = '';
      empId.current = '';
      taken.current = [];
    };
  }, []);

  const leave = useCallback(() => {
    code.current = '';
    empId.current = '';
    captures.current = [];
    onExit();
  }, [onExit]);

  // The idle timer: no tap for 90 s (not on the keypad, and not while the camera runs or saves) and the code is forgotten.
  const quiet = step.s === 'capture' || step.s === 'saving' || step.s === 'manager';
  useEffect(() => {
    if (quiet) return;
    const t = setTimeout(() => {
      code.current = '';
      empId.current = '';
      captures.current = [];
      setData(null);
      setStep({ s: 'manager', error: 'That took a while, so the screen locked. Type the manager code again.', busy: false });
    }, IDLE_MS);
    return () => clearTimeout(t);
  }, [quiet, taps, step.s]);

  const people: Person[] = useMemo(() => {
    const byId = new Map((data?.people ?? []).map((p) => [p.employmentId, p]));
    return roster.map((r) => ({
      employmentId: r.employmentId,
      name: r.displayName,
      position: r.position,
      enrolled: byId.get(r.employmentId)?.enrolled ?? false,
      consented: byId.get(r.employmentId)?.consented ?? false,
    }));
  }, [roster, data]);

  const refusal = (o: Exclude<EnrolOutcome<unknown>, { kind: 'ok' }>) => (o.kind === 'offline' ? NO_NETWORK : o.message);

  /** Ask the server for the people (and the current notice) with the manager's code held in memory. */
  async function load(message: Flash): Promise<void> {
    let token: string;
    try {
      token = await getIdToken();
    } catch {
      code.current = '';
      empId.current = '';
      setStep({ s: 'manager', error: NO_NETWORK, busy: false });
      return;
    }
    const o = await enrolStart(token, { managerEmployeeId: empId.current, managerPasscode: code.current });
    if (o.kind !== 'ok') {
      code.current = '';
      empId.current = '';
      setStep({ s: 'manager', error: refusal(o), busy: false });
      return;
    }
    setData(o.data);
    setStep({ s: 'people', message });
  }

  async function submitManager(id: string, c: string) {
    empId.current = id;
    code.current = c;
    setStep({ s: 'manager', error: null, busy: true });
    await load(null);
  }

  async function submitConsent(person: Person, staffPasscode: string) {
    const notice = data?.notice;
    if (!notice) return;
    setStep({ s: 'consent', person, error: null, busy: true });
    let token: string;
    try {
      token = await getIdToken();
    } catch {
      setStep({ s: 'consent', person, error: NO_NETWORK, busy: false });
      return;
    }
    // Always taken, never skipped: the server records it once per notice version and says so when the version has moved.
    const o = await enrolConsent(token, { managerEmployeeId: empId.current, managerPasscode: code.current, employmentId: person.employmentId, staffPasscode, noticeVersion: notice.version });
    if (o.kind !== 'ok') {
      setStep({ s: 'consent', person, error: refusal(o), busy: false });
      return;
    }
    captures.current = [];
    setStep({ s: 'capture', person, kinds: pickKinds(), index: 0, run: 0, retry: false });
  }

  async function onPicture(st: Extract<Step, { s: 'capture' }>, c: Captured) {
    // The photo is dropped here: enrolment sends the vector and the quality, never the picture.
    if (!c.embedding || c.quality < ENROLMENT_MIN_QUALITY) {
      setStep({ ...st, run: st.run + 1, retry: true });
      return;
    }
    captures.current = [...captures.current, { embedding: c.embedding, quality: c.quality }];
    if (captures.current.length < st.kinds.length) {
      setStep({ ...st, index: st.index + 1, run: st.run + 1, retry: false });
      return;
    }
    setStep({ s: 'saving', person: st.person });
    let token: string;
    try {
      token = await getIdToken();
    } catch {
      setStep({ s: 'refused', person: st.person, message: NO_NETWORK });
      return;
    }
    const o = await enrolCapture(token, { managerEmployeeId: empId.current, managerPasscode: code.current, employmentId: st.person.employmentId, captures: captures.current });
    captures.current = [];
    if (o.kind !== 'ok') {
      setStep({ s: 'refused', person: st.person, message: refusal(o) });
      return;
    }
    await load({ tone: 'success', text: `Enrolled. ${st.person.name} can now clock in with the camera.` });
  }

  async function submitRemove(st: Extract<Step, { s: 'remove' }>) {
    if (!st.reason) return;
    setStep({ ...st, busy: true, error: null });
    let token: string;
    try {
      token = await getIdToken();
    } catch {
      setStep({ ...st, busy: false, error: NO_NETWORK });
      return;
    }
    const o = await enrolRevoke(token, { managerEmployeeId: empId.current, managerPasscode: code.current, employmentId: st.person.employmentId, reason: st.reason });
    if (o.kind !== 'ok') {
      setStep({ ...st, busy: false, error: refusal(o) });
      return;
    }
    await load({ tone: 'success', text: `${st.person.name}'s face was removed.` });
  }

  const wrap = (body: ReactNode) => (
    <div onPointerDownCapture={() => setTaps((n) => n + 1)} onKeyDownCapture={() => setTaps((n) => n + 1)}>
      {body}
    </div>
  );
  const toPeople = () => setStep({ s: 'people', message: null });

  // ── 1. The manager's own code ────────────────────────────────────────────────────────────────────────────────────────────
  if (step.s === 'manager') {
    return wrap(
      <Frame narrow>
        <IdPinPad title="Manager" idHint="Type your own Employee ID." pinHint="Now your own PIN, to enrol or remove a face." error={step.error} busy={step.busy} onComplete={(id, c) => void submitManager(id, c)} />
        <Button title="Back to the clock" aria-label="Back to the clock" type="button" icon={null} variant="secondary" onClick={leave} className={MID}>
          Back
        </Button>
      </Frame>,
    );
  }

  // ── 2. The people ────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (step.s === 'people') {
    const notice: Notice = data?.notice ?? null;
    const q = query.trim().toLowerCase();
    const shown = q ? people.filter((p) => p.name.toLowerCase().includes(q)) : people;
    return wrap(
      <Frame>
        <div className="text-center">
          <p className="text-xl font-semibold">Hello, {data?.managerFirstName ?? 'manager'}</p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Choose who to enrol. Each person agrees to the privacy notice first, then takes {ENROLMENT_CAPTURES_MIN} pictures.
          </p>
        </div>
        {step.message && <Banner full tone={step.message.tone}>{step.message.text}</Banner>}
        {!notice && <Banner full tone="warning">No privacy notice has been published. Ask an administrator.</Banner>}
        {people.length > SEARCH_ABOVE && <Input type="search" aria-label="Search by name" placeholder="Search by name" value={query} onChange={(e) => setQuery(e.target.value)} className="w-full" />}
        {shown.length === 0 && (
          <p className="rounded-[20px] border border-dashed border-surface-border p-4 text-center text-sm text-neutral-600 dark:text-neutral-400">
            {people.length === 0 ? 'Nobody is on this store roster yet.' : 'Nobody has that name.'}
          </p>
        )}
        <ul className="space-y-2">
          {shown.map((p) => (
            <li key={p.employmentId} className="space-y-2 rounded-xl border border-neutral-300 p-4 dark:border-neutral-700">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold">{p.name}</p>
                  {p.position && <p className="truncate text-sm text-neutral-600 dark:text-neutral-400">{p.position}</p>}
                </div>
                <Badge tone={p.enrolled ? 'success' : p.consented ? 'closed' : 'warning'} label={p.enrolled ? 'Enrolled' : p.consented ? 'Not enrolled' : 'Needs notice'} />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" icon={null} variant="primary" disabled={!notice} onClick={() => setStep({ s: 'notice', person: p })} className="min-h-12 justify-center">
                  {p.enrolled ? 'Re-enrol' : 'Enrol'}
                </Button>
                {p.enrolled || p.consented ? (
                  <Button
                    type="button"
                    icon={null}
                    variant="secondary"
                    onClick={() => setStep({ s: 'remove', person: p, reason: null, confirming: false, error: null, busy: false })}
                    className="min-h-12 justify-center"
                  >
                    Remove face
                  </Button>
                ) : (
                  <span />
                )}
              </div>
            </li>
          ))}
        </ul>
        <Button type="button" icon={null} variant="secondary" onClick={leave} className={MID}>
          Done
        </Button>
      </Frame>,
    );
  }

  // ── 3. The notice ────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (step.s === 'notice') {
    const person = step.person;
    const notice = data?.notice;
    return wrap(
      <Frame>
        <div className="text-center">
          <p className="text-xl font-semibold">Privacy notice</p>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Hand the tablet to {person.name} to read.{notice ? ` Notice version ${notice.version}.` : ''}
          </p>
        </div>
        <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-xl border border-neutral-300 p-4 text-lg leading-relaxed dark:border-neutral-700">
          {notice?.body ?? 'No privacy notice has been published. Ask an administrator.'}
        </div>
        <Button type="button" icon={null} variant="primary" disabled={!notice} onClick={() => setStep({ s: 'consent', person, error: null, busy: false })} className={BIG}>
          I have read this
        </Button>
        <Button type="button" icon={null} variant="secondary" onClick={toPeople} className={MID}>
          Cancel
        </Button>
      </Frame>,
    );
  }

  // ── 4. The staff member's own passcode ───────────────────────────────────────────────────────────────────────────────────
  if (step.s === 'consent') {
    const { person } = step;
    return wrap(
      <Frame narrow>
        <Keypad
          title="Staff member passcode"
          hint="The staff member types THEIR OWN six digits to agree. The manager must not type it for them."
          error={step.error}
          busy={step.busy}
          onComplete={(c) => void submitConsent(person, c)}
        />
        <p className="text-center text-sm text-neutral-600 dark:text-neutral-400">{person.name} agrees to the notice with this code.</p>
        <Button type="button" icon={null} variant="secondary" onClick={() => setStep({ s: 'notice', person })} className={MID}>
          Back to the notice
        </Button>
      </Frame>,
    );
  }

  // ── 5. The pictures ──────────────────────────────────────────────────────────────────────────────────────────────────────
  if (step.s === 'capture') {
    const st = step;
    return wrap(
      <Frame>
        <p className="text-center text-sm font-semibold text-neutral-600 dark:text-neutral-400">
          {st.person.name}: Picture {st.index + 1} of {st.kinds.length}
        </p>
        {st.retry && <Banner full tone="warning">{BAD_PICTURE}</Banner>}
        <CameraStep
          key={st.run}
          kind={st.kinds[st.index] as ChallengeKind}
          seconds={ENROL_CHALLENGE_SECONDS}
          engine={engine.current as Promise<FaceEngine>}
          onCaptured={(c) => void onPicture(st, c)}
          onTimeout={() => setStep({ s: 'timeout', person: st.person, kinds: st.kinds, index: st.index, retry: st.retry })}
          onUnavailable={() => setStep({ s: 'nocamera', person: st.person })}
        />
        <Button type="button" icon={null} variant="secondary" onClick={toPeople} className={MID}>
          Cancel
        </Button>
      </Frame>,
    );
  }
  if (step.s === 'saving') {
    return wrap(
      <Frame>
        <p className="text-center text-xl font-semibold" aria-live="polite">
          Saving {step.person.name}&apos;s face…
        </p>
      </Frame>,
    );
  }
  if (step.s === 'timeout') {
    const t = step;
    return wrap(
      <Frame>
        <div className="space-y-2 text-center">
          <p className="text-2xl font-semibold">Time is up</p>
          <p className="text-neutral-600 dark:text-neutral-400">That picture was not finished. Try it again.</p>
        </div>
        <Button type="button" icon={null} variant="primary" className={BIG} onClick={() => setStep({ s: 'capture', person: t.person, kinds: t.kinds, index: t.index, run: Date.now(), retry: false })}>
          Try again
        </Button>
        <Button type="button" icon={null} variant="secondary" className={MID} onClick={toPeople}>
          Cancel
        </Button>
      </Frame>,
    );
  }
  if (step.s === 'nocamera') {
    const person = step.person;
    return wrap(
      <Frame>
        <div className="space-y-2 text-center">
          <p className="text-2xl font-semibold">The camera is not available</p>
          <p className="text-neutral-600 dark:text-neutral-400">Allow the camera for this tablet, then try again.</p>
        </div>
        <Button type="button" icon={null} variant="primary" className={BIG} onClick={() => setStep({ s: 'capture', person, kinds: pickKinds(), index: 0, run: Date.now(), retry: false })}>
          Try again
        </Button>
        <Button type="button" icon={null} variant="secondary" className={MID} onClick={toPeople}>
          Cancel
        </Button>
      </Frame>,
    );
  }
  if (step.s === 'refused') {
    const person = step.person;
    return wrap(
      <Frame>
        <div className="space-y-2 text-center">
          <p className="text-2xl font-semibold">Not saved</p>
          <p className="text-neutral-600 dark:text-neutral-400">{step.message}</p>
        </div>
        <Button
          type="button"
          icon={null}
          variant="primary"
          className={BIG}
          onClick={() => {
            captures.current = [];
            setStep({ s: 'capture', person, kinds: pickKinds(), index: 0, run: Date.now(), retry: false });
          }}
        >
          Start the pictures again
        </Button>
        <Button type="button" icon={null} variant="secondary" className={MID} onClick={toPeople}>
          Cancel
        </Button>
      </Frame>,
    );
  }

  // ── 6. Remove a face ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const r = step;
  return wrap(
    <Frame>
      <div className="space-y-2 text-center">
        <p className="text-xl font-semibold">Remove {r.person.name}&apos;s face</p>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Their face data is deleted, and they clock in with a manager until they are enrolled again. Past clock-ins stay. Pick the reason.
        </p>
      </div>
      {r.error && <Banner full tone="error">{r.error}</Banner>}
      <div className="space-y-2" role="radiogroup" aria-label="Reason">
        {REMOVE_REASONS.map((reason) => (
          <Button
            key={reason}
            type="button"
            icon={null}
            role="radio"
            aria-checked={r.reason === reason}
            variant={r.reason === reason ? 'primary' : 'secondary'}
            disabled={r.busy}
            onClick={() => setStep({ ...r, reason, confirming: false })}
            className={MID}
          >
            {reason}
          </Button>
        ))}
      </div>
      {r.confirming && r.reason ? (
        <div className="space-y-2">
          <Banner full tone="warning">
            Remove {r.person.name}&apos;s face for this reason: {r.reason}? This cannot be undone.
          </Banner>
          <Button type="button" icon={null} variant="primary" disabled={r.busy} onClick={() => void submitRemove(r)} className={BIG}>
            Yes, remove
          </Button>
        </div>
      ) : (
        <Button type="button" icon={null} variant="primary" disabled={!r.reason || r.busy} onClick={() => setStep({ ...r, confirming: true })} className={BIG}>
          Remove face
        </Button>
      )}
      <Button type="button" icon={null} variant="secondary" disabled={r.busy} onClick={toPeople} className={MID}>
        Cancel
      </Button>
    </Frame>,
  );
}
