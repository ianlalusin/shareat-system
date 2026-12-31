/**
 * Server-only reads for the trade-orders screens — DEF-138, 2026-09-03.
 *
 * ⭐ Until this file existed `createTradeOrder` / `dispatchTradeOrder` / `receiveTradeOrder`
 * (T-132/T-133/T-165, 40 green integration tests) had ZERO callers in `apps/` — every trade order
 * ever tested live was seeded by a one-off script. These helpers only read; every rule they
 * surface lives in `packages/domain` and is enforced there.
 */
import {
  arRepo,
  customersRepo,
  interEntityRepo,
  itemsRepo,
  moneyAccountsRepo,
  tradeRepo,
  treatmentOf,
  type CustomerRow,
  type Paged,
  type TradeOrderLineRow,
  type TradeOrderListRow,
  type TradeOrderRow,
} from '@shareat/db';
import type { CustomerTreatment, TradeOrderStatus } from '@shareat/db/schema';
import { AuthorizationError, can, type Actor } from '@shareat/auth';
import { branchPriceFor, costBasisReader, previewCreditExposure, priceOfDefault, priceOfRow } from '@shareat/domain';
import { compare, money, subtract, ZERO } from '@shareat/core/money';
import { packOf, type Pack } from '@shareat/domain/pack';
import { toBusinessDate } from '@shareat/core/datetime';
import { listStores, withOrgPrincipal, type StoreOption } from '../../expenses/lib';
import { scopedStores } from '../../reports/lib';

export { peso } from '../../../lib/format';
export { listStores, withOrgPrincipal };
export type { StoreOption };

export const STATUS_LABEL: Record<TradeOrderStatus, string> = {
  draft: 'Draft',
  confirmed: 'Confirmed',
  dispatched: 'Dispatched',
  received: 'Received',
  void: 'Void',
};

/** Today in Asia/Manila — never the server's UTC date (bible §6, landmine: server-side toLocale = UTC). */
export function today(): string {
  return toBusinessDate();
}

export interface CustomerOption {
  id: string;
  name: string;
  customerGroup: CustomerRow['customerGroup'];
  treatment: CustomerTreatment;
  counterpartyStoreId: string | null;
  priceListId: string | null;
  // ⛔ T-435: `orderFormData` never fills a credit limit. This is serialised to the browser, where nothing read it; a buyer's limit is
  //    shown on the order page only to someone who can approve_buyer / override_credit_limit at the order's store. (Typed `null`
  //    only so older callers that build an option by hand still compile; it can never carry a figure.)
  creditLimit?: null;
  /** The linked company's name (inter-entity customers only), read through the definer - the seller cannot read the other org's row. */
  counterpartyOrgName?: string | null;
}

/** T-719: the price list that prices a customer (their own, else the org default). */
export interface AppliedPriceList {
  id: string;
  name: string;
}

export interface ItemOption {
  id: string;
  code: string;
  name: string;
  baseUnit: string;
  /** T-795: the item's pack; an outside buyer may be sold by it. */
  pack?: Pack | null;
}

/** T-795: what one pack costs a customer by default, and whether their row is marked per pack (the line then starts on Pack). */
export interface PackQuote {
  rate: string;
  perPack: boolean;
}

export interface OrderFormData {
  customers: CustomerOption[];
  items: ItemOption[];
  /** T-713: storeId -> ids of the items sold wholesale there (`sellabilityAtMany`: the item flag, with the store's override). */
  wholesaleItemIds: Record<string, string[]>;
  /**
   * ⭐ What the rate will DEFAULT to when left blank — shown as the input's placeholder so the
   * person sees the agreed price before the line is captured. Keyed customerId → itemId → rate,
   * from the customer's price list. The domain reads the same source when the rate is omitted.
   */
  quotes: Record<string, Record<string, string>>;
  /** T-719: customerId -> the list that prices them (null: an internal customer, or no list applies). The form lists only items quoted on it. */
  appliedLists: Record<string, AppliedPriceList | null>;
  /** T-795: customerId -> itemId -> the pack price, for items with a pack. */
  packQuotes: Record<string, Record<string, PackQuote>>;
  /** The branch price per item, for the items that carry a pricing rule — an INTERNAL order's default. */
  branchPrices: Record<string, string>;
}

/** Everything the "New order" form needs, in one org-scoped transaction. */
export async function orderFormData(orgId: string, storeIds: readonly string[] = []): Promise<OrderFormData> {
  return withOrgPrincipal(orgId, async (tx) => {
    const [customerRows, itemRows, defaultList, rules, allLists] = await Promise.all([
      customersRepo.listCustomers(tx, orgId),
      itemsRepo.listItems(tx, orgId, { includeInactive: false, stockedOnly: true }),
      customersRepo.getDefaultPriceList(tx, orgId),
      itemsRepo.listItemPricing(tx, orgId),
      customersRepo.listPriceLists(tx, orgId, { includeRetired: true }),
    ]);
    const listName = new Map(allLists.map((l) => [l.id, l.name]));

    // T-649: a price per item for each list an OUTSIDE customer can be priced from (its own, else the default list), through the same row pricing the order
    // line uses (`priceOfRow`). Computed once per list, not per customer. A markup row works off the item's delivery cost; an item with none yet has no entry.
    // shortcut: one cost read (two queries) per distinct markup item across the lists in use; upgrade to a batched cost read if lists grow past a few hundred markup rows.
    const costOf = costBasisReader(tx, orgId);
    const ratesByList = new Map<string, Record<string, string>>();
    const packRatesByList = new Map<string, Record<string, PackQuote>>();
    const ratesOf = async (listId: string) => {
      const known = ratesByList.get(listId);
      if (known) return known;
      const rates: Record<string, string> = {};
      const packRates: Record<string, PackQuote> = {};
      packRatesByList.set(listId, packRates);
      const add = (itemId: string, priced: Awaited<ReturnType<typeof priceOfRow>>) => {
        if (!priced) return;
        rates[itemId] = priced.rate;
        if (priced.packRate !== null) packRates[itemId] = { rate: priced.packRate, perPack: priced.perPack };
      };
      for (const row of await customersRepo.listPriceListItems(tx, orgId, listId)) {
        add(row.itemId, await priceOfRow(row, costOf));
      }
      // T-701 S3: an item with no row of its own is priced by the list's DEFAULT rule (an item row, even one that cannot be priced today, beats it). shortcut: one cost read per item for a cost rule; batch if the catalogue grows.
      const list = allLists.find((l) => l.id === listId);
      if (list?.defaultMode) {
        const hasRow = new Set((await customersRepo.listPriceListItems(tx, orgId, listId)).map((r) => r.itemId));
        for (const it of itemRows) {
          if (hasRow.has(it.id)) continue;
          add(it.id, await priceOfDefault(list, it, costOf));
        }
      }
      ratesByList.set(listId, rates);
      return rates;
    };

    const customers: CustomerOption[] = customerRows
      .filter((c) => c.status === 'active')
      .map((c) => ({
        id: c.id,
        name: c.name,
        customerGroup: c.customerGroup,
        treatment: treatmentOf(c),
        counterpartyStoreId: c.counterpartyStoreId,
        priceListId: c.priceListId,
        counterpartyOrgName: null as string | null,
      }));
    await Promise.all(
      customers.map(async (o) => {
        if (o.treatment === 'inter_entity') o.counterpartyOrgName = await interEntityRepo.counterpartyName(tx, o.id);
      }),
    );

    const quotes: Record<string, Record<string, string>> = {};
    const appliedLists: Record<string, AppliedPriceList | null> = {};
    const packQuotes: Record<string, Record<string, PackQuote>> = {};
    for (const c of customers) {
      // An internal customer is charged the branch price below, never a list.
      const listId = c.treatment === 'internal' ? null : (c.priceListId ?? defaultList?.id ?? null);
      if (listId) {
        quotes[c.id] = await ratesOf(listId);
        packQuotes[c.id] = packRatesByList.get(listId) ?? {};
      }
      appliedLists[c.id] = listId ? { id: listId, name: listName.get(listId) ?? 'its price list' } : null;
    }

    // ⚠️ Only the RULED items are priced — `branchPriceFor` is several queries per item (the rule, the production-cost read, the linked and own delivery reads: T-650 S1 added the first), and the
    // catalogue is hundreds of items of which a handful carry a rule.
    const branchPrices: Record<string, string> = {};
    for (const rule of rules) {
      const bp = await branchPriceFor(tx, orgId, rule.itemId);
      if (bp) branchPrices[rule.itemId] = bp.price;
    }

    // The same resolver `createTradeOrder` refuses with (`sellabilityAt`), in bulk: one query per store.
    const wholesaleItemIds: Record<string, string[]> = {};
    for (const storeId of storeIds) {
      const at = await itemsRepo.sellabilityAtMany(tx, orgId, itemRows.map((i) => i.id), storeId);
      wholesaleItemIds[storeId] = itemRows.filter((i) => at.get(i.id)?.sellableWholesale).map((i) => i.id);
    }

    return {
      customers,
      items: itemRows.map((i) => ({ id: i.id, code: i.code, name: i.name, baseUnit: i.baseUnit, pack: packOf(i) })),
      packQuotes,
      wholesaleItemIds,
      quotes,
      appliedLists,
      branchPrices,
    };
  });
}

/**
 * T-435 / bible row 353 - the stores the viewer may see trade orders for: their own scoped stores (the domain's dispatch/
 * receive gates are unchanged). A requested store outside this list is "not available", never a quiet fallback.
 */
export async function tradeStoresFor(actor: Actor): Promise<StoreOption[]> {
  return withOrgPrincipal(actor.orgId, async (tx) => (await scopedStores(tx, actor)).stores);
}

/** Whether the viewer may see a buyer's credit limit on an order at `storeId`: approve_buyer or override_credit_limit there. */
export async function canSeeCreditLimit(actor: Actor, storeId: string): Promise<boolean> {
  return withOrgPrincipal(actor.orgId, async (tx) =>
    (await can(tx, actor, 'approve_buyer', { storeId })) || (await can(tx, actor, 'override_credit_limit', { storeId })),
  );
}

/** T-737: one page of the register, searched in the database (it used to stop at the newest 200, so older orders could not be found). */
export async function orderRegister(orgId: string, storeId: string, filter: { q?: string; page?: number } = {}): Promise<Paged<TradeOrderListRow>> {
  return withOrgPrincipal(orgId, (tx) => tradeRepo.listOrdersPage(tx, orgId, storeId, filter));
}

export interface OrderLineView extends TradeOrderLineRow {
  itemName: string;
  itemCode: string;
}

export interface OrderDetail {
  order: TradeOrderRow;
  lines: OrderLineView[];
  customer: CustomerRow;
  /** ⭐ Derived from the customer's links on every read, never stored (ADR-008 §2). */
  treatment: CustomerTreatment;
  sellingStore: StoreOption | undefined;
  /** The branch an INTERNAL transfer is going to; undefined for a sale. */
  receivingStore: StoreOption | undefined;
  /** T-398 S5c. Set only for an inter-entity sale: the buyer organisation's name and, once it received, the Manila date it did. */
  /** `creditDue`: billed less what the buyer received less what is already credited, when the buyer received less than was billed (S5e); else null. */
  /** `canPostCredit`: the viewer holds resolve_trade_discrepancy at the order's store (the capability the credit note itself asks for). */
  interEntity: { buyerName: string; receivedOn: string | null; creditDue: string | null; canPostCredit: boolean } | null;
}

/**
 * T-435: an order is opened only by someone who holds approve_buyer, create_wholesale_order or record_ar_collection at the
 * ORDER's store; anyone else gets `null` - the same as a forged id.
 */
export async function orderDetail(actor: Actor, id: string): Promise<OrderDetail | null> {
  const orgId = actor.orgId;
  const stores = await listStores(orgId);
  return withOrgPrincipal(orgId, async (tx) => {
    const order = await tradeRepo.getOrderById(tx, orgId, id);
    if (!order) return null;
    if (
      !(await can(tx, actor, 'approve_buyer', { storeId: order.storeId })) &&
      !(await can(tx, actor, 'create_wholesale_order', { storeId: order.storeId })) &&
      !(await can(tx, actor, 'record_ar_collection', { storeId: order.storeId }))
    ) {
      return null;
    }
    const customer = await customersRepo.getById(tx, orgId, order.customerId);
    if (!customer) return null;
    const rawLines = await tradeRepo.linesFor(tx, orgId, order.id);
    const lines: OrderLineView[] = [];
    for (const l of rawLines) {
      const item = await itemsRepo.getItemById(tx, orgId, l.itemId);
      lines.push({ ...l, itemName: item?.name ?? l.itemId, itemCode: item?.code ?? '' });
    }
    lines.sort((a, b) => a.itemName.localeCompare(b.itemName));
    // T-398 S5c. The shipment note says whether the buyer has received; the buyer's name comes from the one narrow definer (own customer row only).
    let interEntity: OrderDetail['interEntity'] = null;
    if (treatmentOf(customer) === 'inter_entity' && customer.counterpartyOrgId) {
      const [shipment, buyerName] = await Promise.all([
        interEntityRepo.findByTradeOrder(tx, orgId, order.id),
        interEntityRepo.counterpartyName(tx, customer.id),
      ]);
      const canPostCredit = await can(tx, actor, 'resolve_trade_discrepancy', { storeId: order.storeId });
      interEntity = {
        buyerName: buyerName ?? customer.name,
        receivedOn: shipment?.status === 'received' && shipment.receivedAt ? toBusinessDate(shipment.receivedAt) : null,
        creditDue: shipment?.status === 'received' && shipment.receivedTotal !== null && compare(subtract(subtract(money(shipment.billedTotal), money(shipment.receivedTotal)), money(shipment.creditedTotal)), ZERO) > 0
          ? subtract(subtract(money(shipment.billedTotal), money(shipment.receivedTotal)), money(shipment.creditedTotal))
          : null,
        canPostCredit,
      };
    }
    return {
      order,
      lines,
      customer,
      treatment: treatmentOf(customer),
      sellingStore: stores.find((s) => s.id === order.storeId),
      receivingStore: customer.counterpartyStoreId
        ? stores.find((s) => s.id === customer.counterpartyStoreId)
        : undefined,
      interEntity,
    };
  });
}

/** T-433. The money accounts a payment at THIS order's store can go into (a payment into another store's account is refused). */
export async function storeMoneyAccounts(
  orgId: string,
  storeId: string,
): Promise<{ id: string; name: string; instrument: string; custodian: string }[]> {
  return withOrgPrincipal(orgId, async (tx) => {
    const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, orgId, { storeId });
    return accounts.map((a) => ({ id: a.id, name: a.name, instrument: a.instrument, custodian: a.custodian }));
  });
}

/**
 * T-433 S3. The warning shown BEFORE dispatch is pressed: what the buyer owes and what this order would take them to. `null`
 * when the viewer may not dispatch here (they see no customer figures); the server still decides when the order posts.
 */
export async function creditPreview(
  actor: Actor,
  input: { customerId: string; storeId: string; total: string },
): Promise<{ owed: string; after: string; limit: string | null; over: boolean } | null> {
  try {
    return await withOrgPrincipal(actor.orgId, (tx) => previewCreditExposure(tx, actor, input));
  } catch (err) {
    if (err instanceof AuthorizationError) return null;
    throw err;
  }
}

export interface DeliveryReceiptData {
  detail: OrderDetail;
  /** Paid against THIS order's charge, and what is still due on it. */
  paid: string;
  balanceDue: string;
  /** The buyer's whole account, org-wide: receivable (1210) less store credit held (2140). */
  accountBalance: string;
  printedAt: Date;
}

/**
 * T-433 S2. Everything the printable delivery receipt shows - or `null`, which the page turns into a 404 for EVERY reason
 * alike (no such order, a draft or void one, a branch transfer, or a viewer without `approve_buyer`/`record_ar_collection`
 * at the order's store), so a person without the right learns nothing about whether the order exists.
 */
export async function deliveryReceiptData(actor: Actor, id: string): Promise<DeliveryReceiptData | null> {
  const detail = await orderDetail(actor, id);
  if (!detail) return null;
  const { order } = detail;
  if ((order.status !== 'dispatched' && order.status !== 'received') || !order.arChargeId) return null;
  const chargeId = order.arChargeId;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const allowed =
      (await can(tx, actor, 'approve_buyer', { storeId: order.storeId })) ||
      (await can(tx, actor, 'record_ar_collection', { storeId: order.storeId }));
    if (!allowed) return null;
    const paid = await arRepo.paidForCharge(tx, actor.orgId, chargeId);
    const balanceDue = await arRepo.outstandingForCharge(tx, actor.orgId, chargeId);
    const position = await arRepo.positionOf(tx, actor.orgId, order.customerId);
    const credit = await arRepo.creditBalanceOf(tx, actor.orgId, order.customerId);
    const accountBalance = subtract(money(position.controlBalance), money(credit));
    return { detail, paid, balanceDue, accountBalance, printedAt: new Date() };
  });
}
