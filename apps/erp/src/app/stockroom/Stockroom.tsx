'use client';
// busiest-first: the list of waiting items is the whole page; the room above it is chosen once. (T-683)

/**
 * T-785 S3 (WO-24) — the stockroom phone's one screen: sign in, choose a room, type what was counted, Confirm.
 *
 * ⛔ No recorded number, cost or price ever reaches this component. What was typed lives in this state: it stays for the same person through a PIN lock or a lost
 * connection, is cleared when another person signs in, and is not in the page while the phone is locked.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, Button, Combobox, Dialog, DialogActions, Field, FormGrid, Input, PageHeader, Select } from '@/components/ui';
import { actionFailureSentence } from '@/lib/action-failure';
import { waitFromNow } from '@/lib/pin-wait';
import { IdPinPad } from '../clock/Keypad';
import { stockroomPutAwayAction, stockroomSignInAction, stockroomSignOutAction, stockroomTouchAction, type PutAwayReply, type SignInReply } from './actions';

// From the actions' own answers: a browser file never names the domain package.
type StockroomView = Extract<SignInReply, { ok: true }>['view'];
type StockroomItem = StockroomView['items'][number];
type PutAwayReplyLine = Extract<PutAwayReply, { ok: true }>['lines'][number];

/** Five minutes without a tap, as the server has it (`STOCKROOM_IDLE_MINUTES`). */
export const IDLE_MS = 5 * 60 * 1000;
/** A tap tells the server at most this often. */
const TOUCH_EVERY_MS = 30 * 1000;
const ROOM_KEY = 'shareat.stockroom.room';
/** One hand, a dim room: everything that is tapped is at least 48px. */
const BIG = 'min-h-12 justify-center text-base';

interface Answer extends PutAwayReplyLine {
  readonly name: string;
  /** The number that was sent, for More coming with an empty box. */
  readonly sent: string;
}
interface Pending {
  readonly lines: readonly { itemId: string; name: string; unit: string; quantity: string }[];
  readonly answer: 'more_to_come' | null;
}

const mismatched = (a: Answer | undefined) => a?.outcome === 'fewer' || a?.outcome === 'more';

export function Stockroom({ storeName, initial }: { storeName: string; initial: StockroomView | null }) {
  const [view, setView] = useState<StockroomView | null>(initial);
  const [locked, setLocked] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [added, setAdded] = useState<readonly string[]>([]);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [roomId, setRoomId] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = useRef<string | null>(initial?.personId ?? null);
  const request = useRef<{ key: string; id: string } | null>(null);

  const clearTyped = () => {
    setValues({});
    setAdded([]);
    setAnswers({});
    setPending(null);
    setProblem(null);
    request.current = null;
  };

  useEffect(() => {
    try {
      setRoomId(window.localStorage.getItem(ROOM_KEY) ?? '');
    } catch {
      setRoomId('');
    }
  }, []);
  const chooseRoom = (id: string) => {
    setRoomId(id);
    try {
      window.localStorage.setItem(ROOM_KEY, id);
    } catch {
      // Private browsing: the room is asked for again next time.
    }
  };

  const signedIn = view !== null && !locked;
  useEffect(() => {
    if (!signedIn) return undefined;
    let lastTap = Date.now();
    let lastTold = Date.now();
    const lock = () => {
      setPending(null);
      setLocked(true);
    };
    const expired = () => Date.now() - lastTap >= IDLE_MS;
    const check = () => {
      if (expired()) lock();
    };
    const tap = () => {
      if (expired()) return lock();
      lastTap = Date.now();
      if (lastTap - lastTold < TOUCH_EVERY_MS) return;
      lastTold = lastTap;
      // A lost connection is not a lock: the server says so on the next Confirm.
      stockroomTouchAction().then((alive) => {
        if (alive === false) lock();
      }, () => undefined);
    };
    window.addEventListener('pointerdown', tap, true);
    window.addEventListener('keydown', tap, true);
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 5000);
    return () => {
      window.removeEventListener('pointerdown', tap, true);
      window.removeEventListener('keydown', tap, true);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, [signedIn]);

  const signedInAs = (next: StockroomView) => {
    if (owner.current !== next.personId) clearTyped();
    owner.current = next.personId;
    setView(next);
    setLocked(false);
    setProblem(null);
  };

  const signOut = useCallback(async () => {
    setBusy(true);
    try {
      await stockroomSignOutAction();
      owner.current = null;
      clearTyped();
      setView(null);
      setLocked(false);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(false);
    }
  }, []);

  if (!view || locked) {
    return (
      <Shell storeName={storeName}>
        <SignIn locked={locked} onSignedIn={signedInAs} />
        {locked ? (
          <Button variant="secondary" icon={null} className={`w-full ${BIG}`} disabled={busy} onClick={() => void signOut()}>
            Sign out
          </Button>
        ) : null}
        {problem ? <Banner full tone="warning">{problem}</Banner> : null}
      </Shell>
    );
  }

  const byId = new Map(view.items.map((i) => [i.itemId, i]));
  const waitingIds = new Set(view.waiting.map((w) => w.itemId));
  const extras = added.filter((id) => !waitingIds.has(id)).flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const rows: readonly StockroomItem[] = [...view.waiting, ...extras];
  const shownIds = new Set(rows.map((r) => r.itemId));
  const finished = Object.values(answers).filter((a) => !shownIds.has(a.itemId));
  const filled = rows.filter((r) => !r.recorded && (values[r.itemId] ?? '').trim() !== '').map((r) => ({ itemId: r.itemId, name: r.name, unit: r.unit, quantity: values[r.itemId]!.trim() }));
  const room = view.rooms.find((r) => r.id === roomId) ?? (view.rooms.length === 1 ? view.rooms[0] : undefined);

  const ask = (next: Pending) => {
    if (!room) return setProblem('Pick a room first.');
    setProblem(null);
    setPending(next);
  };

  const send = async () => {
    if (!pending || !room) return;
    const lines = pending.lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity }));
    // The same count sent again keeps its id, so a lost reply moves the goods once.
    const key = JSON.stringify([view.personId, room.id, lines, pending.answer]);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const sent = pending;
    setBusy(true);
    setProblem(null);
    try {
      const reply = await stockroomPutAwayAction({ requestId: request.current.id, roomId: room.id, lines, answer: sent.answer });
      if (!reply.ok) {
        if (reply.locked) return setLocked(true);
        return setProblem(reply.message);
      }
      request.current = null;
      setAnswers((old) => {
        const next = { ...old };
        for (const line of reply.lines) {
          const from = sent.lines.find((l) => l.itemId === line.itemId)!;
          next[line.itemId] = { ...line, name: from.name, sent: from.quantity };
        }
        return next;
      });
      setValues((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !lines.some((l) => l.itemId === id))));
      // A searched item stays only while it still wants a count.
      setAdded((old) => old.filter((id) => !reply.lines.some((l) => l.itemId === id && l.outcome !== 'fewer' && l.outcome !== 'more')));
      setView(reply.view);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  const addable = view.items.filter((i) => !shownIds.has(i.itemId)).map((i) => ({ id: i.itemId, label: i.name }));

  return (
    <Shell storeName={view.storeName}>
      <div className="flex items-center justify-between gap-4">
        <p data-person className="min-w-0 truncate text-base font-medium">{view.personName}</p>
        <Button variant="secondary" icon={null} className={BIG} disabled={busy} onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>

      <FormGrid>
        <Field label="Room" size="L">
          <Select name="roomId" className="min-h-12 text-base" value={room?.id ?? ''} onChange={(e) => chooseRoom(e.target.value)}>
            <option value="">Pick a room</option>
            {view.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      </FormGrid>

      <Button variant="primary" icon={null} aria-pressed="true" className={`w-full ${BIG}`}>
        In
      </Button>

      {rows.length === 0 ? <p className="text-base text-muted">Nothing is waiting.</p> : null}
      <ul className="space-y-2">
        {rows.map((r) => {
          const answer = answers[r.itemId];
          const typed = (values[r.itemId] ?? '').trim();
          return (
            <li key={r.itemId} data-line={r.name} className="space-y-2 rounded-lg border border-surface-border p-2">
              <label className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-base font-medium">{r.name}</span>
                {r.recorded ? null : (
                  <span className="flex shrink-0 basis-2/5 items-center gap-2">
                    <Input
                      id={`count-${r.itemId}`}
                      aria-label={`${r.name}, ${r.unit}`}
                      inputMode="decimal"
                      autoComplete="off"
                      enterKeyHint="next"
                      className="min-h-12 min-w-0 text-right text-lg tabular-nums"
                      value={values[r.itemId] ?? ''}
                      onChange={(e) => setValues((old) => ({ ...old, [r.itemId]: e.target.value }))}
                    />
                  </span>
                )}
                <span className="shrink-0 text-sm text-muted">{r.unit}</span>
              </label>
              {r.recorded ? <p className="text-sm text-muted">You recorded this delivery. Another person must count it in.</p> : null}
              {answer ? (
                <p role="status" className={`text-sm font-semibold ${mismatched(answer) ? 'text-warning-ink' : 'text-success-ink'}`}>
                  {answer.message}
                </p>
              ) : null}
              {answer && mismatched(answer) ? (
                <div className="flex flex-wrap items-center gap-2">
                  {answer.lastTry ? <span className="text-sm font-semibold">Last count</span> : null}
                  <Button
                    variant="secondary"
                    icon={null}
                    className={BIG}
                    disabled={busy}
                    onClick={() => {
                      setValues((old) => ({ ...old, [r.itemId]: '' }));
                      document.getElementById(`count-${r.itemId}`)?.focus();
                    }}
                  >
                    Count again
                  </Button>
                  {answer.outcome === 'fewer' ? (
                    <Button
                      variant="secondary"
                      icon={null}
                      className={BIG}
                      title="More to come"
                      disabled={busy}
                      onClick={() => ask({ lines: [{ itemId: r.itemId, name: r.name, unit: r.unit, quantity: typed || answer.sent }], answer: 'more_to_come' })}
                    >
                      More coming
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {finished.length > 0 ? (
        <ul data-finished className="space-y-2">
          {finished.map((a) => (
            <li key={a.itemId} role="status" className="text-sm">
              <span className="font-medium">{a.name}</span> <span className="text-success-ink">{a.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="[&_[role=option]]:min-h-12 [&_input]:min-h-12 [&_input]:text-base">
        <FormGrid>
          <Field label="Add item" size="L">
            <Combobox name="addItem" groups={[{ options: addable }]} value="" placeholder="Type a name" onChange={(id) => id && setAdded((old) => [...old, id])} />
          </Field>
        </FormGrid>
      </div>

      {problem ? <Banner full tone="warning">{problem}</Banner> : null}
      <div className="sticky bottom-0 bg-canvas py-2">
        <Button variant="primary" icon={null} className={`w-full ${BIG}`} disabled={busy || filled.length === 0} onClick={() => ask({ lines: filled, answer: null })}>
          Confirm
        </Button>
      </div>

      <Dialog open={pending !== null} onClose={() => setPending(null)} title={room?.name ?? 'Room'} size="sm">
        <ul className="space-y-2">
          {pending?.lines.map((l) => (
            <li key={l.itemId} className="flex justify-between gap-4 text-base">
              <span className="min-w-0">{l.name}</span>
              <span className="shrink-0 font-semibold tabular-nums">
                {l.quantity} {l.unit}
              </span>
            </li>
          ))}
        </ul>
        <DialogActions>
          <Button variant="secondary" icon={null} className={BIG} disabled={busy} onClick={() => setPending(null)}>
            Cancel
          </Button>
          <Button variant="primary" icon={null} className={BIG} disabled={busy} onClick={() => void send()}>
            Confirm
          </Button>
        </DialogActions>
      </Dialog>
    </Shell>
  );
}

function Shell({ storeName, children }: { storeName: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto min-h-dvh max-w-md space-y-4 bg-canvas p-4 text-ink">
      <PageHeader title={storeName} />
      {children}
    </main>
  );
}

/** Employee ID, then PIN, on the clock's number pad: big keys, one hand, and the server's short wait after a wrong try. */
function SignIn({ locked, onSignedIn }: { locked: boolean; onSignedIn: (view: StockroomView) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [until, setUntil] = useState<number | null>(null);

  const submit = async (staffCode: string, pin: string) => {
    const data = new FormData();
    data.set('staffCode', staffCode);
    data.set('pin', pin);
    setBusy(true);
    setProblem(null);
    try {
      const reply = await stockroomSignInAction(data);
      if (reply.ok) return onSignedIn(reply.view);
      setProblem(reply.message);
      setUntil(reply.waitSeconds === undefined ? null : waitFromNow(reply.waitSeconds));
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <IdPinPad
      title={locked ? 'Enter your PIN again' : 'Sign in'}
      idHint="Employee ID"
      pinHint="PIN"
      error={problem}
      busy={busy}
      waitUntil={until}
      onComplete={(staffCode, pin) => void submit(staffCode, pin)}
    />
  );
}
