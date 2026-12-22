/**
 * The physical-count TIME LIMIT (Ian, 22 Dec 2026): a count freezes its rooms for a limited time, then is CANCELLED automatically.
 *
 * - The limits are business rules (`stock.count_time_limit_default_hours`, `stock.count_time_limit_max_hours`), read here for the screen and for `openCountSession`.
 * - "Expired" is decided by the DATABASE clock (`expires_at <= now()` inside the repo's SQL), never by `new Date()`. The deadline is computed in SQL too.
 * - `cancelExpiredCounts` is the one cancel path: the periodic sweep (`scheduler/count-expiry-sweep.ts`) and the inline refusal in the count workflow both call it.
 *   A guarded UPDATE, so it is idempotent and safe when two runs overlap; one audit row per count it really cancelled.
 */
import { auditLogRepo, countSessionsRepo, stockUsageRepo, type AuditLogSource, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { loadRuleBook } from '../business-rules/rules';

/** What a person is told when they touch a count that ran out of time. */
export const COUNT_EXPIRED_REASON = 'This count ran past its time limit and was cancelled. Start a new count.';

export interface CountTimeLimits {
  /** Hours given to a count when the person opening it does not choose. Never more than `maxHours`. */
  readonly defaultHours: number;
  readonly maxHours: number;
}

export async function countTimeLimits(tx: Tx, orgId: string): Promise<CountTimeLimits> {
  const book = await loadRuleBook(tx, orgId, ['stock.count_time_limit_default_hours', 'stock.count_time_limit_max_hours']);
  const today = toBusinessDate();
  const maxHours = book.valueOn('stock.count_time_limit_max_hours', today).hours();
  const defaultHours = Math.min(book.valueOn('stock.count_time_limit_default_hours', today).hours(), maxHours);
  return { defaultHours, maxHours };
}

/**
 * Cancels every count of the org that is past its time limit and still freezing a room (or just `sessionId`), and writes one audit row each.
 * Returns the ids it cancelled; a count already cancelled, committed or swept by someone else is not in the answer.
 * `closed_by` is the org's system person (the same one the usage auto-post uses), because a cancelled count must name a person.
 */
export async function cancelExpiredCounts(
  tx: Tx,
  orgId: string,
  opts: { readonly source: AuditLogSource; readonly sessionId?: string },
): Promise<string[]> {
  // Nothing to do: do not create the system person just to cancel nothing.
  if ((await countSessionsRepo.countExpiredSessions(tx, orgId, opts.sessionId)) === 0) return [];
  const system = await stockUsageRepo.systemAuthorId(tx, orgId, opts.source);
  const cancelled = await countSessionsRepo.cancelExpiredSessions(tx, orgId, { closedBy: system, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) });
  for (const c of cancelled) {
    await auditLogRepo.appendSystem(tx, orgId, {
      action: 'stock.count_auto_cancelled',
      storeId: c.storeId,
      entityId: c.id,
      before: { status: 'in progress', expiresAt: c.expiresAt ? c.expiresAt.toISOString() : null },
      after: { status: 'cancelled', reason: 'expired' },
      source: opts.source,
    });
  }
  return cancelled.map((c) => c.id);
}
