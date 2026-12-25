/**
 * Deliveries' SQL — T-168, extended by T-173.
 *
 * ⭐ **Why a commissary receipt writes a `deliveries` row at all**, when the order already records
 * everything: the branch's "what arrived today" surface is delivery-based, and it is the same
 * surface a manager checks against the crates on the floor. A commissary shipment that never
 * appears there is invisible to the one person positioned to notice it is wrong — which is v1's
 * situation and the reason the row exists.
 *
 * ⚠️ It carries **no posting of its own**. T-173's entry is the posting, and a second one would
 * double the branch's inventory. The row is a record, and the photo gate exempts it by kind
 * (`deliveries_proof_required_check`) precisely because it is system-generated: there is no paper
 * to photograph and the counterpart store's dispatch is the corroboration.
 */
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { LIST_PAGE_SIZE, clampPage, prefixCondition, type Paged } from './list-search';
// ⛔ T-218 — Manila, never bare current_date (DEF-172).
import { MANILA_TODAY } from './sql-time';
import {
  deliveries,
  deliveryLines,
  type DeliveryKind,
  type DeliveryStatus,
  type ShortageReason,
} from '../../schema/deliveries';
import { items } from '../../schema/items';
import { catalogueQuery } from './items';
import {
  stockLocations,
  type LocationPurpose,
  type LocationRole,
  type LocationStatus,
} from '../../schema/stock-locations';
import { suppliers } from '../../schema/suppliers';
import { decimal, type Decimal, type Quantity } from '@shareat/core/money';
import type { Tx } from '../client';
import type { SafeInsert, SafeUpdate } from './numeric-input';

export interface DeliveryRow {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly supplierId: string | null;
}

/** ⭐ T-170 invariant 11: a return may not name a supplier the linked delivery did not come from. */
export async function getDelivery(tx: Tx, orgId: string, id: string): Promise<DeliveryRow | undefined> {
  const [row] = await tx
    .select({ id: deliveries.id, orgId: deliveries.orgId, storeId: deliveries.storeId, supplierId: deliveries.supplierId })
    .from(deliveries)
    .where(and(eq(deliveries.id, id), eq(deliveries.orgId, orgId)));
  return row;
}

export interface DeliveryLineRow {
  readonly id: string;
  readonly deliveryId: string;
  readonly itemId: string;
  readonly receivedQuantity: string | null;
  readonly conversionFactor: string;
}

/** ⭐ T-170 invariant 2: a return is capped at `received − already returned` for this line. */
export async function getDeliveryLine(tx: Tx, id: string): Promise<DeliveryLineRow | undefined> {
  const [row] = await tx
    .select({
      id: deliveryLines.id,
      deliveryId: deliveryLines.deliveryId,
      itemId: deliveryLines.itemId,
      receivedQuantity: deliveryLines.receivedQuantity,
      conversionFactor: deliveryLines.conversionFactor,
    })
    .from(deliveryLines)
    .where(eq(deliveryLines.id, id));
  return row;
}

export interface CommissaryDeliveryLineInput {
  readonly lineNo: string;
  readonly itemId: string;
  /** What the commissary said it packed. T-371 C2: (14,3). */
  readonly orderedQuantity: Quantity;
  /** What the branch signed for. May be short, and may be zero. T-371 C2: (14,3). */
  readonly receivedQuantity: Quantity;
  readonly unit: string;
  /** The transfer rate. ⚠️ Already in the branch's base unit, so the factor is always 1. T-371 C2: (14,4). */
  readonly unitCost: Decimal<'14,4'>;
  readonly locationId: string;
  /**
   * ⚠️ Required by T-166's trigger whenever `received < ordered`, at ANY size. The 0.005 tolerance
   * that decides whether a MANAGER is asked to look does not reach here: the delivery line is a
   * faithful record of quantities, and a record that quietly rounded one would be worth less.
   */
  readonly shortageReason?: ShortageReason | null;
}

export interface CommissaryDeliveryInput {
  readonly orgId: string;
  readonly storeId: string;
  readonly deliveredOn: string;
  /** The order this shipment came from — the branch's way back to the commissary's document. */
  readonly referenceNo: string;
  readonly receivedBy: string;
  readonly lines: readonly CommissaryDeliveryLineInput[];
}

/** T-371 C2 — the one conversion factor a commissary line ever carries, minted once in the column's (14,6) shape. */
const UNIT_FACTOR: Decimal<'14,6'> = decimal('1', '14,6');

/** The branch's own record of a commissary shipment. Posts nothing. */
export async function createCommissaryDelivery(
  tx: Tx,
  input: CommissaryDeliveryInput,
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(deliveries)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      kind: 'commissary',
      referenceNo: input.referenceNo,
      deliveredOn: input.deliveredOn,
      status: 'received',
      receivedAt: new Date(),
      receivedBy: input.receivedBy,
      createdBy: input.receivedBy,
    })
    .returning({ id: deliveries.id });

  const delivery = row!;

  for (const line of input.lines) {
    await tx.insert(deliveryLines).values({
      deliveryId: delivery.id,
      lineNo: line.lineNo,
      itemId: line.itemId,
      orderedQuantity: line.orderedQuantity,
      receivedQuantity: line.receivedQuantity,
      purchaseUnit: line.unit,
      conversionFactor: UNIT_FACTOR,
      unitCost: line.unitCost,
      locationId: line.locationId,
      shortageReason: line.shortageReason ?? null,
    } satisfies SafeInsert<typeof deliveryLines>);
  }

  return delivery;
}

// -------------------------------------------------------------------------------------
// T-166 / DEF-135 — the document itself: draft a supplier delivery or a cash purchase,
// add its lines, receive it. Extends this file rather than forking it — `getDelivery`,
// `getDeliveryLine` and `createCommissaryDelivery` above are T-170/T-173's own callers and
// stay untouched.
// -------------------------------------------------------------------------------------

export interface InsertDeliveryInput {
  readonly orgId: string;
  readonly storeId: string;
  /** ⚠️ Never 'commissary' here — `createDeliveryDocument` refuses it before this is called;
   *  only `createCommissaryDelivery` above writes that kind. */
  readonly kind: DeliveryKind;
  readonly supplierId: string | null;
  readonly referenceNo: string | null;
  readonly deliveredOn: string;
  readonly proofFileId: string | null;
  readonly createdBy: string;
  /** T-398 S5d: required for kind `inter_entity` (the shipment this delivery receives), null for every other kind (CHECK, both ways). */
  readonly interEntityShipmentId?: string | null;
}

export async function insertDelivery(tx: Tx, input: InsertDeliveryInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(deliveries)
    .values({
      orgId: input.orgId,
      storeId: input.storeId,
      kind: input.kind,
      supplierId: input.supplierId,
      referenceNo: input.referenceNo,
      deliveredOn: input.deliveredOn,
      proofFileId: input.proofFileId,
      createdBy: input.createdBy,
      interEntityShipmentId: input.interEntityShipmentId ?? null,
    })
    .returning({ id: deliveries.id });
  return row!;
}

export interface InsertDeliveryLineInput {
  readonly lineNo: string;
  readonly itemId: string;
  /** T-371 C2: (14,3). */
  readonly orderedQuantity: Quantity;
  readonly purchaseUnit: string;
  /** T-371 C2: (14,6). */
  readonly conversionFactor: Decimal<'14,6'>;
  /** T-371 C2: (14,4). */
  readonly unitCost: Decimal<'14,4'>;
  /** `null` — the create-time draft, same as receive time: park in Receiving, never guess. */
  readonly locationId: string | null;
}

export async function insertDeliveryLines(
  tx: Tx,
  deliveryId: string,
  lines: readonly InsertDeliveryLineInput[],
): Promise<void> {
  if (lines.length === 0) return;
  await tx.insert(deliveryLines).values(
    lines.map((l): SafeInsert<typeof deliveryLines> => ({
      deliveryId,
      lineNo: l.lineNo,
      itemId: l.itemId,
      orderedQuantity: l.orderedQuantity,
      purchaseUnit: l.purchaseUnit,
      conversionFactor: l.conversionFactor,
      unitCost: l.unitCost,
      locationId: l.locationId,
    })),
  );
}

export interface DeliveryDocumentLine {
  readonly id: string;
  readonly lineNo: string;
  readonly itemId: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly itemKind: string;
  readonly baseUnit: string;
  readonly orderedQuantity: string;
  readonly receivedQuantity: string | null;
  readonly purchaseUnit: string;
  readonly conversionFactor: string;
  readonly unitCost: string;
  readonly locationId: string | null;
  readonly shortageReason: ShortageReason | null;
  readonly overReceiptAllowed: boolean;
}

export interface DeliveryDocument {
  readonly id: string;
  readonly orgId: string;
  readonly storeId: string;
  readonly kind: DeliveryKind;
  readonly supplierId: string | null;
  readonly supplierName: string | null;
  readonly referenceNo: string | null;
  readonly deliveredOn: string;
  readonly status: DeliveryStatus;
  readonly proofFileId: string | null;
  readonly receivedAt: Date | null;
  readonly receivedBy: string | null;
  readonly voidedAt: Date | null;
  readonly voidReason: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly lines: readonly DeliveryDocumentLine[];
}

/** Header + lines, joined out to what a screen (and `receiveDeliveryDocument`) needs to show or
 *  act on — item code/name/kind/base unit, supplier name. */
export async function getDeliveryDocument(tx: Tx, orgId: string, id: string): Promise<DeliveryDocument | undefined> {
  const [header] = await tx
    .select({
      id: deliveries.id,
      orgId: deliveries.orgId,
      storeId: deliveries.storeId,
      kind: deliveries.kind,
      supplierId: deliveries.supplierId,
      supplierName: suppliers.name,
      referenceNo: deliveries.referenceNo,
      deliveredOn: deliveries.deliveredOn,
      status: deliveries.status,
      proofFileId: deliveries.proofFileId,
      receivedAt: deliveries.receivedAt,
      receivedBy: deliveries.receivedBy,
      voidedAt: deliveries.voidedAt,
      voidReason: deliveries.voidReason,
      createdBy: deliveries.createdBy,
      createdAt: deliveries.createdAt,
    })
    .from(deliveries)
    .leftJoin(suppliers, eq(suppliers.id, deliveries.supplierId))
    .where(and(eq(deliveries.id, id), eq(deliveries.orgId, orgId)));
  if (!header) return undefined;

  const lines = await tx
    .select({
      id: deliveryLines.id,
      lineNo: deliveryLines.lineNo,
      itemId: deliveryLines.itemId,
      itemCode: items.code,
      itemName: items.name,
      itemKind: items.kind,
      baseUnit: items.baseUnit,
      orderedQuantity: deliveryLines.orderedQuantity,
      receivedQuantity: deliveryLines.receivedQuantity,
      purchaseUnit: deliveryLines.purchaseUnit,
      conversionFactor: deliveryLines.conversionFactor,
      unitCost: deliveryLines.unitCost,
      locationId: deliveryLines.locationId,
      shortageReason: deliveryLines.shortageReason,
      overReceiptAllowed: deliveryLines.overReceiptAllowed,
    })
    .from(deliveryLines)
    .innerJoin(items, eq(items.id, deliveryLines.itemId))
    .where(eq(deliveryLines.deliveryId, id))
    .orderBy(asc(deliveryLines.lineNo));

  return { ...header, lines };
}

export interface DeliveryListRow {
  readonly id: string;
  readonly kind: DeliveryKind;
  readonly supplierName: string | null;
  readonly referenceNo: string | null;
  readonly deliveredOn: string;
  readonly status: DeliveryStatus;
  readonly lineCount: number;
  readonly total: string;
}

export interface DeliveriesPageFilter {
  /** delivered_on range, YYYY-MM-DD, both ends included. Drafts (open work) ignore it. */
  from?: string;
  to?: string;
  /** The lookup box: the reference number starts with this (case-insensitive). */
  q?: string;
  status?: DeliveryStatus;
  page?: number;
}

function deliveriesWhere(storeId: string, f: DeliveriesPageFilter, withStatus: boolean) {
  // Open work never hides behind the date range: a draft (not yet received) is always listed and counted; only received / void rows keep the range.
  const dated = and(f.from ? gte(deliveries.deliveredOn, f.from) : undefined, f.to ? lte(deliveries.deliveredOn, f.to) : undefined);
  return and(
    eq(deliveries.storeId, storeId),
    dated ? or(eq(deliveries.status, 'draft'), dated) : undefined,
    prefixCondition(f.q ?? '', sql`${deliveries.referenceNo}`),
    withStatus && f.status ? eq(deliveries.status, f.status) : undefined,
  );
}

/**
 * T-737 S4: one page (50) of a store's deliveries, newest delivery date first, in the database. Range = deliveries_store_delivered_idx (0344),
 * reference lookup = deliveries_store_reference_prefix_idx (0344). `statusCounts` counts the whole range + lookup by status (the tab numbers),
 * whatever the page or the status tab.
 */
export async function listDeliveriesPage(
  tx: Tx,
  storeId: string,
  f: DeliveriesPageFilter = {},
): Promise<Paged<DeliveryListRow> & { statusCounts: Record<DeliveryStatus, number> }> {
  const counted = await tx
    .select({ status: deliveries.status, n: sql<number>`count(*)::int` })
    .from(deliveries)
    .where(deliveriesWhere(storeId, f, false))
    .groupBy(deliveries.status);
  const statusCounts = { draft: 0, received: 0, void: 0 } as Record<DeliveryStatus, number>;
  for (const r of counted) statusCounts[r.status] = r.n;
  const total = f.status ? statusCounts[f.status] : counted.reduce((a, r) => a + r.n, 0);
  const page = clampPage(f.page ?? 1, total);
  // The page of delivery ids first, then the lines of those 50 only: the line join never multiplies the table before LIMIT.
  const ids = await tx
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(deliveriesWhere(storeId, f, true))
    .orderBy(desc(deliveries.deliveredOn), desc(deliveries.createdAt), desc(deliveries.id))
    .limit(LIST_PAGE_SIZE)
    .offset((page - 1) * LIST_PAGE_SIZE);
  if (ids.length === 0) return { rows: [], total, page, pageSize: LIST_PAGE_SIZE, statusCounts };
  const rows = await tx
    .select({
      id: deliveries.id,
      kind: deliveries.kind,
      supplierName: suppliers.name,
      referenceNo: deliveries.referenceNo,
      deliveredOn: deliveries.deliveredOn,
      status: deliveries.status,
      lineCount: sql<number>`count(${deliveryLines.id})::int`,
      total: sql<string>`coalesce(sum(
        case when ${deliveries.status} = 'received'
          then coalesce(${deliveryLines.receivedQuantity}, 0) * ${deliveryLines.unitCost}
          else ${deliveryLines.orderedQuantity} * ${deliveryLines.unitCost}
        end
      ), 0)::text`,
    })
    .from(deliveries)
    .leftJoin(suppliers, eq(suppliers.id, deliveries.supplierId))
    .leftJoin(deliveryLines, eq(deliveryLines.deliveryId, deliveries.id))
    .where(inArray(deliveries.id, ids.map((r) => r.id)))
    .groupBy(deliveries.id, suppliers.name)
    .orderBy(desc(deliveries.deliveredOn), desc(deliveries.createdAt), desc(deliveries.id));
  return { rows, total, page, pageSize: LIST_PAGE_SIZE, statusCounts };
}

export interface UpdateLineReceiptInput {
  /** T-371 C2: (14,3). */
  readonly receivedQuantity: Quantity;
  readonly shortageReason: ShortageReason | null;
  readonly overReceiptAllowed: boolean;
  readonly locationId: string | null;
}

export async function updateLineReceipt(tx: Tx, lineId: string, input: UpdateLineReceiptInput): Promise<void> {
  await tx
    .update(deliveryLines)
    .set({
      receivedQuantity: input.receivedQuantity,
      shortageReason: input.shortageReason,
      overReceiptAllowed: input.overReceiptAllowed,
      locationId: input.locationId,
    } satisfies SafeUpdate<typeof deliveryLines>)
    .where(eq(deliveryLines.id, lineId));
}

/** ⚠️ Written BEFORE the per-line receipt fields, on purpose — `delivery_lines_shortage_explained_trg`
 *  (migration 0066) reads the delivery's CURRENT status, so a line update written while the header is
 *  still `draft` would fire the trigger against the wrong status and validate nothing at all. */
export async function markReceived(
  tx: Tx,
  id: string,
  input: { receivedBy: string; receivedAt: Date },
): Promise<void> {
  await tx
    .update(deliveries)
    .set({ status: 'received', receivedAt: input.receivedAt, receivedBy: input.receivedBy })
    .where(eq(deliveries.id, id));
}

/** Structurally a `LocationLike` (`packages/domain/src/stock-locations/rules.ts`) — kept as a
 *  same-shaped local type rather than importing the domain's type into the repo layer. */
export interface DeliveryLocationRow {
  readonly id: string;
  readonly role: LocationRole;
  readonly purpose: LocationPurpose;
  readonly isDefault: boolean;
  readonly status: LocationStatus;
}

export async function listLocationsLike(tx: Tx, storeId: string): Promise<DeliveryLocationRow[]> {
  return tx
    .select({
      id: stockLocations.id,
      role: stockLocations.role,
      purpose: stockLocations.purpose,
      isDefault: stockLocations.isDefault,
      status: stockLocations.status,
    })
    .from(stockLocations)
    .where(eq(stockLocations.storeId, storeId));
}

export interface RecentDeliveryForRisk {
  readonly supplierId: string | null;
  readonly referenceNo: string | null;
  readonly deliveredOn: string;
  readonly itemIds: readonly string[];
}

/**
 * Deliveries at this store from the last `days` days — what `duplicateRisk` compares a new draft
 * against.
 *
 * ⚠️ **Deliberately INCLUDES voided rows**, though the task text for this function reads
 * "(non-void)". Found while writing this file's own closing test: `duplicateRisk`'s `same_reference`
 * warning fires only when an EXISTING entry matches the new draft's (supplier, reference) — but
 * the hard unique index (`deliveries_supplier_reference_key`) already refuses any two NON-void
 * deliveries sharing those two values, org-wide, with no day window at all. So a non-void match
 * would always hit the index first and throw before the warning is ever computed — the warning
 * branch would be dead code. `duplicate-risk.ts`'s own header names the one case where it is NOT
 * dead: *"a voided prior document that the unique index deliberately excludes."* Excluding void
 * rows here would remove the only real path to that warning. Reported per bible §3.4a rather than
 * silently kept "(non-void)" and left unreachable.
 */
export async function recentDeliveriesForRisk(
  tx: Tx,
  storeId: string,
  days: number,
): Promise<RecentDeliveryForRisk[]> {
  const rows = await tx
    .select({
      id: deliveries.id,
      supplierId: deliveries.supplierId,
      referenceNo: deliveries.referenceNo,
      deliveredOn: deliveries.deliveredOn,
      itemId: deliveryLines.itemId,
    })
    .from(deliveries)
    .innerJoin(deliveryLines, eq(deliveryLines.deliveryId, deliveries.id))
    .where(
      and(
        eq(deliveries.storeId, storeId),
        sql`${deliveries.deliveredOn} >= (${MANILA_TODAY} - make_interval(days => ${days}))`,
      ),
    );

  const byDelivery = new Map<string, { supplierId: string | null; referenceNo: string | null; deliveredOn: string; itemIds: string[] }>();
  for (const r of rows) {
    const existing = byDelivery.get(r.id);
    if (existing) {
      existing.itemIds.push(r.itemId);
    } else {
      byDelivery.set(r.id, { supplierId: r.supplierId, referenceNo: r.referenceNo, deliveredOn: r.deliveredOn, itemIds: [r.itemId] });
    }
  }
  return [...byDelivery.values()];
}

const USUAL_DAYS = 180;
const USUAL_LIMIT = 3;

/**
 * T-784: per supplier, up to 3 of `itemIds` (the items the form offers): most of its non-void deliveries at this store in the last
 * 180 days, then at the org's other stores, then its list on file. The latest delivery breaks a tie.
 */
export async function usualItemsBySupplier(
  tx: Tx,
  orgId: string,
  storeId: string,
  itemIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (itemIds.length === 0) return out;
  const ids = sql.join(itemIds.map((id) => sql`${id}`), sql`, `);
  const rows = (await tx.execute(sql`
    with history as (
      select d.supplier_id, l.item_id,
             count(distinct d.id) filter (where d.store_id = ${storeId}) as here_n,
             max(d.delivered_on) filter (where d.store_id = ${storeId}) as here_last,
             count(distinct d.id) filter (where d.store_id <> ${storeId}) as else_n,
             max(d.delivered_on) filter (where d.store_id <> ${storeId}) as else_last
      from deliveries d
      join delivery_lines l on l.delivery_id = d.id
      where d.org_id = ${orgId} and d.supplier_id is not null and d.status <> 'void'
        and d.delivered_on >= ${MANILA_TODAY} - ${USUAL_DAYS}::int
      group by d.supplier_id, l.item_id
    ),
    candidates as (
      select supplier_id, item_id,
             case when here_n > 0 then 1 else 2 end as tier,
             case when here_n > 0 then here_n else else_n end as times,
             case when here_n > 0 then here_last else else_last end as latest
      from history
      union all
      select f.supplier_id, f.item_id, 3, f.times_billed, null
      from (${catalogueQuery(sql`i.org_id = ${orgId}`)}) f
      where not exists (select 1 from history h where h.supplier_id = f.supplier_id and h.item_id = f.item_id)
    ),
    ranked as (
      select c.supplier_id, c.item_id,
             row_number() over (partition by c.supplier_id order by c.tier, c.times desc, c.latest desc nulls last, i.name, i.id) as pos
      from candidates c
      join items i on i.id = c.item_id
      where c.item_id in (${ids})
    )
    select supplier_id::text as supplier_id, item_id::text as item_id
    from ranked where pos <= ${USUAL_LIMIT}
    order by supplier_id, pos
  `)) as unknown as { supplier_id: string; item_id: string }[];
  for (const r of rows) out.set(r.supplier_id, [...(out.get(r.supplier_id) ?? []), r.item_id]);
  return out;
}
