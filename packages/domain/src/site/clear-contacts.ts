/**
 * T-778 WO-33 - website orders untouched for longer than `online.retention_days` lose their contact details, over every org. Cannot be
 * undone. Run by the five-minute `count-expiry-sweep` script; safe to run twice. Counts only, in the result and in the audit row.
 */
import { toBusinessDate } from '@shareat/core/datetime';
import { auditLogRepo, siteOrdersRepo, withSystemOrgPrincipal } from '@shareat/db';
import { pgErrorOf } from '@shareat/db/pg-error';
import { ruleValue } from '../business-rules/rules';
import { listOrgsToRun } from '../scheduler/index';

export interface SiteOrderContactClearOrgOutcome {
  readonly orgId: string;
  readonly ok: boolean;
  readonly cleared?: number;
  /** The error class and SQLSTATE only, never a database message. */
  readonly error?: string;
}

export interface SiteOrderContactClearResult {
  readonly outcomes: SiteOrderContactClearOrgOutcome[];
  readonly hadFailures: boolean;
}

export async function runSiteOrderContactClearJob(opts: {
  /** Narrow the org list (tests share one database). Absent = every org. */
  orgIds?: readonly string[];
} = {}): Promise<SiteOrderContactClearResult> {
  const wanted = opts.orgIds ? new Set(opts.orgIds) : null;
  const orgIds = (await listOrgsToRun()).map((o) => o.id).filter((id) => wanted === null || wanted.has(id)).sort();

  const outcomes: SiteOrderContactClearOrgOutcome[] = [];
  for (const orgId of orgIds) {
    try {
      const cleared = await withSystemOrgPrincipal(orgId, async (tx) => {
        const retentionDays = (await ruleValue(tx, orgId, 'online.retention_days', toBusinessDate())).days();
        const orders = await siteOrdersRepo.clearOldOrderContacts(tx, orgId, retentionDays);
        if (orders > 0) {
          await auditLogRepo.appendSystem(tx, orgId, {
            action: 'site_order.contacts_cleared',
            storeId: null,
            entityId: orgId,
            before: null,
            after: { orders, retentionDays },
            source: 'cron',
          });
        }
        return orders;
      });
      outcomes.push({ orgId, ok: true, cleared });
    } catch (err) {
      outcomes.push({ orgId, ok: false, error: `${err instanceof Error ? err.name : 'error'} (SQLSTATE ${pgErrorOf(err)?.code ?? 'none'})` });
    }
  }
  return { outcomes, hadFailures: outcomes.some((o) => !o.ok) };
}
