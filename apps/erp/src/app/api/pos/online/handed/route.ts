import { markHandedOver } from '@shareat/domain';
import { fail } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - the food was handed over; only after the sale was rung. */
export async function POST(req: Request): Promise<Response> {
  if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
  return onlineAction('online-handed', req, markHandedOver);
}
