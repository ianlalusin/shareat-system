/**
 * T-778 WO-4 - place one website order (`POST /api/site/order`), all under `shareat_site`. The server prices it from the menu as it is now; the
 * page's prices are never used. Personal data goes to the order row only, never to a log or an error message.
 */
import { randomUUID } from 'node:crypto';
import { toBusinessDate } from '@shareat/core/datetime';
import { compare, decimal, money } from '@shareat/core/money';
import { siteOrdersRepo, siteRepo, withSitePrincipal, type SiteOrderRow, type Tx } from '@shareat/db';
import { isUniqueViolation } from '@shareat/db/pg-error';
import { loadRuleBook } from '../business-rules/rules';
import { normalizePhone } from '../loyalty/codes';
import { orderTokenHash, orderTokenOf, provenPhoneOf, signSessionToken, SiteRefusal, tokenRefusal, verifyCheckoutToken } from './checkout-token';
import { quoteSiteOrder, type SiteQuoteLineInput, type SiteQuoteResult } from './quote';

export interface PlaceSiteOrderInput {
  readonly orgId: string;
  readonly secret: string;
  readonly checkoutToken: unknown;
  readonly store: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly fulfilment: string;
  readonly address: string;
  readonly addressNotes: string;
  readonly notes: string;
  readonly geoLat: number | null;
  readonly geoLng: number | null;
  readonly payMethod: string;
  readonly lines: readonly SiteQuoteLineInput[];
  /** The total the page showed, if it sent one. */
  readonly shownTotal: string | null;
  /** True when this network address may place one more order, given `online.order_limit_per_address`. */
  readonly admitAddress: (limit: number) => boolean;
}

export type PlaceSiteOrderResult =
  | {
      readonly kind: 'placed';
      readonly orderId: string;
      readonly publicToken: string;
      readonly status: string;
      readonly total: string;
      readonly sessionToken: string | null;
    }
  | { readonly kind: 'price_changed'; readonly quote: SiteQuoteResult };

const BAD_INPUT = 'Please check your order details and try again.';

const refuseInput = (why: string, sentence: string = BAD_INPUT): SiteRefusal => new SiteRefusal(422, `placeSiteOrder: ${why}`, sentence);

/** Trimmed text within `max`, or null when empty. Control characters are refused (line breaks only where `multiline`). */
function textOf(raw: string, field: string, max: number, multiline = false): string | null {
  const value = raw.trim();
  const checked = multiline ? value.replace(/[\r\n\t]/g, ' ') : value;
  if (value.length > max || /\p{Cc}/u.test(checked)) throw refuseInput(`bad ${field}`);
  return value === '' ? null : value;
}

/** A cart as a multiset of lines; equal lines stay apart, as the quote keeps them. */
const cartOf = (lines: readonly { variantId: string; optionValueIds?: readonly string[]; qty: number }[]): string =>
  JSON.stringify(lines.map((l) => JSON.stringify([l.variantId, [...(l.optionValueIds ?? [])].sort(), l.qty])).sort());

export async function placeSiteOrder(input: PlaceSiteOrderInput): Promise<PlaceSiteOrderResult> {
  const { orgId, secret } = input;
  const token = verifyCheckoutToken(input.checkoutToken, secret);
  if (!token) throw tokenRefusal('place order');

  const phone = normalizePhone(token.channel === 'sms' ? token.dest : input.phone);
  const proven = provenPhoneOf(token);
  const publicToken = phone ? orderTokenOf(token.jti, phone, secret) : '';
  const tokenHash = phone ? orderTokenHash(publicToken) : '';
  const answer = (order: { id: string; status: string; total: string }): PlaceSiteOrderResult => ({
    kind: 'placed',
    orderId: order.id,
    publicToken,
    status: order.status,
    total: order.total,
    sessionToken: proven ? signSessionToken(proven, secret) : null,
  });
  const prior = (tx: Tx): Promise<SiteOrderRow | null> => siteOrdersRepo.orderByTokenHash(tx, orgId, tokenHash);
  const store = await withSitePrincipal(orgId, {}, (tx) => siteRepo.getLiveStoreByRef(tx, input.store));
  const codeUsed = (): SiteRefusal => new SiteRefusal(409, 'placeSiteOrder: code already used', 'This code was already used. Please verify again.');
  const replay = (order: SiteOrderRow): PlaceSiteOrderResult => {
    const same =
      (!store || store.storeId === order.storeId) &&
      input.fulfilment === order.fulfilment &&
      input.payMethod === order.payMethod &&
      cartOf(input.lines.map((l) => ({ ...l, qty: l.quantity }))) === cartOf(order.lines);
    if (!same) throw codeUsed();
    return answer(order);
  };

  // A repeated post gets its order back before any check that may have changed since.
  if (tokenHash) {
    const found = await withSitePrincipal(orgId, { tokenHash }, prior);
    if (found) return replay(found);
  }

  const name = textOf(input.name, 'name', 120);
  if (!name) throw refuseInput('no name', 'Please enter your name.');
  const email = textOf(token.channel === 'email' ? token.dest : input.email, 'email', 254)?.toLowerCase() ?? null;
  if (email && !email.includes('@')) throw refuseInput('bad email', 'Please check your email address.');
  const address = textOf(input.address, 'address', 300, true);
  const addressNotes = textOf(input.addressNotes, 'address notes', 300, true);
  const notes = textOf(input.notes, 'notes', 500, true);
  const payMethod = input.payMethod;
  if (payMethod !== 'cod' && payMethod !== 'wallet') throw refuseInput('bad pay method', 'Choose cash or online payment.');

  if (!store) throw new SiteRefusal(404, 'placeSiteOrder: no live store', 'That branch is not available for online ordering.');

  try {
    return await withSitePrincipal(orgId, { storeId: store.storeId, tokenHash, phone: phone ?? '' }, async (tx) => {
      if (phone) {
        await siteOrdersRepo.lockForOrdering(tx, `site-order-phone:${orgId}:${phone}`);
        const found = await prior(tx);
        if (found) return replay(found);
      }

      const quote = await quoteSiteOrder(tx, orgId, store, {
        fulfilment: input.fulfilment as SiteQuoteResult['fulfilment'],
        lines: input.lines,
        geoLat: input.geoLat,
        geoLng: input.geoLng,
      });
      const delivery = quote.fulfilment === 'delivery';
      if (delivery && !address) throw refuseInput('no address', 'Please enter a delivery address.');
      if (!phone) throw refuseInput('no mobile number', 'Please enter a Philippine mobile number, like 09XX XXX XXXX.');

      if (payMethod === 'wallet') {
        const contact = await siteOrdersRepo.storeContact(tx, orgId, store.storeId);
        if (!contact?.walletName?.trim() || !contact.walletNumber?.trim()) {
          throw refuseInput('no wallet at store', 'Online payment is not available at this branch. Choose cash.');
        }
      }

      const keys = ['online.order_limit_per_phone', 'online.unpaid_cap_per_store', 'online.order_limit_per_address'] as const;
      const rules = await loadRuleBook(tx, orgId, keys);
      const today = toBusinessDate(new Date());
      const limit = (key: (typeof keys)[number]): number => rules.valueOn(key, today).count();
      const cap = (key: (typeof keys)[number]): bigint => BigInt(limit(key));

      if ((await siteOrdersRepo.countUnpaidOrdersOfPhone(tx, orgId, phone)) >= cap('online.order_limit_per_phone')) {
        throw new SiteRefusal(429, 'placeSiteOrder: phone at its limit', 'You already have the most unpaid orders allowed. Please wait for one to finish.');
      }
      if (payMethod === 'wallet') {
        await siteOrdersRepo.lockForOrdering(tx, `site-order-store:${orgId}:${store.storeId}`);
        if ((await siteOrdersRepo.countUnpaidWalletOrdersOfStore(tx, store.storeId)) >= cap('online.unpaid_cap_per_store')) {
          throw new SiteRefusal(429, 'placeSiteOrder: store at its unpaid cap', 'This branch has too many unpaid online orders right now. Choose cash or try again later.');
        }
      }

      if (input.shownTotal !== null) {
        if (!/^\d{1,9}(\.\d{1,2})?$/.test(input.shownTotal)) throw refuseInput('bad shown total');
        if (compare(money(input.shownTotal), quote.total) !== 0) return { kind: 'price_changed' as const, quote };
      }
      if (!input.admitAddress(limit('online.order_limit_per_address'))) {
        throw new SiteRefusal(429, 'placeSiteOrder: address at its limit', 'Too many orders from this connection. Please try again in a few minutes.');
      }

      const id = randomUUID();
      const status = payMethod === 'wallet' ? 'awaiting_payment' : 'placed';
      const pin = delivery && typeof input.geoLat === 'number' && typeof input.geoLng === 'number' && Math.abs(input.geoLat) <= 90 && Math.abs(input.geoLng) <= 180;
      await siteOrdersRepo.insertPlacedOrder(tx, {
        id,
        orgId,
        storeId: store.storeId,
        status,
        contactName: name,
        contactPhone: phone,
        contactEmail: email,
        fulfilment: quote.fulfilment,
        address: delivery ? address : null,
        addressNotes: delivery ? addressNotes : null,
        geoLat: pin ? decimal(input.geoLat!.toFixed(6), '9,6') : null,
        geoLng: pin ? decimal(input.geoLng!.toFixed(6), '9,6') : null,
        notes,
        payMethod,
        lines: quote.lines.map((l) => ({
          variantId: l.variantId,
          optionValueIds: l.options.map((o) => o.optionValueId),
          name: l.itemName,
          variantLabel: l.variantLabel,
          optionNames: l.options.map((o) => o.optionValueName),
          qty: l.quantity,
          unitPrice: l.unitPrice,
        })),
        subtotal: quote.subtotal,
        deliveryFee: quote.deliveryFee,
        total: quote.total,
        tokenHash,
        checkoutJti: token.jti,
      });
      return answer({ id, status, total: quote.total });
    });
  } catch (err) {
    // The same token and phone are caught above, so a clash here is this code used with another phone.
    if (isUniqueViolation(err)) throw codeUsed();
    throw err;
  }
}
