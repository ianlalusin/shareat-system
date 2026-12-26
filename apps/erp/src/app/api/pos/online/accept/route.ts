import { acceptSiteOrder } from '@shareat/domain';
import { fail } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - accept a website order into a take-out session. */
export async function POST(req: Request): Promise<Response> {
  if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
  return onlineAction('online-accept', req, acceptSiteOrder);
}
