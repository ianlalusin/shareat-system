/**
 * Server-only reads for `/settings/customer-app/feedback`, the diner feedback report. T-731 ruling 5.
 *
 * The page and the CSV route read the SAME filter from the same query string and the same domain call (`listFeedback`, which authorizes `manage_customer_app` at every store it is
 * asked about), so the file is always what the screen shows. The stores offered are the ones this person holds `manage_customer_app` at.
 */
import type { Actor } from '@shareat/auth';
import { toBusinessDate, addDays } from '@shareat/core/datetime';
import { listFeedback, type FeedbackReport } from '@shareat/domain';
import { heldStoresFor } from '@/lib/held-stores';
import { withOrgPrincipal } from '../../../expenses/lib';

/** How far back the report opens by default, in days. A view default, not a business rule. */
export const FEEDBACK_DEFAULT_DAYS = 30;

export interface FeedbackQuery {
  store?: string;
  from?: string;
  to?: string;
  stars?: string | string[];
}

export interface FeedbackFilter {
  /** `all` or one store id the person holds. */
  readonly store: string;
  readonly storeIds: string[];
  readonly from: string;
  readonly to: string;
  readonly stars: number[];
}

export async function heldCustomerAppStores(actor: Actor): Promise<{ id: string; name: string }[]> {
  return withOrgPrincipal(actor.orgId, (tx) => heldStoresFor(tx, actor, ['manage_customer_app']));
}

/** The query string, judged leniently (a bad value falls back to the default; the domain is the strict judge of what is read). */
export function filterOf(q: FeedbackQuery, stores: readonly { id: string }[], viewing: string | undefined): FeedbackFilter {
  const today = toBusinessDate();
  const store = q.store === 'all' || (q.store && stores.some((s) => s.id === q.store)) ? q.store! : viewing && stores.some((s) => s.id === viewing) ? viewing : 'all';
  const day = (v: string | undefined, d: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : d);
  const starList = (Array.isArray(q.stars) ? q.stars : q.stars ? [q.stars] : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5);
  return {
    store,
    storeIds: store === 'all' ? stores.map((s) => s.id) : [store],
    from: day(q.from, addDays(today, -(FEEDBACK_DEFAULT_DAYS - 1))),
    to: day(q.to, today),
    stars: [...new Set(starList)].sort(),
  };
}

export async function loadReport(actor: Actor, f: FeedbackFilter): Promise<FeedbackReport> {
  return withOrgPrincipal(actor.orgId, (tx) => listFeedback(tx, actor, { storeIds: f.storeIds, fromDay: f.from, toDay: f.to, stars: f.stars }));
}

/** The same query string for the CSV link. */
export function queryOf(f: FeedbackFilter): string {
  const p = new URLSearchParams({ store: f.store, from: f.from, to: f.to });
  for (const s of f.stars) p.append('stars', String(s));
  return p.toString();
}
