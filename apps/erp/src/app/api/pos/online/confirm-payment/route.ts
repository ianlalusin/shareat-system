import { confirmWalletPayment } from '@shareat/domain';
import { fail } from '@/lib/pos-api';
import { isAllowedFetchSite } from '@/lib/same-origin';
import { onlineAction } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - confirm the wallet money arrived. Body `{ orderId, reference, tenderId, checkedApp: true }`. */
export async function POST(req: Request): Promise<Response> {
  if (!isAllowedFetchSite(req.headers)) return fail(403, 'Cross-site request refused.');
  return onlineAction('online-confirm-payment', req, (tx, actor, input, body) =>
    confirmWalletPayment(tx, actor, { ...input, reference: body.reference as string, tenderId: body.tenderId as string, checkedApp: body.checkedApp as boolean }));
}
