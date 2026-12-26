import { markSiteOrderReady } from '@shareat/domain';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - the order is ready. */
export async function POST(req: Request): Promise<Response> {
  return onlineAction('online-ready', req, markSiteOrderReady);
}
