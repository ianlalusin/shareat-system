import { acceptSiteOrder } from '@shareat/domain';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - accept a website order into a take-out session. */
export async function POST(req: Request): Promise<Response> {
  return onlineAction('online-accept', req, acceptSiteOrder);
}
