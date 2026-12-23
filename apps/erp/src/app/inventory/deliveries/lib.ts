/**
 * Server-only reads for the deliveries screen — T-166 / DEF-135.
 *
 * ⭐ Until this file existed, `createDeliveryDocument`/`receiveDeliveryDocument` (this same task)
 * and the engine underneath them (`receiveDelivery`, `duplicateRisk` — built and tested since
 * 2026-08-29) had zero UI callers. These helpers only read; every rule they surface lives in
 * `packages/domain` and is enforced there.
 */
import { apRepo, deliveriesRepo, itemsRepo, stockLocationsRepo, type Tx } from '@shareat/db';
import { listStores, withOrgPrincipal, type StoreOption } from '../../expenses/lib';

export { listStores, withOrgPrincipal };
export type { StoreOption };
export type DeliveryDocument = deliveriesRepo.DeliveryDocument;
export type DeliveryListRow = deliveriesRepo.DeliveryListRow;

export interface DeliveryItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly baseUnit: string;
}

export interface DeliverySupplierOption {
  readonly id: string;
  readonly name: string;
}

export interface DeliveryLocationOption {
  readonly id: string;
  readonly name: string;
}

export interface DeliveryFormData {
  readonly items: DeliveryItemOption[];
  readonly suppliers: DeliverySupplierOption[];
  readonly locations: DeliveryLocationOption[];
  /** T-784: supplier id -> its usual item ids, best first, at most 3. */
  readonly usual: Readonly<Record<string, readonly string[]>>;
}

async function activeLocations(tx: Tx, storeId: string): Promise<DeliveryLocationOption[]> {
  const rows = await stockLocationsRepo.listActiveLocations(tx, storeId);
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

/** Everything the "New delivery" form needs, in one org-scoped transaction. */
export async function deliveryFormData(orgId: string, storeId: string): Promise<DeliveryFormData> {
  return withOrgPrincipal(orgId, async (tx) => {
    const [itemRows, supplierRows, locations] = await Promise.all([
      itemsRepo.listItems(tx, orgId, { includeInactive: false, stockedOnly: true }),
      apRepo.listSuppliers(tx, orgId),
      activeLocations(tx, storeId),
    ]);
    // T-696: the buy tick is per store - this store's answer (its override, else the company default), the same one the AP invoice check reads.
    const here = await itemsRepo.sellabilityAtMany(tx, orgId, itemRows.map((i) => i.id), storeId);
    // ⭐ Only what may actually be bought — T-149's `isPurchasable` flag (per store since T-696), same gate the AP
    // invoice screen and trade orders already respect for their own item pickers.
    const items = itemRows
      .filter((i) => here.get(i.id)?.isPurchasable ?? i.isPurchasable)
      .map((i) => ({ id: i.id, code: i.code, name: i.name, baseUnit: i.baseUnit }));
    const usual = await deliveriesRepo.usualItemsBySupplier(tx, orgId, storeId, items.map((i) => i.id));
    return {
      items,
      usual: Object.fromEntries(usual),
      suppliers: supplierRows.map((s) => ({ id: s.id, name: s.name })),
      locations,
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
}

export async function deliveryDetail(orgId: string, id: string): Promise<DeliveryDetail | null> {
  return withOrgPrincipal(orgId, async (tx) => {
    const doc = await deliveriesRepo.getDeliveryDocument(tx, orgId, id);
    // ⭐ The RLS principal already confines the read to this org, but a stray delivery from another
    // org's id space returning `undefined` above is the same "not found" a wrong id would be —
    // never a 500, never a cross-org leak of "it exists, you just can't see it."
    if (!doc) return null;
    const locations = await activeLocations(tx, doc.storeId);
    return { doc, locations };
  });
}
