/**
 * T-778 WO-4 - one order for its owner (`POST /api/site/order-status`): the order token, or a token that proves the order's phone. The row-level
 * policy does the check; anything else is the same "not found".
 */
import { toBusinessDate } from '@shareat/core/datetime';
import { fromCentavos, money, toCentavos } from '@shareat/core/money';
import { siteOrdersRepo, withSitePrincipal, type SiteOrderRow, type Tx } from '@shareat/db';
import { ruleValue } from '../business-rules/rules';
import { orderTokenHash, provenPhoneOf, SiteRefusal, verifyCheckoutToken } from './checkout-token';
import { signSiteWalletQr } from './wallet-qr';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UNPAID = new Set(['awaiting_payment', 'expired', 'cancelled', 'rejected']);

export async function unpaidExpiryMinutes(tx: Tx, orgId: string): Promise<number> {
  return (await ruleValue(tx, orgId, 'online.unpaid_expiry_minutes', toBusinessDate(new Date()))).minutes();
}

/** An unpaid wallet order past the limit reads as expired even before the job has run. */
export function shownStatus(order: SiteOrderRow, expiryMinutes: number): string {
  return order.status === 'awaiting_payment' && order.ageSeconds > expiryMinutes * 60 ? 'expired' : order.status;
}

export interface SiteOrderStatusInput {
  readonly orgId: string;
  readonly secret: string;
  readonly orderId: string;
  readonly token: unknown;
  readonly sessionToken: unknown;
}

export async function getSiteOrderStatus(input: SiteOrderStatusInput) {
  const { orgId } = input;
  const notFound = () => new SiteRefusal(404, 'getSiteOrderStatus: no such order for this caller', 'Order not found.');
  if (!UUID_RE.test(input.orderId)) throw notFound();

  let owner: { tokenHash: string } | { phone: string };
  if (typeof input.token === 'string' && input.token !== '') {
    owner = { tokenHash: orderTokenHash(input.token) };
  } else {
    const session = verifyCheckoutToken(input.sessionToken, input.secret);
    const phone = session ? provenPhoneOf(session) : null;
    if (!phone) throw notFound();
    owner = { phone };
  }
  const order = await withSitePrincipal(orgId, owner, (tx) => siteOrdersRepo.orderById(tx, orgId, input.orderId));
  if (!order) throw notFound();

  const { contact, status } = await withSitePrincipal(orgId, { storeId: order.storeId }, async (tx) => ({
    contact: await siteOrdersRepo.storeContact(tx, orgId, order.storeId),
    status: shownStatus(order, await unpaidExpiryMinutes(tx, orgId)),
  }));

  const wallet = status === 'awaiting_payment' && contact?.walletName && contact.walletNumber ? { name: contact.walletName, number: contact.walletNumber } : null;
  const qrUrl = wallet && contact?.hasWalletQr ? await signSiteWalletQr(orgId, order.storeId) : null;

  return {
    ok: true as const,
    status,
    fulfillmentType: order.fulfilment,
    paymentMethod: order.payMethod,
    paid: order.payMethod === 'wallet' && !UNPAID.has(status),
    lines: order.lines.map((l) => ({
      name: l.variantLabel ? `${l.name} (${l.variantLabel})` : l.name,
      qty: l.qty,
      unitPrice: l.unitPrice,
      lineTotal: fromCentavos(toCentavos(money(l.unitPrice)) * BigInt(l.qty)),
      modifiers: l.optionNames,
    })),
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    grandTotal: order.total,
    name: order.contactName,
    phone: order.contactPhone,
    address: order.address,
    addressNotes: order.addressNotes,
    prepEtaMinutes: contact?.prepMinutes ?? null,
    contactPhone: contact?.contactPhone ?? null,
    paymentWallet: wallet ? { ...wallet, qrUrl } : null,
  };
}
