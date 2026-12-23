/**
 * The physical-count expiry sweep (Ian, 22 Dec 2026: an expired count is AUTO-CANCELLED): every few minutes, over EVERY org, cancel each count
 * that is past its time limit and still open/counting/reviewing, freeing its rooms. One audit row per count (`stock.count_auto_cancelled`, reason `expired`).
 *
 * ## The rules that are easy to break
 *  - The org LIST is the scheduler's own (`listOrgsToRun`); each org's work runs under `withSystemOrgPrincipal` in its own transaction, so one org failing never stops the next.
 *  - "Past its time limit" is the database clock, decided inside `cancelExpiredCounts` (a guarded UPDATE). Re-running, or two runs at once, cancels nothing twice.
 *  - Like `lobby-nightly` and `tablet-nightly`, it is not a `SCHEDULER_JOBS` entry (`scheduler_runs.job` is a closed CHECK and widening it needs a migration this does not need):
 *    the run record is the exit code, the counts the script prints, and the audit rows themselves.
 *  - The freeze triggers already ignore an expired count by themselves; this sweep is what turns "unfrozen" into "cancelled" so the count cannot be committed later.
 */
import { withSystemOrgPrincipal } from '@shareat/db';
import { cancelExpiredCounts } from '../stock/count-expiry';
import { listOrgsToRun } from './index';

export interface CountExpirySweepOrgOutcome {
  readonly orgId: string;
  readonly ok: boolean;
  readonly cancelled?: number;
  /** Plain words, never a database message: the error class and, for a database error, its SQLSTATE. */
  readonly error?: string;
}

export interface CountExpirySweepResult {
  readonly outcomes: CountExpirySweepOrgOutcome[];
  readonly hadFailures: boolean;
}

function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return 'failed (not an Error)';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `${err.name} (SQLSTATE ${code})` : err.name;
}

export async function runCountExpirySweepJob(opts: {
  /** Narrow the org list (tests share one database with other orgs). Absent = every org. */
  orgIds?: readonly string[];
} = {}): Promise<CountExpirySweepResult> {
  const wanted = opts.orgIds ? new Set(opts.orgIds) : null;
  const orgIds = (await listOrgsToRun()).map((o) => o.id).filter((id) => wanted === null || wanted.has(id)).sort();

  const outcomes: CountExpirySweepOrgOutcome[] = [];
  for (const orgId of orgIds) {
    try {
      const ids = await withSystemOrgPrincipal(orgId, (tx) => cancelExpiredCounts(tx, orgId, { source: 'cron' }));
      outcomes.push({ orgId, ok: true, cancelled: ids.length });
    } catch (err) {
      outcomes.push({ orgId, ok: false, error: describeFailure(err) });
    }
  }
  return { outcomes, hadFailures: outcomes.some((o) => !o.ok) };
}
