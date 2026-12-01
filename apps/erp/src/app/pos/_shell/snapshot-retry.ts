/**
 * POS-FIX - a paired, online tablet with NO usable menu must keep trying, not wait for the 5-minute beat (Ian, 30 Nov 2026: the banner sat
 * for 15+ minutes). Pure scheduling, tested with fake timers; the hook only calls it.
 */
export const POS_SNAPSHOT_RETRY_MS = 30_000;

/** Retry while the tablet is paired, online, has finished its first refresh (`usable === false`), and is not un-paired. Stops the moment it is usable. */
export function shouldRetrySnapshot(s: { paired: boolean; online: boolean; usable: boolean | null; unpaired: boolean }): boolean {
  return s.paired && s.online && s.usable === false && !s.unpaired;
}

/** Runs `run` every `intervalMs`, and at once when `immediate`. Returns the stop function. */
export function armSnapshotRetry(run: () => unknown, o: { intervalMs?: number; immediate?: boolean } = {}): () => void {
  if (o.immediate) run();
  const t = setInterval(run, o.intervalMs ?? POS_SNAPSHOT_RETRY_MS);
  return () => clearInterval(t);
}

/** Overlap guard: a call made while the previous one is still running does nothing (a retry tick, the 5-minute beat and the menu clock can coincide). */
export function guardOverlap(fn: () => Promise<void>): () => Promise<void> {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  };
}
