/**
 * T-778 WO-4 - unpaid wallet orders older than `online.unpaid_expiry_minutes` become `expired`, over every org. Run by the five-minute
 * `count-expiry-sweep` script, like the count sweep: not a `SCHEDULER_JOBS` entry; safe to run twice.
 */
import { siteOrdersRepo, withSystemOrgPrincipal } from '@shareat/db';
import { pgErrorOf } from '@shareat/db/pg-error';
import { listOrgsToRun } from '../scheduler/index';
import { unpaidExpiryMinutes } from './status';

export interface SiteOrderExpiryOrgOutcome {
  readonly orgId: string;
  readonly ok: boolean;
  readonly expired?: number;
  /** The error class and SQLSTATE only, never a database message. */
  readonly error?: string;
}

export interface SiteOrderExpiryResult {
  readonly outcomes: SiteOrderExpiryOrgOutcome[];
  readonly hadFailures: boolean;
}

export async function runSiteOrderExpiryJob(opts: {
  /** Narrow the org list (tests share one database). Absent = every org. */
  orgIds?: readonly string[];
} = {}): Promise<SiteOrderExpiryResult> {
  const wanted = opts.orgIds ? new Set(opts.orgIds) : null;
  const orgIds = (await listOrgsToRun()).map((o) => o.id).filter((id) => wanted === null || wanted.has(id)).sort();

  const outcomes: SiteOrderExpiryOrgOutcome[] = [];
  for (const orgId of orgIds) {
    try {
      const expired = await withSystemOrgPrincipal(orgId, async (tx) =>
        siteOrdersRepo.expireUnpaidOrders(tx, orgId, await unpaidExpiryMinutes(tx, orgId)),
      );
      outcomes.push({ orgId, ok: true, expired });
    } catch (err) {
      outcomes.push({ orgId, ok: false, error: `${err instanceof Error ? err.name : 'error'} (SQLSTATE ${pgErrorOf(err)?.code ?? 'none'})` });
    }
  }
  return { outcomes, hadFailures: outcomes.some((o) => !o.ok) };
}
