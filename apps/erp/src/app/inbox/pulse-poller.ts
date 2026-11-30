/**
 * T-665 S0b - the pure part of the inbox poller (no React, no DOM), so a unit test can drive it with fake timers.
 *
 * It asks `fetchPulse` every `intervalMs` WHILE `isVisible()`; a hidden tab asks nothing. The first answer is the baseline and never counts as a change. Every later answer where the
 * newest customer-message time differs calls `onChange` (the screen then refreshes its server components and chimes). `onPulse` sees every answer (title and badge).
 * shortcut: polling every 10 s; upgrade to server-sent events or the Firestore mirror only if the request load shows up in the performance feed.
 */
export interface Pulse {
  readonly latestInboundAt: string | null;
  readonly unanswered: number;
}

export interface PollerOptions {
  readonly fetchPulse: () => Promise<Pulse | null>;
  readonly intervalMs: number;
  readonly isVisible: () => boolean;
  readonly onChange?: (now: Pulse, before: Pulse) => void;
  readonly onPulse?: (now: Pulse) => void;
}

export interface Poller {
  start(): void;
  stop(): void;
  /** Ask once now (on focus / when the tab becomes visible). Does nothing while hidden. */
  tick(): Promise<void>;
}

/** The server said the session ended (401) or the person may no longer ask (403): polling stops for good. */
export class PulseAuthError extends Error {}

export function createPulsePoller(o: PollerOptions): Poller {
  let timer: ReturnType<typeof setInterval> | null = null;
  let last: Pulse | null = null;
  let inFlight = false;
  let stopped = false;
  async function tick(): Promise<void> {
    if (stopped || !o.isVisible() || inFlight) return;
    inFlight = true;
    try {
      const p = await o.fetchPulse();
      if (!p) return;
      const before = last;
      last = p;
      o.onPulse?.(p);
      if (before && before.latestInboundAt !== p.latestInboundAt) o.onChange?.(p, before);
    } catch (e) {
      // a failed ask is simply asked again next time, except a refused one: the session ended, so stop asking
      if (e instanceof PulseAuthError) stop();
      
    } finally {
      inFlight = false;
    }
  }
  function stop(): void {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }
  return {
    start() {
      if (timer || stopped) return;
      void tick();
      timer = setInterval(() => void tick(), o.intervalMs);
    },
    stop,
    tick,
  };
}

export const FETCH_TIMEOUT_MS = 8000;
/** An answer younger than this is reused by `fetchPulseShared` (the page poller asks every 10 s, so on /inbox the sidebar always reuses it). */
export const SHARED_FRESH_MS = 15_000;
let shared: { pulse: Pulse; at: number } | null = null;

export async function fetchPulseFromServer(): Promise<Pulse | null> {
  const res = await fetch('/api/inbox/pulse', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 401 || res.status === 403) throw new PulseAuthError(String(res.status));
  if (!res.ok) return null;
  const j = (await res.json()) as { latestInboundAt?: string | null; unanswered?: number };
  const pulse = { latestInboundAt: j.latestInboundAt ?? null, unanswered: Number(j.unanswered ?? 0) };
  shared = { pulse, at: Date.now() };
  return pulse;
}

/** The sidebar's ask: the page poller's latest answer when it is fresh, else one request of its own. One tab, one request per 10 s. */
export async function fetchPulseShared(): Promise<Pulse | null> {
  if (shared && Date.now() - shared.at < SHARED_FRESH_MS) return shared.pulse;
  return fetchPulseFromServer();
}

/** The tab title for a count: "(3) Inbox", or the plain title when nothing waits. */
export function titleFor(unanswered: number, plain: string): string {
  return unanswered > 0 ? `(${unanswered}) Inbox` : plain;
}
