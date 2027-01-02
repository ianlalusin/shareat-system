import type { Money } from '@shareat/core/money';

/** Plain, diner-facing shapes. Names follow docs/GLOSSARY.md; money is always a string, never a float. */

export interface Store {
  id: string;
  name: string;
  /** Where happy diners are sent. `null` when the store has no Google review page yet. */
  googleReviewUrl: string | null;
}

export interface TableSession {
  sessionId: string;
  /** Stable per device: re-joining the same table from the same device gives the same id. */
  participantId: string;
  store: Store;
  tableLabel: string;
}

/** One choice on an item (a flavour, a sauce): its price change is display only. */
export interface MenuOption {
  id: string;
  name: string;
  /** Signed text, two decimals ('0.00' for none). */
  priceDelta: Money;
}

/** A group of choices with its rule: pick at least min and at most max (single = one pick). */
export interface MenuOptionGroup {
  id: string;
  name: string;
  mode: 'single' | 'multi';
  min: number;
  max: number;
  values: MenuOption[];
}

/** One size of an item. The price is null for a refill (included in the package). */
export interface MenuVariant {
  id: string;
  label: string | null;
  price: Money | null;
  soldOut: boolean;
  /** T-738 rule 7: the store marked this size as the usual one. The item sheet pre-picks it; with no mark nothing is pre-picked. Absent in the sample fixture unless it sets it. */
  isDefault?: boolean;
  optionGroups: MenuOptionGroup[];
}

export interface MenuItem {
  id: string;
  name: string;
  /** The ERP category's name (the tab). A refill carries 'Refills'. */
  category: string;
  /** A refill is included in the package and priced 0.00. */
  kind: 'addon' | 'refill';
  /** Display only. The price of the first size that is not sold out (else the first size); C3 prices on the server. */
  price: Money;
  description?: string | null;
  /** T-723: a side refill (rice, cheese) keeps a quantity; a meat refill is one at a time. Only set on a refill from the live menu. */
  side?: boolean;
  /** Greyed and refused on add. */
  soldOut?: boolean;
  /** Where the square thumbnail comes from; absent = a clean text card, no placeholder art. */
  photoUrl?: string | null;
  /** Sizes and choices as the store menu says. Absent in the sample fixture (one size, no choices). */
  variants?: MenuVariant[];
}

/** A cart/order line carries an item and a quantity only. Never a price: the server prices from its own menu. */
export interface OrderLine {
  itemId: string;
  qty: number;
  /** The size chosen on the option sheet (T-722). Absent = the item's only size. */
  variantId?: string;
  /** The choices made on the option sheet (T-722), by id. Absent = none. */
  optionIds?: string[];
  /** T-723: the line's text as the store read it when the order was sent (name, size, choices). Only set on an order that came back from the server; display only. */
  label?: string;
}

/**
 * 'preparing', 'partly_served', 'served', 'cancelled' are the sample app's kitchen steps. T-723 (a phone order the server must confirm): 'waiting' = Waiting for staff, 'confirmed', 'declined'
 * (with the reason in `declineReason`), 'expired'.
 */
export type OrderStatus = 'waiting' | 'confirmed' | 'declined' | 'expired' | 'preparing' | 'partly_served' | 'served' | 'cancelled';

export interface Order {
  orderId: string;
  clientRequestId: string;
  lines: OrderLine[];
  status: OrderStatus;
  placedAt: number;
  /** T-723: 'refill' for a refill request; absent = add-ons. */
  kind?: 'addon' | 'refill';
  /** T-723: the reason staff gave when the order was declined. */
  declineReason?: string | null;
}

export interface BillLine {
  name: string;
  qty: number;
  /** What the line comes to after its discounts. */
  amount: Money;
  /** T-733 (live bill): a package line covers this many heads at one amount. */
  heads?: number | null;
  /** T-733 (live bill): the discount already applied to this line, '0.00' for none. */
  discount?: Money;
}

export interface Bill {
  lines: BillLine[];
  /** The goods after discounts. The sample app's bill is only add-ons served so far. */
  subtotal: Money;
  /** Always true: the final bill is made at the cashier. */
  isEstimate: true;
  /** T-733 (live bill, the till's figures): discounts already applied, store charges (an extra griller), VAT inside the total, and what the table pays. Absent in the sample app. */
  discountTotal?: Money;
  /** T-734: loyalty rewards taken off the table's bill after the discounts (already inside the total). */
  loyalty?: { name: string; amount: Money }[];
  /** T-801: the voucher taken off the table's bill after the discounts (already inside the total). */
  voucher?: { label: string; amount: Money };
  charges?: { name: string; qty: number; amount: Money }[];
  chargeTotal?: Money;
  vatAmount?: Money;
  amountDue?: Money;
}

/** T-733: a table's Call staff and Add griller (T-738 S3: and Request bill). */
export type CallReason = 'water' | 'utensils' | 'other';
export interface ServiceRequest {
  id: string;
  kind: 'call_staff' | 'griller' | 'bill_request';
  reason: CallReason | null;
  /** A call is open then acknowledged; a griller is open then confirmed or declined (with the reason); a bill request is open, then cancelled, paid or closed by staff. */
  status: 'open' | 'acknowledged' | 'confirmed' | 'declined' | 'cancelled' | 'paid' | 'closed';
  placedAt: number;
  declineReason: string | null;
}
export interface ServiceState {
  requests: ServiceRequest[];
  /** True while any phone at the table has a call staff has not answered. */
  callOpen: boolean;
  /** The griller on offer here with its configured price, or null: no Add griller button. */
  griller: { name: string; amount: Money } | null;
  /** T-738 S3: the table's bill request while it is open ("Bill requested", cancellable) or paid ("Paid"); null otherwise. */
  billRequest: { id: string; status: 'open' | 'paid'; placedAt: number } | null;
}

/** T-727: a store's promo banner for the joined table (v1 "flash ad"). `imageUrl` is a short-lived signed link; `linkUrl` is set only when a tap opens a link. */
export interface PromoBanner {
  id: string;
  imageUrl: string;
  clickBehavior: 'close' | 'link';
  linkUrl: string | null;
}

/** `reason` is plain text meant for the diner to read. */
/** `retryAfterMs`: set only on a refill-cooldown refusal, the server's exact wait in milliseconds (T-738 S4). */
/** `ended`: set only on HTTP 410 (this table has ended, T-813 / DEF-1124). */
export type Result<T> = { ok: true; value: T } | { ok: false; reason: string; retryAfterMs?: number; ended?: true };

/** T-813: kept after a 410 so the phone shows Thank you + Rate us instead of "Join a table first". Never holds amounts or orders. */
export interface FinishedVisit {
  sessionId: string;
  participantId: string;
  storeName: string;
  tableLabel: string;
  closedAt: number;
  rated?: boolean;
}

export interface FeedbackOutcome {
  managerAlerted: boolean;
  googleReviewUrl: string | null;
}

/** T-731: has THIS phone already sent feedback for the visit (the screen shows the thank-you again after a reload). */
export interface FeedbackState {
  sent: boolean;
  rating: number | null;
  outcome: FeedbackOutcome | null;
}

export interface SignUpInput {
  name: string;
  phone: string;
  password: string;
  code: string;
  consent: boolean;
}

export interface Member {
  name: string;
  phone: string;
}

/** Pushed to subscribers when an order of the session changes. */
export interface OrderEvent {
  orderId: string;
  status: OrderStatus;
}
