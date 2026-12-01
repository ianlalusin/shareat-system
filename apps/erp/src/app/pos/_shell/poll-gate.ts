/**
 * POS-FIX (Ian, 30 Nov 2026: dozens of aborted /api/pos/state requests within milliseconds while a payment saved). `usePosState` kept its in-flight flag
 * and its clock INSIDE the effect, so every time the shell re-mounted or the effect re-ran (a route change, a boundary re-suspending) it started a fresh
 * flag and fired a fresh request at once, while the previous one was cancelled. This gate lives at module level: one poll in flight per store across
 * every mount, and an ordinary tick (mount, beat, tab visible) never starts within `minGapMs` of the last start. An explicit refresh (`force`: the drain
 * or sold-out asked for a fresh answer) still goes through the minimum gap, but joins a request already in flight instead of starting another.
 */
export const POS_POLL_MIN_GAP_MS = 1000;
/** A gated request is aborted after this long, so the in-flight flag always clears (a hung fetch must not freeze the POS until reload). */
export const POS_FETCH_TIMEOUT_MS = 10_000;
/** An in-flight entry older than this is treated as dead by `run`, whatever its promise is doing. */
export const POS_INFLIGHT_DEAD_MS = 12_000;

/** `fetch` that gives up after `timeoutMs`: aborts the request AND rejects, even when the fetch implementation ignores the signal. */
export function fetchWithTimeout(f: typeof fetch, timeoutMs = POS_FETCH_TIMEOUT_MS): typeof fetch {
  return (input, init) => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctl.abort();
        reject(Object.assign(new Error('The request timed out.'), { name: 'TimeoutError' }));
      }, timeoutMs);
    });
    return Promise.race([f(input, { ...init, signal: ctl.signal }), timeout]).finally(() => clearTimeout(timer));
  };
}

export function makePollGate(now: () => number = Date.now, minGapMs = POS_POLL_MIN_GAP_MS, deadMs = POS_INFLIGHT_DEAD_MS) {
  const inFlight = new Map<string, { p: Promise<void>; startedAt: number }>();
  const lastStart = new Map<string, number>();
  const followUp = new Map<string, Promise<void>>();
  const start = (key: string, poll: () => Promise<void>): Promise<void> => {
    const t = now();
    lastStart.set(key, t);
    const entry = { p: undefined as unknown as Promise<void>, startedAt: t };
    entry.p = poll().finally(() => {
      if (inFlight.get(key) === entry) inFlight.delete(key);
    });
    inFlight.set(key, entry);
    return entry.p;
  };
  return {
    /**
     * Runs `poll` unless one is already in flight for `key` (then returns that one) or an ordinary tick came too soon (then returns resolved, no request).
     * `force` (the drain finished and wants an answer newer than itself) never joins a poll already out, which may have been asked before the drain
     * finished: it waits for it, then starts ONE fresh poll that every forced caller shares. `ignoreGap` (a first tick on mount) skips the minimum gap only.
     */
    run(key: string, poll: () => Promise<void>, force = false, ignoreGap = false): Promise<void> {
      const running = inFlight.get(key);
      if (running && now() - running.startedAt < deadMs) {
        if (!force) return running.p;
        const queued = followUp.get(key);
        if (queued) return queued;
        const next = running.p.catch(() => undefined).then(() => {
          followUp.delete(key);
          return start(key, poll);
        });
        followUp.set(key, next);
        return next;
      }
      if (!force && !ignoreGap && now() - (lastStart.get(key) ?? -Infinity) < minGapMs) return Promise.resolve();
      return start(key, poll);
    },
  };
}

/** One gate for the whole page. */
export const posPollGate = makePollGate();
