/**
 * Server-only reads for `/daily-review/vendors`: the customers and suppliers that were ADDED (Ian, 22 Dec 2026), for the manager's daily look.
 * The gate (`approve_supplier`) is inside `readAddedVendors`, not here.
 */
import { isReviewDay, readAddedVendors, type AddedVendorRow } from '@shareat/domain';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import type { Actor } from '@shareat/auth';
import { withOrgPrincipal } from '../../expenses/lib';
import { heldStoresFor } from '@/lib/held-stores';

export { withOrgPrincipal };
export type { AddedVendorRow };

export type VendorStatusFilter = 'unreviewed' | 'reviewed' | 'all';

/** Last 7 Manila days by default; a bad date falls back rather than erroring. */
export function pickRange(from: string | undefined, to: string | undefined): { from: string; to: string } {
  const today = toBusinessDate();
  const t = to && isReviewDay(to) ? to : today;
  const f = from && isReviewDay(from) ? from : addDays(parseBusinessDate(t), -6);
  return f <= t ? { from: f, to: t } : { from: t, to: t };
}

export async function holdsVendorReviewStore(actor: Actor): Promise<boolean> {
  return (await withOrgPrincipal(actor.orgId, (tx) => heldStoresFor(tx, actor, ['approve_supplier']))).length > 0;
}

export async function addedVendorsFor(actor: Actor, range: { from: string; to: string }): Promise<AddedVendorRow[]> {
  return withOrgPrincipal(actor.orgId, (tx) => readAddedVendors(tx, actor, { fromDay: range.from, toDay: range.to }));
}