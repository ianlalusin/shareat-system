import { rejectOrCancelSiteOrder } from '@shareat/domain';
import { fail } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - reject (before Accept) or cancel (after it). Body `{ orderId, reason }`. */
export async function POST(req: Request): Promise<Response> {
  if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
  return onlineAction('online-reject', req, (tx, actor, input, body) => rejectOrCancelSiteOrder(tx, actor, { ...input, reason: body.reason as string }));
}
