/**
 * DEF-985 (T-663 C-01) - when the outbox stops sending for a reason that will not fix itself, the till says so. Pure.
 *
 * A drain that stopped on `network` or ran to `empty` is not stuck (offline has its own band; empty means nothing is waiting). A 401 keeps its own
 * "tablet un-paired" banner. What is left, an HTTP refusal or a `retry` answer, repeats every 10 s with the same batch and blocks every sale behind it.
 * Never blames the internet: that sentence belongs to the `network` stop alone.
 */
import type { DrainReport } from '@/lib/pos-device';

export interface SendStuck {
  stopped: 'http' | 'retry';
  status?: number;
  /** The server's own refusal sentence, when it gave one. */
  message?: string;
}

/** The stuck state a finished drain leaves behind, or null when it is not stuck. */
export function stuckFromReport(r: Pick<DrainReport, 'stopped' | 'status' | 'message'>): SendStuck | null {
  if (r.stopped === 'empty' || r.stopped === 'network') return null;
  if (r.stopped === 'http' && r.status === 401) return null;
  return { stopped: r.stopped, ...(r.status === undefined ? {} : { status: r.status }), ...(r.message ? { message: r.message } : {}) };
}

/** True when the banner and the warning pill should show: something is waiting AND the last send stopped for good reason. */
export const isStuck = (pending: number, stuck: SendStuck | null): boolean => pending > 0 && stuck !== null;

const stripEnd = (s: string): string => s.trim().replace(/[.\s]+$/, '');

/** '{N} sale(s) not sent: {server sentence}. Tell a manager.' */
export function stuckBannerText(pending: number, stuck: SendStuck): string {
  const why = stuck.message
    ? stripEnd(stuck.message)
    : stuck.status !== undefined
      ? `the server refused them (code ${stuck.status})`
      : 'the server has not accepted them yet';
  return `${pending} ${pending === 1 ? 'sale' : 'sales'} not sent: ${why}. Tell a manager.`;
}

/** Runs a drain; a throw (IndexedDB, quota, a code fault) comes back as the screen sentence instead of an unhandled rejection from `void drainNow()`. */
export async function settleDrain(run: () => Promise<DrainReport>): Promise<{ report: DrainReport } | { fault: string; error: unknown }> {
  try {
    return { report: await run() };
  } catch (error) {
    return { fault: storageFaultText(error), error };
  }
}

/** The sentence when reading or writing this tablet's own storage throws while sending. */
export function storageFaultText(err: unknown): string {
  const message = err instanceof Error && err.message ? err.message : String(err);
  return `Sales can't be saved on this tablet: ${stripEnd(message)}. Tell a manager.`;
}
