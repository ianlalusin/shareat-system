import { unconfirmWalletPayment } from '@shareat/domain';
import { fail } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - take back a wallet payment confirmation. Body `{ orderId, reason }`. */
export async function POST(req: Request): Promise<Response> {
  if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
  return onlineAction('online-unconfirm-payment', req, (tx, actor, input, body) => unconfirmWalletPayment(tx, actor, { ...input, reason: body.reason as string }));
}
