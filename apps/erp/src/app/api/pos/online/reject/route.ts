import { rejectOrCancelSiteOrder } from '@shareat/domain';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - reject (before Accept) or cancel (after it). Body `{ orderId, reason }`. */
export async function POST(req: Request): Promise<Response> {
  return onlineAction('online-reject', req, (tx, actor, input, body) => rejectOrCancelSiteOrder(tx, actor, { ...input, reason: body.reason as string }));
}
