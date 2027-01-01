/**
 * T-733 (migration 0332) - the only place SQL is written for the diner's SERVICE requests (`diner_service_requests`: Call staff, Add griller, and T-738's Request bill) and for the phone's read-only
 * views of its own table (the bill inputs, the served progress of its own orders, the griller offer). docs/tasks/733-diner-status-bill-requests.md.
 *
 * Two kinds of caller, the same split as `diner-orders.ts`:
 *  - DINER functions run as `shareat_diner` after `dinerOrdersRepo.bindParticipant` (the views and the two RESTRICTIVE policies read `app.diner_participant`; without it they match nothing).
 *    Every SELECT names its columns; a column read here must be granted in a migration first (the role test pins the list).
 *  - STAFF functions run as `shareat_app` on the POS, after the domain's authorize().
 * Every function filters by org explicitly as well as by RLS. Times are the DATABASE's clock. Nothing here authorizes and nothing here deletes.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';
import type { DinerCallReason, DinerServiceKind, DinerServiceStatus } from '../../schema/diner-service';

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => r as Row[];
const dateOf = (v: unknown): Date => new Date(v as string | Date);

/** What a phone may read of a service request of its own table. */
export interface OwnServiceRequest {
  readonly id: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly kind: DinerServiceKind;
  readonly reason: DinerCallReason | null;
  readonly status: DinerServiceStatus;
  readonly createdAt: Date;
  readonly handledAt: Date | null;
  readonly declineReason: string | null;
}

const ownOf = (r: Row): OwnServiceRequest => ({
  id: String(r.id),
  sessionId: String(r.session_id),
  participantId: String(r.participant_id),
  kind: r.kind as DinerServiceKind,
  reason: r.reason === null ? null : (r.reason as DinerCallReason),
  status: r.status as DinerServiceStatus,
  createdAt: dateOf(r.created_at),
  handledAt: r.handled_at === null ? null : dateOf(r.handled_at),
  declineReason: r.decline_reason === null ? null : String(r.decline_reason),
});

const OWN_COLUMNS = sql`id, session_id, participant_id, kind, reason, status, created_at, handled_at, decline_reason`;

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// DINER (shareat_diner)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export async function getOwnTable(tx: Tx, orgId: string, id: string): Promise<OwnServiceRequest | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select ${OWN_COLUMNS} from diner_service_requests where org_id = ${orgId} and id = ${id}`));
  return r ? ownOf(r) : undefined;
}

/** The requests of the diner's table, newest first (a second phone at the table sees the same calls). */
export async function listOfTable(tx: Tx, orgId: string, sessionId: string): Promise<OwnServiceRequest[]> {
  return rowsOf(await tx.execute(sql`select ${OWN_COLUMNS} from diner_service_requests where org_id = ${orgId} and session_id = ${sessionId} order by created_at desc, id desc limit 50`)).map(ownOf);
}

/** How many griller requests of this phone wait for staff. */
export async function countOpenGrillerOwn(tx: Tx, orgId: string, participantId: string): Promise<number> {
  const [r] = rowsOf(await tx.execute(sql`select count(*)::int as n from diner_service_requests where org_id = ${orgId} and participant_id = ${participantId} and kind = 'griller' and status = 'open'`));
  return Number(r?.n ?? 0);
}

/**
 * Inserts one request. `inserted: false` = nothing was written: the same id was already stored, or (a call) the table already holds an open one - the partial unique index decides, so two
 * phones tapping together still make ONE open call. The caller reads the table to tell which.
 */
export async function insertService(
  tx: Tx,
  a: { id: string; orgId: string; storeId: string; sessionId: string; participantId: string; kind: DinerServiceKind; reason: DinerCallReason | null },
): Promise<{ inserted: boolean }> {
  const rows = rowsOf(
    await tx.execute(sql`
      insert into diner_service_requests (id, org_id, store_id, session_id, participant_id, kind, reason)
      values (${a.id}, ${a.orgId}, ${a.storeId}, ${a.sessionId}, ${a.participantId}, ${a.kind}, ${a.reason})
      on conflict do nothing
      returning id`),
  );
  return { inserted: rows.length > 0 };
}

/** open -> cancelled, a bill request of the diner's own table (the RESTRICTIVE update policy of migration 0347 allows exactly this). False = it was no longer open. */
export async function cancelBillRequestOwn(tx: Tx, orgId: string, id: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update diner_service_requests set status = 'cancelled', handled_at = now() where org_id = ${orgId} and id = ${id} and kind = 'bill_request' and status = 'open' returning id`));
  return rows.length > 0;
}

/** The griller charge on offer at the diner's store (the org's active griller charge, switched on there), or undefined. The amount is the store row's, a decimal string. */
export async function grillerOffer(tx: Tx, orgId: string): Promise<{ presetId: string; name: string; amount: string } | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select preset_id, name, amount::text as amount from diner_griller_offer where org_id = ${orgId} limit 1`));
  return r ? { presetId: String(r.preset_id), name: String(r.name), amount: String(r.amount) } : undefined;
}

export interface BillContext {
  readonly storeId: string;
  readonly sessionId: string;
  readonly mode: string;
  readonly status: string;
  readonly taxType: string | null;
  readonly lastZBusinessDate: string | null;
}
export async function billContext(tx: Tx, orgId: string): Promise<BillContext | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select store_id, session_id, mode, status, tax_type, last_z_business_date from diner_bill_context where org_id = ${orgId} limit 1`));
  return r
    ? { storeId: String(r.store_id), sessionId: String(r.session_id), mode: String(r.mode), status: String(r.status), taxType: r.tax_type === null ? null : String(r.tax_type), lastZBusinessDate: r.last_z_business_date === null ? null : String(r.last_z_business_date) }
    : undefined;
}

export interface BillLineRow {
  readonly id: string;
  readonly kind: 'package' | 'item' | 'refill';
  readonly name: string;
  readonly qty: number;
  readonly cancelledQty: number;
  readonly servedQty: number;
  readonly takenOffQty: number;
  /** A decimal string, as stored. */
  readonly unitPrice: string;
  readonly bundleHeads: number | null;
}
/** The table's lines in creation order (the same order the till's bill uses: added_at_device, added_at, id). Refill and fully cancelled lines are dropped by the domain, as the till drops them. */
export async function billLines(tx: Tx, orgId: string, sessionId: string): Promise<BillLineRow[]> {
  return rowsOf(
    await tx.execute(sql`
      select id, kind, name, qty, cancelled_qty, served_qty, taken_off_qty, unit_price::text as unit_price, bundle_heads
        from diner_bill_lines where org_id = ${orgId} and session_id = ${sessionId}
       order by added_at_device, added_at, id`),
  ).map((r) => ({
    id: String(r.id),
    kind: r.kind as BillLineRow['kind'],
    name: String(r.name),
    qty: Number(r.qty),
    cancelledQty: Number(r.cancelled_qty),
    servedQty: Number(r.served_qty),
    takenOffQty: Number(r.taken_off_qty),
    unitPrice: String(r.unit_price),
    bundleHeads: r.bundle_heads === null ? null : Number(r.bundle_heads),
  }));
}

export interface BillDiscountRow {
  readonly id: string;
  readonly sessionLineId: string;
  readonly kind: 'senior' | 'pwd' | 'preset' | 'custom';
  readonly valueType: 'percent' | 'fixed';
  readonly value: string;
  readonly qty: number;
  readonly status: string;
}
export async function billDiscounts(tx: Tx, orgId: string, sessionId: string): Promise<BillDiscountRow[]> {
  return rowsOf(
    await tx.execute(sql`
      select id, session_line_id, kind, value_type, value::text as value, qty, status
        from diner_bill_discounts where org_id = ${orgId} and session_id = ${sessionId} order by id`),
  ).map((r) => ({ id: String(r.id), sessionLineId: String(r.session_line_id), kind: r.kind as BillDiscountRow['kind'], valueType: r.value_type as BillDiscountRow['valueType'], value: String(r.value), qty: Number(r.qty), status: String(r.status) }));
}

export interface BillChargeRow {
  readonly id: string;
  readonly name: string;
  readonly unitAmount: string;
  readonly qty: number;
  readonly percent: string | null;
  readonly status: string;
}
export async function billCharges(tx: Tx, orgId: string, sessionId: string): Promise<BillChargeRow[]> {
  return rowsOf(
    await tx.execute(sql`
      select id, name, unit_amount::text as unit_amount, qty, percent::text as percent, status
        from diner_bill_charges where org_id = ${orgId} and session_id = ${sessionId} order by added_at_device, id`),
  ).map((r) => ({ id: String(r.id), name: String(r.name), unitAmount: String(r.unit_amount), qty: Number(r.qty), percent: r.percent === null ? null : String(r.percent), status: String(r.status) }));
}

export interface BillLoyaltyRow {
  readonly id: string;
  readonly name: string;
  readonly pointsCost: number;
  readonly kind: 'fixed' | 'percent';
  readonly value: string;
}
/** T-734 (migration 0337): the loyalty codes applied to this phone's own table, as the till prices them (kind and value), plus the name to show. */
export async function billLoyalty(tx: Tx, orgId: string, sessionId: string): Promise<BillLoyaltyRow[]> {
  return rowsOf(
    await tx.execute(sql`
      select id, reward_name, points_cost, reward_kind, reward_value::text as reward_value
        from diner_bill_loyalty where org_id = ${orgId} and session_id = ${sessionId} order by id`),
  ).map((r) => ({ id: String(r.id), name: String(r.reward_name), pointsCost: Number(r.points_cost), kind: r.reward_kind as 'fixed' | 'percent', value: String(r.reward_value) }));
}

export interface BillVoucherRow {
  readonly kind: 'percent' | 'fixed';
  readonly value: string;
  readonly maxOff: string | null;
  readonly minBill: string | null;
}
/** T-801 (migration 0375): the percent or peso voucher on this phone's own table, without its code. */
export async function billVoucher(tx: Tx, orgId: string, sessionId: string): Promise<BillVoucherRow | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select gives, value::text as value, max_off::text as max_off, min_bill::text as min_bill from diner_bill_voucher where org_id = ${orgId} and session_id = ${sessionId}`));
  return r ? { kind: r.gives as 'percent' | 'fixed', value: String(r.value), maxOff: r.max_off === null ? null : String(r.max_off), minBill: r.min_bill === null ? null : String(r.min_bill) } : undefined;
}

/** Units asked and served of each of this phone's CONFIRMED order requests (a request with no written line has no entry). */
export async function requestProgress(tx: Tx, orgId: string, participantId: string): Promise<Map<string, { unitsTotal: number; unitsServed: number }>> {
  const rows = rowsOf(await tx.execute(sql`select request_id, units_total, units_served from diner_request_progress where org_id = ${orgId} and participant_id = ${participantId}`));
  return new Map(rows.map((r) => [String(r.request_id), { unitsTotal: Number(r.units_total), unitsServed: Number(r.units_served) }]));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------
// STAFF (shareat_app)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface QueuedService {
  readonly id: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly participantId: string;
  readonly kind: DinerServiceKind;
  readonly reason: DinerCallReason | null;
  readonly createdAt: Date;
  readonly standNumber: number | null;
  readonly standName: string | null;
}

/** The store's OPEN service requests at open tables, oldest first, with the table they came from. Optionally one table only. */
export async function listOpen(tx: Tx, orgId: string, storeId: string, sessionId?: string): Promise<QueuedService[]> {
  return rowsOf(
    await tx.execute(sql`
      select r.id, r.store_id, r.session_id, r.participant_id, r.kind, r.reason, r.created_at, st.number as stand_number, st.name as stand_name
        from diner_service_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
        left join pos_stands st on st.id = s.stand_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'open' and s.status = 'open'
         ${sessionId ? sql`and r.session_id = ${sessionId}` : sql``}
       order by r.created_at, r.id`),
  ).map((r) => ({
    id: String(r.id),
    storeId: String(r.store_id),
    sessionId: String(r.session_id),
    participantId: String(r.participant_id),
    kind: r.kind as DinerServiceKind,
    reason: r.reason === null ? null : (r.reason as DinerCallReason),
    createdAt: dateOf(r.created_at),
    standNumber: r.stand_number === null || r.stand_number === undefined ? null : Number(r.stand_number),
    standName: r.stand_name === null || r.stand_name === undefined ? null : String(r.stand_name),
  }));
}

export interface LockedService {
  readonly id: string;
  readonly storeId: string;
  readonly sessionId: string;
  readonly kind: DinerServiceKind;
  readonly reason: DinerCallReason | null;
  readonly status: DinerServiceStatus;
  readonly chargeId: string | null;
}
/** The request row, locked for the decision. */
export async function lockService(tx: Tx, orgId: string, storeId: string, id: string): Promise<LockedService | undefined> {
  const [r] = rowsOf(await tx.execute(sql`select id, store_id, session_id, kind, reason, status, charge_id from diner_service_requests where org_id = ${orgId} and store_id = ${storeId} and id = ${id} for update`));
  return r
    ? { id: String(r.id), storeId: String(r.store_id), sessionId: String(r.session_id), kind: r.kind as DinerServiceKind, reason: r.reason === null ? null : (r.reason as DinerCallReason), status: r.status as DinerServiceStatus, chargeId: r.charge_id === null ? null : String(r.charge_id) }
    : undefined;
}

/** open -> acknowledged (a call). Returns false when the row was no longer open (never overwrites a decision). */
export async function markAcknowledged(tx: Tx, orgId: string, id: string, handledBy: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update diner_service_requests set status = 'acknowledged', handled_by = ${handledBy}, handled_at = now() where org_id = ${orgId} and id = ${id} and kind = 'call_staff' and status = 'open' returning id`));
  return rows.length > 0;
}

/** open -> confirmed (a griller) with the charge that was written. */
export async function markServiceConfirmed(tx: Tx, orgId: string, id: string, a: { handledBy: string; chargeId: string }): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update diner_service_requests set status = 'confirmed', handled_by = ${a.handledBy}, handled_at = now(), charge_id = ${a.chargeId} where org_id = ${orgId} and id = ${id} and kind = 'griller' and status = 'open' returning id`));
  return rows.length > 0;
}

export async function markServiceDeclined(tx: Tx, orgId: string, id: string, a: { handledBy: string; reason: string }): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update diner_service_requests set status = 'declined', handled_by = ${a.handledBy}, handled_at = now(), decline_reason = ${a.reason} where org_id = ${orgId} and id = ${id} and kind = 'griller' and status = 'open' returning id`));
  return rows.length > 0;
}

/** Open request counts per open table of a store (the floor badge). */
export async function openCountsBySession(tx: Tx, orgId: string, storeId: string): Promise<Map<string, number>> {
  const rows = rowsOf(
    await tx.execute(sql`
      select r.session_id, count(*)::int as n from diner_service_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'open' and s.status = 'open'
       group by r.session_id`),
  );
  return new Map(rows.map((r) => [String(r.session_id), Number(r.n)]));
}

/** Lightweight change fingerprint for open phone service requests at open tables (piggybacked on `/api/pos/state`). */
export async function openSignal(tx: Tx, orgId: string, storeId: string): Promise<string> {
  const [row] = rowsOf(
    await tx.execute(sql`
      select count(*)::int as n, coalesce(max(r.created_at)::text, '') as max_c
        from diner_service_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.status = 'open' and s.status = 'open'`),
  );
  return `${Number(row?.n ?? 0)}:${String(row?.max_c ?? '')}`;
}

/** T-738 S3: the tables of a store that have an open bill request, and when it was made (the "Settling" tag, the payment banner). */
export async function openBillRequestsBySession(tx: Tx, orgId: string, storeId: string): Promise<Map<string, Date>> {
  const rows = rowsOf(
    await tx.execute(sql`
      select r.session_id, min(r.created_at) as at from diner_service_requests r
        join table_sessions s on s.store_id = r.store_id and s.id = r.session_id
       where r.org_id = ${orgId} and r.store_id = ${storeId} and r.kind = 'bill_request' and r.status = 'open' and s.status = 'open'
       group by r.session_id`),
  );
  return new Map(rows.map((r) => [String(r.session_id), dateOf(r.at)]));
}

/** open -> closed by a person, with the reason. False = it was no longer open. */
export async function markBillRequestClosed(tx: Tx, orgId: string, id: string, a: { handledBy: string; reason: string }): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`update diner_service_requests set status = 'closed', handled_by = ${a.handledBy}, handled_at = now(), closed_reason = ${a.reason} where org_id = ${orgId} and id = ${id} and kind = 'bill_request' and status = 'open' returning id`));
  return rows.length > 0;
}

/**
 * The table was paid or voided: its open bill request ends in the same transaction. `paid` -> status paid; a void -> status closed with `closedReason` (the schema needs one for closed).
 * Returns the ids it closed (none when the table had no open request).
 */
export async function closeBillRequestsOfSession(tx: Tx, orgId: string, storeId: string, sessionId: string, a: { status: 'paid' | 'closed'; closedReason: string | null; handledBy: string }): Promise<string[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      update diner_service_requests set status = ${a.status}, handled_by = ${a.handledBy}, handled_at = now(), closed_reason = ${a.closedReason}
       where org_id = ${orgId} and store_id = ${storeId} and session_id = ${sessionId} and kind = 'bill_request' and status = 'open'
       returning id`),
  );
  return rows.map((r) => String(r.id));
}
