/**
 * Server-only reads for `/daily-review`. T-717 S1.
 *
 * ⭐ The page shows a stored digest, filtered to the viewer on every read: the stores they hold `view_daily_review` for, and for each hit the stores where they could open
 * the record's own screen. The filter itself is `visibleHits` in the domain; this file only asks the route map which stores those are.
 */
import { dailyReviewRepo } from '@shareat/db';
import { dailyReviewDay, isReviewDay, readDailyReview, type DailyReviewView, type StoreScopeFor } from '@shareat/domain';
import { can, type Actor } from '@shareat/auth';
import { listStoreIds } from '@/lib/store-scope';
import { withOrgPrincipal } from '../expenses/lib';

export { withOrgPrincipal };

export interface ViewerScope {
  readonly reviewStores: readonly string[] | undefined;
  readonly recordStoresFor: StoreScopeFor;
}

/** Which stores `actor` may open the review at, and each record screen at. `undefined` = every store. */
export async function viewerScope(actor: Actor): Promise<ViewerScope> {
  const reviewStores = await listStoreIds(actor, '/daily-review');
  const entries = await Promise.all(dailyReviewRepo.DAILY_RECORD_ROUTES.map(async (r) => [r as string, await listStoreIds(actor, r)] as const));
  const byRoute = new Map<string, readonly string[] | undefined>(entries);
  // A route the map does not know is closed, never open.
  return { reviewStores, recordStoresFor: (route) => (byRoute.has(route) ? byRoute.get(route) : []) };
}

export function pickDay(raw: string | undefined): string {
  return raw && isReviewDay(raw) ? raw : dailyReviewDay();
}

export async function reviewFor(actor: Actor, day: string, onlyStore?: string): Promise<DailyReviewView> {
  const scope = await viewerScope(actor);
  return withOrgPrincipal(actor.orgId, (tx) => readDailyReview(tx, actor, { businessDay: day, ...scope, ...(onlyStore ? { onlyStore } : {}) }));
}

/** The "Change the limits" link is for people who can edit business rules (the page it opens is gated by the same word, so this only hides a link that would refuse). */
export async function canChangeLimits(actor: Actor): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, (tx) => can(tx, actor, 'manage_business_rules', {}));
}
