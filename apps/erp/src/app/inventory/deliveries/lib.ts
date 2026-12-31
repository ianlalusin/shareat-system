/**
 * Server-only reads for the deliveries screen — T-166 / DEF-135.
 *
 * ⭐ Until this file existed, `createDeliveryDocument`/`receiveDeliveryDocument` (this same task)
 * and the engine underneath them (`receiveDelivery`, `duplicateRisk` — built and tested since
 * 2026-08-29) had zero UI callers. These helpers only read; every rule they surface lives in
 * `packages/domain` and is enforced there.
 */
import { packOf, type Pack } from '@shareat/domain/pack';
import { apRepo, billedGoodsRepo, deliveriesRepo, itemsRepo, stockLocationsRepo, type Tx } from '@shareat/db';
import { billableLines, waitingList, waitingView, type BillableLine, type WaitingRow } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import { listActiveCategoriesGrouped, listStores, withOrgPrincipal, type StoreOption } from '../../expenses/lib';
import { loadMoneyLines, type MoneyLinesData } from '@/lib/money-lines/load';

export { listStores, withOrgPrincipal };
export type { StoreOption };
export type DeliveryDocument = deliveriesRepo.DeliveryDocument;
export type DeliveryListRow = deliveriesRepo.DeliveryListRow;

export interface DeliveryItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly baseUnit: string;
  /** False: the bill form asks which category an item with none is recorded under. */
  readonly hasCategory: boolean;
  /** T-795: fills Purchase unit and Conversion when the person has not typed them. */
  readonly pack?: Pack | null;
}

export interface DeliverySupplierOption {
  readonly id: string;
  readonly name: string;
  /** null = cash-on-delivery. */
  readonly creditTermsDays: number | null;
}

export interface DeliveryLocationOption {
  readonly id: string;
  readonly name: string;
}

export interface DeliveryFormData {
  readonly items: DeliveryItemOption[];
  readonly suppliers: DeliverySupplierOption[];
  /** False: nothing can be saved until the store has a Receiving room. */
  readonly hasReceivingRoom: boolean;
  /** T-784: supplier id -> its usual item ids, best first, at most 3. */
  readonly usual: Readonly<Record<string, readonly string[]>>;
}

/** The payment and category choices of a bill's form (the New delivery form and Add bill). */
export interface BillFormData {
  readonly moneyLines: MoneyLinesData;
  readonly categories: { id: string; label: string }[];
}

export async function billFormData(actor: Actor, storeId: string): Promise<BillFormData> {
  const [moneyLines, categories] = await Promise.all([loadMoneyLines(actor.orgId, storeId, actor), listActiveCategoriesGrouped(actor.orgId)]);
  return {
    moneyLines,
    categories: categories.filter((c) => c.group === 'COGS' || c.group === 'OPEX').map((c) => ({ id: c.id, label: `${c.group} — ${c.category}` })),
  };
}

async function activeLocations(tx: Tx, storeId: string): Promise<DeliveryLocationOption[]> {
  const rows = await stockLocationsRepo.listActiveLocations(tx, storeId);
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

/** Everything the "New delivery" form needs, in one org-scoped transaction. */
export async function deliveryFormData(orgId: string, storeId: string): Promise<DeliveryFormData> {
  return withOrgPrincipal(orgId, async (tx) => {
    const [itemRows, supplierRows, rooms] = await Promise.all([
      itemsRepo.listItems(tx, orgId, { includeInactive: false, stockedOnly: true }),
      apRepo.listSuppliers(tx, orgId),
      deliveriesRepo.listLocationsLike(tx, storeId),
    ]);
    // T-696: the buy tick is per store - this store's answer (its override, else the company default), the same one the AP invoice check reads.
    const here = await itemsRepo.sellabilityAtMany(tx, orgId, itemRows.map((i) => i.id), storeId);
    // ⭐ Only what may actually be bought — T-149's `isPurchasable` flag (per store since T-696), same gate the AP
    // invoice screen and trade orders already respect for their own item pickers.
    const items = itemRows
      .filter((i) => here.get(i.id)?.isPurchasable ?? i.isPurchasable)
      .map((i) => ({ id: i.id, code: i.code, name: i.name, baseUnit: i.baseUnit, hasCategory: !!i.expenseCategoryId, pack: packOf(i) }));
    const usual = await deliveriesRepo.usualItemsBySupplier(tx, orgId, storeId, items.map((i) => i.id));
    return {
      items,
      usual: Object.fromEntries(usual),
      suppliers: supplierRows.map((s) => ({ id: s.id, name: s.name, creditTermsDays: s.creditTermsDays })),
      hasReceivingRoom: rooms.some((r) => r.purpose === 'receiving' && r.status === 'active'),
    };
  });
}

/** Newest first, for the register. */
/** T-737 S4: one page (50) of the store's deliveries (date range, reference lookup, status tab) and the tab counts over the whole range. */
export async function deliveryRegister(orgId: string, storeId: string, filter: deliveriesRepo.DeliveriesPageFilter = {}) {
  return withOrgPrincipal(orgId, (tx) => deliveriesRepo.listDeliveriesPage(tx, storeId, filter));
}

export interface DeliveryDetail {
  readonly doc: DeliveryDocument;
  readonly locations: DeliveryLocationOption[];
  /** Set when a received supplier or cash delivery has no bill yet. */
  readonly billable: BillableLine[] | null;
  readonly invoiceId: string | null;
  readonly suppliers: DeliverySupplierOption[];
  /** A billable item has no category, so the bill's form asks for one. */
  readonly needsCategory: boolean;
  /** True: this person may not see the quantities or money of this delivery yet. */
  readonly hidden: boolean;
}

export async function deliveryDetail(actor: Actor, id: string): Promise<DeliveryDetail | null> {
  const orgId = actor.orgId;
  return withOrgPrincipal(orgId, async (tx) => {
    const doc = await deliveriesRepo.getDeliveryDocument(tx, orgId, id);
    // ⭐ The RLS principal already confines the read to this org, but a stray delivery from another
    // org's id space returning `undefined` above is the same "not found" a wrong id would be —
    // never a 500, never a cross-org leak of "it exists, you just can't see it."
    if (!doc) return null;
    const locations = await activeLocations(tx, doc.storeId);
    const bill = await billedGoodsRepo.getBillDelivery(tx, orgId, id);
    const invoiceId = bill?.supplier_invoice_id ?? null;
    // T-785: goods still waiting show no numbers to anyone but a manager or the person who recorded them.
    const hidden = (await waitingView(tx, actor, doc.storeId)).hiddenDeliveries.has(doc.id);
    const open = !hidden && doc.status === 'received' && !invoiceId && (doc.kind === 'supplier' || doc.kind === 'purchase');
    const suppliers = open ? (await apRepo.listSuppliers(tx, orgId)).map((s) => ({ id: s.id, name: s.name, creditTermsDays: s.creditTermsDays })) : [];
    const billable = open ? await billableLines(tx, orgId, id) : null;
    let needsCategory = false;
    for (const l of billable ?? []) needsCategory ||= !(await itemsRepo.getItemById(tx, orgId, l.itemId))?.expenseCategoryId;
    return { doc, locations, billable, invoiceId, suppliers, needsCategory, hidden };
  });
}

/** T-785: which of the store's deliveries this person may not see the numbers of. */
export async function hiddenDeliveries(actor: Actor, storeId: string): Promise<ReadonlySet<string>> {
  return withOrgPrincipal(actor.orgId, async (tx) => (await waitingView(tx, actor, storeId)).hiddenDeliveries);
}

/** T-785: the manager's Waiting tab. */
export async function waitingRows(actor: Actor, storeId: string): Promise<WaitingRow[]> {
  return withOrgPrincipal(actor.orgId, (tx) => waitingList(tx, actor, storeId));
}
