/** T-778 WO-4 - a phone's newest orders at one branch (`POST /api/site/my-orders`). Needs a token that proves the phone; uses up nothing. */
import { siteOrdersRepo, siteRepo, withSitePrincipal } from '@shareat/db';
import { provenPhoneOf, SiteRefusal, tokenRefusal, verifyCheckoutToken } from './checkout-token';
import { shownStatus, unpaidExpiryMinutes } from './status';

const MY_ORDERS_LIMIT = 20;

export interface MySiteOrdersInput {
  readonly orgId: string;
  readonly secret: string;
  readonly sessionToken: unknown;
  readonly store: string;
}

export async function listMySiteOrders(input: MySiteOrdersInput) {
  const { orgId } = input;
  const session = verifyCheckoutToken(input.sessionToken, input.secret);
  const phone = session ? provenPhoneOf(session) : null;
  if (!phone) throw tokenRefusal('my orders');

  const store = await withSitePrincipal(orgId, {}, (tx) => siteRepo.getLiveStoreByRef(tx, input.store));
  if (!store) throw new SiteRefusal(404, 'listMySiteOrders: no live store', 'That branch is not available for online ordering.');

  return withSitePrincipal(orgId, { phone, storeId: store.storeId }, async (tx) => {
    const minutes = await unpaidExpiryMinutes(tx, orgId);
    const orders = await siteOrdersRepo.newestOrdersOfPhone(tx, orgId, store.storeId, phone, MY_ORDERS_LIMIT);
    return {
      ok: true as const,
      orders: orders.map((o) => ({
        orderId: o.id,
        status: shownStatus(o, minutes),
        grandTotal: o.total,
        lineCount: o.lines.reduce((n, l) => n + l.qty, 0),
        createdAtMs: o.createdAtMs,
        fulfillmentType: o.fulfilment,
      })),
    };
  });
}
