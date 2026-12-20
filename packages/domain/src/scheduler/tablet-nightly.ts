/**
 * T-766 S2 - the daily tablet clean-up, over EVERY org: (1) a linked tablet that is dead (removed, or unused for 30 days) has its LIVE clock terminal revoked ("Tablet unused 30 days" / "Tablet removed", audited as
 * the system); (2) tablet link requests older than 7 days are deleted.
 *
 * ## The rules that are easy to break
 *  - The org LIST is the scheduler's own (`listOrgsToRun`). Each org's revoke step runs under `withSystemOrgPrincipal` (role `shareat_app`, RLS on, the org set), in its own transaction: one org failing
 *    rolls back only itself and never stops the next.
 * - ⛔ The DELETE runs under `systemTransaction` (through `deleteOldTabletLinkRequests` in ./index, the scheduler's one call site) and nowhere else: the app role has no DELETE grant on `tablet_link_requests`, and that is right (migration 0354). Do not add one.
 *  - Like `lobby-nightly`, it is not a `SCHEDULER_JOBS` entry (`scheduler_runs.job` is a closed CHECK; widening it needs a migration this slice does not need). The run record is the exit code, the counts
 *    the script prints, and the systemd journal. Idempotent: re-running changes nothing.
 *  - Only counts are ever reported, never a name, a uid or a token.
 */
import { withSystemOrgPrincipal } from '@shareat/db';
import { revokeClocksOfDeadTablets } from '../attendance/tablet-clock';
import type { TerminalIdentityDriver } from '../attendance/terminals';
import { deleteOldTabletLinkRequests, listOrgsToRun } from './index';

/** Link requests older than this are deleted. */
export const TABLET_LINK_REQUEST_KEEP_DAYS = 7;

export interface TabletNightlyOrgOutcome {
  readonly orgId: string;
  readonly ok: boolean;
  readonly revoked?: number;
  readonly failed?: number;
  /** Plain words, never a database message: the error class and, for a database error, its SQLSTATE. */
  readonly error?: string;
}

export interface TabletNightlyResult {
  readonly outcomes: TabletNightlyOrgOutcome[];
  /** Link requests deleted (null when the delete itself failed). */
  readonly requestsDeleted: number | null;
  readonly hadFailures: boolean;
}

function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return 'failed (not an Error)';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `${err.name} (SQLSTATE ${code})` : err.name;
}

export async function runTabletNightlyJob(opts: {
  /** Disables a terminal's Firebase user. The CLI passes the real driver; a test passes a fake. */
  driver: Pick<TerminalIdentityDriver, 'disable'>;
  /** Narrow the org list (tests share one database with other orgs). Absent = every org. */
  orgIds?: readonly string[];
  /** Tests that share a database with other suites skip the cross-org delete. */
  deleteRequests?: boolean;
}): Promise<TabletNightlyResult> {
  const wanted = opts.orgIds ? new Set(opts.orgIds) : null;
  const orgIds = (await listOrgsToRun()).map((o) => o.id).filter((id) => wanted === null || wanted.has(id)).sort();

  const outcomes: TabletNightlyOrgOutcome[] = [];
  for (const orgId of orgIds) {
    try {
      const r = await withSystemOrgPrincipal(orgId, (tx) => revokeClocksOfDeadTablets(tx, orgId, opts.driver));
      outcomes.push({ orgId, ok: r.failed === 0, revoked: r.revoked, failed: r.failed, ...(r.failed > 0 ? { error: `${r.failed} terminal(s) could not be revoked` } : {}) });
    } catch (err) {
      outcomes.push({ orgId, ok: false, error: describeFailure(err) });
    }
  }

  let requestsDeleted: number | null = 0;
  if (opts.deleteRequests !== false) {
    try {
      requestsDeleted = await deleteOldTabletLinkRequests(TABLET_LINK_REQUEST_KEEP_DAYS);
    } catch {
      requestsDeleted = null;
    }
  }
  return { outcomes, requestsDeleted, hadFailures: requestsDeleted === null || outcomes.some((o) => !o.ok) };
}
