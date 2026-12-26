import { markSiteOrderHandedOver } from '@shareat/domain';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - the food was handed over; only after the sale was rung. */
export async function POST(req: Request): Promise<Response> {
  return onlineAction('online-handed', req, markSiteOrderHandedOver);
}
