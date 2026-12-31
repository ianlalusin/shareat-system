/**
 * T-649 - what an item costs a customer, from the customer's price list.
 *
 * ONE resolver for the order form, the order line and the price-list screen. The customer's own list wins; a customer with none uses the organisation's default
 * list; with neither there is no quote, and the person types the rate (today's behaviour).
 * T-701 S3 - inside a list the order is: the item's own row, else the list's DEFAULT rule, else refuse in words. A rule is a fixed rate, or the cost + an amount, or the
 * cost + a percent - the same arithmetic as the branch price (`computeBranchPrice`) over the same cost (`costBasisFor`: the item's latest production cost, else its
 * delivery cost; labour included; never the branch price - bible row 328, fixed by T-701 R10).
 *
 * ⛔ Null, never zero, never another list: a missing quote means nobody has priced this item for this customer, and a made-up number is how something ships free.
 * ⚠️ The order line CAPTURES the number at creation; a later cost change never moves an old order, only NEW quotes.
 */
import { customersRepo, itemsRepo, type PriceListItemRow, type PriceListRow, type Tx } from '@shareat/db';
import { isPackUnit, packOf, pricesOfRule, type Pack, type PriceRule } from '../shared/pack';

export type QuoteBasis = 'fixed' | 'cost_plus';
/** `not_on_list`: no row for the item and the list has no default rule. `no_delivery_cost`: a cost rule on an item with no cost yet. `rule_below_zero`: a discount rule that works out below zero.
 *  `pack_missing` (T-795): the row is priced per pack (or another container) and the item has no such pack. */
export type NoQuoteReason = 'no_list' | 'not_on_list' | 'no_delivery_cost' | 'rule_below_zero' | 'pack_missing';

export interface Quote {
  /** The price of ONE base unit. */
  rate: string;
  basis: QuoteBasis;
  listId: string;
  /** The unit the list quotes in, when it differs from the item's base unit. */
  unit: string | null;
  /** T-795. The price of one pack and the item's pack, or null when it has none. */
  packRate: string | null;
  pack: Pack | null;
  /** T-795. The row is priced per pack, so an order starts on Pack. */
  perPack: boolean;
}

export type QuoteResult = { quote: Quote; reason: null } | { quote: null; reason: NoQuoteReason; listId: string | null };

/** The cost a markup adds to (a plain decimal, `costBasisFor`), or undefined when the item has no cost yet. */
export type CostOf = (itemId: string) => Promise<string | undefined>;

/** A `CostOf` that asks `costBasisFor` once per item. shortcut: two queries per distinct markup item, no batched read exists; upgrade if a list grows past a few hundred markup rows. */
export function costBasisReader(tx: Tx, orgId: string): CostOf {
  const memo = new Map<string, string | undefined>();
  return async (itemId) => {
    if (!memo.has(itemId)) memo.set(itemId, (await itemsRepo.costBasisFor(tx, orgId, itemId))?.basis);
    return memo.get(itemId);
  };
}

type Priced = { rate: string; basis: QuoteBasis; packRate: string | null; pack: Pack | null; perPack: boolean };
type Refused = { refused: NoQuoteReason };

/**
 * A rule priced against the item's cost: the piece price and, with a pack, the pack price (T-795, `pricesOfRule`).
 * `rowUnit` is the row's own unit; a container that is not the item's pack means no price. A price below zero is refused, never quoted.
 */
async function priceOfRule(
  rule: PriceRule,
  item: { id: string; purchaseUnit?: string | null; purchaseFactor?: string | null },
  rowUnit: string | null,
  costOf: CostOf,
): Promise<Priced | Refused | null> {
  if (rule.pricingMode === 'fixed' && rule.rate === null) return null;
  const pack = packOf({ purchaseUnit: item.purchaseUnit ?? null, purchaseFactor: item.purchaseFactor ?? null });
  const perPack = pack !== null && rowUnit === pack.unit;
  if (isPackUnit(rowUnit) && !perPack) return { refused: 'pack_missing' };
  const cost = rule.pricingMode === 'fixed' ? undefined : await costOf(item.id);
  const both = pricesOfRule(rule, cost, pack, perPack);
  if (!both) return { refused: 'no_delivery_cost' };
  if (both.below) return { refused: 'rule_below_zero' };
  return { rate: both.piece, packRate: both.pack, basis: rule.pricingMode === 'fixed' ? 'fixed' : 'cost_plus', pack, perPack };
}

/** One list row's price today, or null when it cannot be priced (a cost rule with no cost yet, a per-pack row with no pack). */
export async function priceOfRow(row: PriceListItemRow, costOf: CostOf): Promise<Priced | null> {
  const priced = await priceOfRule(row, { id: row.itemId, purchaseUnit: row.purchaseUnit, purchaseFactor: row.purchaseFactor }, row.unit, costOf);
  return priced && !('refused' in priced) ? priced : null;
}

/** The list's default rule laid out as the one figure its mode uses, or null when the list has none ("No rule yet"). */
function defaultRuleOf(list: Pick<PriceListRow, 'defaultMode' | 'defaultRate'>) {
  if (!list.defaultMode || list.defaultRate === null) return null;
  // The column is numeric(14,4) (a percent needs 4 places); a peso figure holds at most 2 (CHECK 0348), so cut the stored zeros: 44.0000 -> 44.00.
  const pesos = list.defaultRate.replace(/(\.\d\d)\d*$/, '$1');
  return {
    pricingMode: list.defaultMode,
    rate: list.defaultMode === 'fixed' ? pesos : null,
    markupAmount: list.defaultMode === 'fixed_markup' ? pesos : null,
    markupPercent: list.defaultMode === 'percent_markup' ? list.defaultRate : null,
  };
}

/** What the LIST DEFAULT rule charges for one item (no row on the list), or null when the list has no rule or the item cannot be priced by it. */
export async function priceOfDefault(
  list: Pick<PriceListRow, 'defaultMode' | 'defaultRate'>,
  item: { id: string; purchaseUnit: string | null; purchaseFactor: string | null },
  costOf: CostOf,
): Promise<Priced | null> {
  const rule = defaultRuleOf(list);
  if (!rule) return null;
  const priced = await priceOfRule(rule, item, null, costOf);
  return priced && !('refused' in priced) ? priced : null;
}

/** The list a customer is priced from: its own, else the org's default, else none. */
export async function listIdFor(tx: Tx, orgId: string, customerId: string): Promise<string | null> {
  const own = await customersRepo.customerPriceListId(tx, orgId, customerId);
  if (own) return own;
  return (await customersRepo.getDefaultPriceList(tx, orgId))?.id ?? null;
}

/** The quote, or the reason there is none (the order refusal and the screens say which). */
export async function quoteWithReason(tx: Tx, orgId: string, customerId: string, itemId: string): Promise<QuoteResult> {
  const listId = await listIdFor(tx, orgId, customerId);
  if (!listId) return { quote: null, reason: 'no_list', listId: null };
  const costOf = costBasisReader(tx, orgId);
  // 1. The item's own row beats the list's default.
  const row = await customersRepo.getPriceListItem(tx, orgId, listId, itemId);
  let priced: Priced | Refused | null;
  if (row) {
    priced = await priceOfRule(row, { id: itemId, purchaseUnit: row.purchaseUnit, purchaseFactor: row.purchaseFactor }, row.unit, costOf);
    if (!priced) return { quote: null, reason: 'no_delivery_cost', listId };
  } else {
    // 2. No row: the list's default rule. 3. No default either: refuse.
    const list = await customersRepo.getPriceList(tx, orgId, listId);
    const rule = list ? defaultRuleOf(list) : null;
    const item = rule ? await itemsRepo.getItemById(tx, orgId, itemId) : undefined;
    priced = rule && item ? await priceOfRule(rule, item, null, costOf) : null;
    if (!priced) return { quote: null, reason: 'not_on_list', listId };
  }
  if ('refused' in priced) return { quote: null, reason: priced.refused, listId };
  return { quote: { ...priced, listId, unit: row?.unit ?? null }, reason: null };
}

/** The refusal in words, for the order line and the screens. */
export function noQuoteSentence(reason: NoQuoteReason, itemName: string, listName: string): string {
  if (reason === 'no_delivery_cost') return `${itemName} has no cost yet. Type a price, or produce or buy it first.`;
  if (reason === 'rule_below_zero') return `${listName}'s rule gives ${itemName} a price below zero. Change the rule.`;
  if (reason === 'pack_missing') return `${itemName} is priced per pack but has no pack. Set the pack on the item, or change this price.`;
  if (reason === 'no_list') return `This customer has no price list, and there is no default list. Pick a list for them, or type the price.`;
  return `${itemName} has no price on ${listName}. Add it to the list or set the list's default rule.`;
}

export async function quoteForCustomer(tx: Tx, orgId: string, customerId: string, itemId: string): Promise<Quote | null> {
  return (await quoteWithReason(tx, orgId, customerId, itemId)).quote;
}
