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

export function createPulsePoller(o: PollerOptions): Poller {
  let timer: ReturnType<typeof setInterval> | null = null;
  let last: Pulse | null = null;
  let inFlight = false;
  async function tick(): Promise<void> {
    if (!o.isVisible() || inFlight) return;
    inFlight = true;
    try {
      const p = await o.fetchPulse();
      if (!p) return;
      const before = last;
      last = p;
      o.onPulse?.(p);
      if (before && before.latestInboundAt !== p.latestInboundAt) o.onChange?.(p, before);
    } catch {
      // a failed ask is simply asked again next time
    } finally {
      inFlight = false;
    }
  }
  return {
    start() {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), o.intervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
  };
}

export async function fetchPulseFromServer(): Promise<Pulse | null> {
  const res = await fetch('/api/inbox/pulse', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) return null;
  const j = (await res.json()) as { latestInboundAt?: string | null; unanswered?: number };
  return { latestInboundAt: j.latestInboundAt ?? null, unanswered: Number(j.unanswered ?? 0) };
}

/** The tab title for a count: "(3) Inbox", or the plain title when nothing waits. */
export function titleFor(unanswered: number, plain: string): string {
  return unanswered > 0 ? `(${unanswered}) Inbox` : plain;
}
