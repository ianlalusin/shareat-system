import { listOpenSiteOrders } from '@shareat/domain';
import { onlineRead } from '../handler';

export const dynamic = 'force-dynamic';

/** T-778 WO-5 - the store's website orders still to act on. The till polls this: a new order does not move the store's state version. */
export async function GET(): Promise<Response> {
  return onlineRead('online-list', listOpenSiteOrders);
}
