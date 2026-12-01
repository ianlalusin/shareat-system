/**
 * POS-FIX (Ian, 30 Nov 2026: dozens of aborted /api/pos/state requests within milliseconds while a payment saved). `usePosState` kept its in-flight flag
 * and its clock INSIDE the effect, so every time the shell re-mounted or the effect re-ran (a route change, a boundary re-suspending) it started a fresh
 * flag and fired a fresh request at once, while the previous one was cancelled. This gate lives at module level: one poll in flight per store across
 * every mount, and an ordinary tick (mount, beat, tab visible) never starts within `minGapMs` of the last start. An explicit refresh (`force`: the drain
 * or sold-out asked for a fresh answer) still goes through the minimum gap, but joins a request already in flight instead of starting another.
 */
export const POS_POLL_MIN_GAP_MS = 1000;

export function makePollGate(now: () => number = Date.now, minGapMs = POS_POLL_MIN_GAP_MS) {
  const inFlight = new Map<string, Promise<void>>();
  const lastStart = new Map<string, number>();
  return {
    /** Runs `poll` unless one is already in flight for `key` (then returns that one) or an ordinary tick came too soon (then returns resolved, no request). */
    run(key: string, poll: () => Promise<void>, force = false): Promise<void> {
      const running = inFlight.get(key);
      if (running) return running;
      const t = now();
      if (!force && t - (lastStart.get(key) ?? -Infinity) < minGapMs) return Promise.resolve();
      lastStart.set(key, t);
      const p = poll().finally(() => inFlight.delete(key));
      inFlight.set(key, p);
      return p;
    },
  };
}

/** One gate for the whole page. */
export const posPollGate = makePollGate();
