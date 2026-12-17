/**
 * The only place SQL is written for accounts receivable. T-131.
 *
 * ⭐ Mirrors `repo/ap.ts` deliberately — `positionOf`, `openItems`, `aging` and the allocation
 * lock are the same functions pointed the other way. Where AP sums `2110` credits, AR sums `1210`
 * debits; where AP's surplus lands in `1240`, AR's lands in `2140`.
 *
 * ⛔ Nothing is stored. v1's `arTransactions.outstandingAmount` disagrees with its own inputs on
 * **106 of 794 live rows (13.3%)** — that is what a maintained figure looks like after a year, and
 * it is why every number below is a query.
 */
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { LIST_PAGE_SIZE, clampPage, escapeLike, type Paged } from './list-search';
import { money, type Money } from '@shareat/core/money';
import type { Tx } from '../client';
import type { SafeInsert } from './numeric-input';
import { recordGone } from './record-gone';
import {
  arCharges,
  arCollections,
  arCollectionAllocations,
  arWriteOffs,
  type ArDocStatus,
} from '../../schema/ar';

export const AR_CONTROL_CODE = '1210';
export const STORE_CREDIT_CODE = '2140';
export const BAD_DEBT_CODE = '6860';
export const PLATFORM_FEE_CODE = '6400';
export const PARTY_TYPE = 'customer';
/** Decimal noise only, never a business allowance. Same value and reasoning as AP's. */
const EPSILON = 0.005;

// -------------------------------------------------------------------------------------
// charges
// -------------------------------------------------------------------------------------

export interface ArChargeRow {
  id: string;
  orgId: string;
  storeId: string;
  customerId: string;
  chargeDate: string;
  dueDate: string | null;
  referenceNo: string | null;
  notes: string | null;
  totalAmount: string;
  revenueAccountCode: string;
  status: ArDocStatus;
  journalEntryId: string | null;
  createdBy: string;
  postedAt: Date | null;
  voidedBy: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
}

/** T-371 C2 — `totalAmount` is a `(14,2)` brand, minted by `money()`/`decimal()`; nothing else may stand in for it. */
export type InsertChargeInput = Pick<
  SafeInsert<typeof arCharges>,
  'orgId' | 'storeId' | 'customerId' | 'chargeDate' | 'revenueAccountCode' | 'createdBy'
> & {
  dueDate: string | null;
  referenceNo: string | null;
  notes: string | null;
  totalAmount: Money;
};

export async function insertCharge(tx: Tx, input: InsertChargeInput): Promise<{ id: string }> {
  const [row] = await tx.insert(arCharges).values(input).returning({ id: arCharges.id });
  return row!;
}

export async function getChargeById(tx: Tx, orgId: string, id: string): Promise<ArChargeRow | undefined> {
  const [row] = await tx
    .select()
    .from(arCharges)
    .where(and(eq(arCharges.id, id), eq(arCharges.orgId, orgId)))
    .limit(1);
  return row as ArChargeRow | undefined;
}

export async function markChargePosted(
  tx: Tx,
  orgId: string,
  id: string,
  input: { journalEntryId: string },
): Promise<void> {
  const updated = await tx
    .update(arCharges)
    .set({ status: 'posted', journalEntryId: input.journalEntryId, postedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(arCharges.id, id), eq(arCharges.orgId, orgId), eq(arCharges.status, 'draft')))
    .returning({ id: arCharges.id });
  if (updated.length === 0) throw recordGone(`markChargePosted: charge ${id} is not a draft in org ${orgId}`, 'charge', 'a draft');
}

export async function markChargeVoided(
  tx: Tx,
  orgId: string,
  id: string,
  input: { voidedBy: string; voidReason: string },
): Promise<void> {
  const updated = await tx
    .update(arCharges)
    .set({ status: 'voided', voidedBy: input.voidedBy, voidedAt: sql`now()`, voidReason: input.voidReason, updatedAt: sql`now()` })
    .where(and(eq(arCharges.id, id), eq(arCharges.orgId, orgId), sql`${arCharges.status} <> 'voided'`))
    .returning({ id: arCharges.id });
  if (updated.length === 0) throw recordGone(`markChargeVoided: charge ${id} does not exist or is already voided`, 'charge');
}

// -------------------------------------------------------------------------------------
// ⭐ Derived — every AR figure, from the ledger and the allocation rows
// -------------------------------------------------------------------------------------

/** T-435: the comma-separated bound ids of a store list (callers handle the empty list: an empty `in ()` is a syntax error). */
function storeList(storeIds: readonly string[]) {
  return sql.join(storeIds.map((i) => sql`${i}`), sql`, `);
}

export interface ArPosition {
  controlBalance: string;
}

/** What a customer owes, summed from `1210` by party. Mirrors `apRepo.positionOf` exactly. */
export async function positionOf(
  tx: Tx,
  orgId: string,
  customerId: string,
  storeId?: string,
  /** T-435: restrict to these stores (a viewer's held stores). Ignored when `storeId` is given. */
  storeIds?: readonly string[],
): Promise<ArPosition> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(jl.debit - jl.credit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and jl.party_id = ${customerId}
      and a.code = ${AR_CONTROL_CODE}
      and je.status <> 'draft'
      ${storeId ? sql`and jl.store_id = ${storeId}` : storeIds ? sql`and ${(storeIds.length === 0 ? sql`false` : sql`jl.store_id in (${storeList(storeIds)})`)}` : sql``}
  `)) as unknown as Record<string, string>[];
  return { controlBalance: Number(row?.balance ?? 0).toFixed(2) };
}

/**
 * ⭐ T-209b — the whole register's control balance, org-wide or for one store. Mirrors
 * `apRepo.orgAgingTotal` pointed the other way (`1210` is an asset, `debit - credit`).
 */
export async function orgAgingTotal(tx: Tx, orgId: string, storeId?: string): Promise<string> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(jl.debit - jl.credit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and a.code = ${AR_CONTROL_CODE}
      and je.status <> 'draft'
      ${storeId ? sql`and jl.store_id = ${storeId}` : sql``}
  `)) as unknown as Record<string, string>[];
  return Number(row?.balance ?? 0).toFixed(2);
}

/**
 * ⭐ T-179. A customer's spendable store credit — `2140`, party-filtered, never a stored balance
 * (DEF-075). Mirrors T-170's `advancesPositionOf` (`repo/ap.ts`) pointed the other way: `2140` is
 * a LIABILITY, so its balance is `credit - debit`, opposite `positionOf`'s asset-side `1210`.
 */
export async function creditBalanceOf(
  tx: Tx,
  orgId: string,
  customerId: string,
  /** T-435: only these stores' store-credit lines. Omitted = org-wide (the posting paths). */
  storeIds?: readonly string[],
): Promise<string> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(jl.credit - jl.debit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and jl.party_id = ${customerId}
      and a.code = ${STORE_CREDIT_CODE}
      and je.status <> 'draft'
      ${storeIds ? sql`and ${(storeIds.length === 0 ? sql`false` : sql`jl.store_id in (${storeList(storeIds)})`)}` : sql``}
  `)) as unknown as Record<string, string>[];
  return Number(row?.balance ?? 0).toFixed(2);
}

/**
 * T-602 S6-4: every customer's `2140` store credit (what `creditBalanceOf` returns for one, org-wide) in ONE grouped query. Customers with no `2140` line are absent (their balance is 0).
 */
export async function creditBalancesByCustomer(tx: Tx, orgId: string): Promise<Map<string, string>> {
  const rows = (await tx.execute(sql`
    select jl.party_id as customer_id, coalesce(sum(jl.credit - jl.debit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and a.code = ${STORE_CREDIT_CODE}
      and je.status <> 'draft'
    group by jl.party_id
  `)) as unknown as Record<string, string>[];
  const map = new Map<string, string>();
  for (const r of rows) map.set(String(r.customer_id), Number(r.balance ?? 0).toFixed(2));
  return map;
}

export interface ArOpenItem {
  chargeId: string;
  customerId: string;
  storeId: string;
  chargeDate: string;
  dueDate: string | null;
  referenceNo: string | null;
  totalAmount: string;
  allocatedAmount: string;
  writtenOffAmount: string;
  /** T-494: what credit notes and posted returns have already taken off this charge's receivable (2dp; 0.00 when none). */
  creditedAmount: string;
  outstanding: string;
}

/**
 * ⭐ T-494 (DEF-789) - THE one definition of "credited against a charge", as SQL. Every figure that says what is still owed on a charge
 * (`openItems`, `outstandingForCharge`, `aging`, `listChargesForCustomer`) splices THIS text in and subtracts `cr.amt`; a second copy is how
 * a collection came to be capped on a figure that ignored a credit note and drove 1210 negative.
 *
 * DEF-748 (S5e): every credit already taken off a charge's receivable by a document of its own - a posted customer return and a resolved
 * franchise credit note - is the 1210 credit leg of that document's entry. `orderScope` narrows which trade orders (and so which charges) the
 * CTEs read; it is a performance filter only and never changes what one charge's credited figure is.
 *
 * Defines the CTEs `credit_entries` and `credited(ar_charge_id, amt)`; the caller joins `credited cr on cr.ar_charge_id = ch.id`.
 */
function creditedCtes(orgId: string, orderScope: SQL): SQL {
  return sql`
    credit_entries as (
      select o.ar_charge_id as charge_id, r.journal_entry_id as entry_id
      from customer_returns r join trade_orders o on o.id = r.trade_order_id
      where o.org_id = ${orgId} and o.ar_charge_id is not null ${orderScope}
        and r.status = 'posted' and r.journal_entry_id is not null
      union
      select o.ar_charge_id, d.journal_entry_id
      from trade_discrepancies d join trade_orders o on o.id = d.order_id
      where o.org_id = ${orgId} and o.ar_charge_id is not null ${orderScope}
        and d.disposition = 'franchise_credit' and d.status = 'resolved' and d.journal_entry_id is not null
    ),
    credited as (
      select ce.charge_id as ar_charge_id, sum(jl.credit - jl.debit) as amt
      from credit_entries ce
      join journal_lines jl on jl.entry_id = ce.entry_id
      join accounts a on a.id = jl.account_id
      where a.code = '1210' and a.org_id = ${orgId}
      group by ce.charge_id
    )`;
}

/**
 * Every charge still owed, oldest first.
 *
 * ⚠️ **Store-scoped and required**, exactly as AP's is (Ian, 2026-08-28). A collection posts every
 * leg at its own store, so settling another store's charge would clear a receivable that store
 * never recorded.
 */
export async function openItems(
  tx: Tx,
  orgId: string,
  customerId: string,
  storeId: string,
): Promise<ArOpenItem[]> {
  const rows = (await tx.execute(sql`
    with allocated as (
      select a.ar_charge_id, sum(a.amount_applied) as amt
      from ar_collection_allocations a
      join ar_collections c on c.id = a.ar_collection_id
      where c.status = 'posted'
        and a.ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} and ch.customer_id = ${customerId} and ch.store_id = ${storeId})
      group by a.ar_charge_id
    ),
    written as (
      select ar_charge_id, sum(amount) as amt from ar_write_offs
      where ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} and ch.customer_id = ${customerId} and ch.store_id = ${storeId})
      group by ar_charge_id
    ),
    ${creditedCtes(orgId, sql`and o.customer_id = ${customerId}`)}
    select ch.id as charge_id, ch.customer_id, ch.store_id, ch.charge_date::text as charge_date,
           ch.due_date::text as due_date, ch.reference_no, ch.total_amount::text as total_amount,
           coalesce(al.amt, 0)::text as allocated_amount,
           coalesce(w.amt, 0)::text as written_off_amount,
           coalesce(cr.amt, 0)::text as credited_amount,
           (ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0))::text as outstanding
    from ar_charges ch
    left join allocated al on al.ar_charge_id = ch.id
    left join written w on w.ar_charge_id = ch.id
    left join credited cr on cr.ar_charge_id = ch.id
    where ch.org_id = ${orgId} and ch.customer_id = ${customerId} and ch.store_id = ${storeId}
      and ch.status = 'posted'
      and (ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0)) > ${EPSILON}
    order by ch.charge_date asc
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({
    chargeId: String(r.charge_id ?? r.chargeId),
    customerId: String(r.customer_id ?? r.customerId),
    storeId: String(r.store_id ?? r.storeId),
    chargeDate: String(r.charge_date ?? r.chargeDate),
    dueDate: r.due_date ? String(r.due_date) : null,
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    totalAmount: Number(r.total_amount).toFixed(2),
    allocatedAmount: Number(r.allocated_amount).toFixed(2),
    writtenOffAmount: Number(r.written_off_amount).toFixed(2),
    creditedAmount: Number(r.credited_amount).toFixed(2),
    outstanding: Number(r.outstanding).toFixed(2),
  }));
}

/**
 * ⭐ T-179 invariant 9. What is still owed on ONE specific charge — not the customer's whole
 * position, which `positionOf` already gives and which a return must not reduce by more than
 * this one order actually still owes.
 */
export async function outstandingForCharge(tx: Tx, orgId: string, chargeId: string): Promise<string> {
  const [row] = (await tx.execute(sql`
    with allocated as (
      select a.ar_charge_id, sum(a.amount_applied) as amt
      from ar_collection_allocations a
      join ar_collections c on c.id = a.ar_collection_id
      where c.status = 'posted' and a.ar_charge_id = ${chargeId}
      group by a.ar_charge_id
    ),
    written as (
      select ar_charge_id, sum(amount) as amt from ar_write_offs where ar_charge_id = ${chargeId} group by ar_charge_id
    ),
    ${creditedCtes(orgId, sql`and o.ar_charge_id = ${chargeId}`)}
    select (ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0))::text as outstanding
    from ar_charges ch
    left join allocated al on al.ar_charge_id = ch.id
    left join written w on w.ar_charge_id = ch.id
    left join credited cr on cr.ar_charge_id = ch.id
    where ch.org_id = ${orgId} and ch.id = ${chargeId} and ch.status = 'posted'
  `)) as unknown as Record<string, string>[];
  return row ? Number(row.outstanding).toFixed(2) : '0.00';
}

/**
 * T-433. How many payments (posted collections) are allocated to this charge. A charge with any cannot be
 * voided: the payment would stay allocated to a dead charge.
 */
export async function liveAllocationCount(tx: Tx, orgId: string, chargeId: string): Promise<number> {
  const [row] = (await tx.execute(sql`
    select count(*)::int as n
    from ar_collection_allocations a
    join ar_collections c on c.id = a.ar_collection_id
    where c.org_id = ${orgId} and a.ar_charge_id = ${chargeId} and c.status = 'posted'
  `)) as unknown as { n: number }[];
  // Store-credit applications are collections allocated to the charge, so they are counted above; write-offs settle it too.
  const [wo] = (await tx.execute(sql`
    select count(*)::int as n from ar_write_offs where org_id = ${orgId} and ar_charge_id = ${chargeId}
  `)) as unknown as { n: number }[];
  return (row ? Number(row.n) : 0) + (wo ? Number(wo.n) : 0);
}

/**
 * DEF-796. How many posted customer returns and resolved franchise credit notes are credited against this charge - the same
 * `credit_entries` rows `creditedCtes` reads for every outstanding figure. A charge with any cannot be voided: reversing its entry would
 * undo the receivable a second time.
 */
export async function postedCreditCount(tx: Tx, orgId: string, chargeId: string): Promise<number> {
  const [row] = (await tx.execute(sql`
    with ${creditedCtes(orgId, sql`and o.ar_charge_id = ${chargeId}`)}
    select count(*)::int as n from credit_entries
  `)) as unknown as { n: number }[];
  return row ? Number(row.n) : 0;
}

/** T-433. What has been paid against this charge: the sum of its posted allocations, as 2dp text. */
export async function paidForCharge(tx: Tx, orgId: string, chargeId: string): Promise<string> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(a.amount_applied), 0)::numeric(14,2)::text as paid
    from ar_collection_allocations a
    join ar_collections c on c.id = a.ar_collection_id
    where c.org_id = ${orgId} and a.ar_charge_id = ${chargeId} and c.status = 'posted'
  `)) as unknown as { paid: string }[];
  return row ? row.paid : '0.00';
}

export interface ArAgingBucket {
  customerId: string;
  storeId: string;
  current: string;
  d1to30: string;
  d31to60: string;
  d61to90: string;
  d90plus: string;
}

/** Buckets by DUE DATE, falling back to the charge's own date — bible row 162. */
export async function aging(
  tx: Tx,
  orgId: string,
  asOfDate: string,
  storeId?: string,
): Promise<ArAgingBucket[]> {
  // T-602 S5: the same optional store filter the outer query and the allocated/written sums are narrowed by (alias ch, the outer query's own).
  const storeTail = storeId ? sql`and ch.store_id = ${storeId}` : sql``;
  const rows = (await tx.execute(sql`
    with allocated as (
      select a.ar_charge_id, sum(a.amount_applied) as amt
      from ar_collection_allocations a
      join ar_collections c on c.id = a.ar_collection_id
      where c.status = 'posted'
        and a.ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} ${storeTail})
      group by a.ar_charge_id
    ),
    written as (
      select ar_charge_id, sum(amount) as amt from ar_write_offs
      where ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} ${storeTail})
      group by ar_charge_id
    ),
    ${creditedCtes(orgId, storeId ? sql`and o.store_id = ${storeId}` : sql``)},
    open as (
      select ch.customer_id, ch.store_id,
             coalesce(ch.due_date, ch.charge_date) as aging_date,
             (ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0)) as outstanding
      from ar_charges ch
      left join allocated al on al.ar_charge_id = ch.id
      left join written w on w.ar_charge_id = ch.id
      left join credited cr on cr.ar_charge_id = ch.id
      where ch.org_id = ${orgId} and ch.status = 'posted'
        and (ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0)) > ${EPSILON}
        ${storeTail}
    )
    select customer_id, store_id,
      coalesce(sum(outstanding) filter (where aging_date >= ${asOfDate}), 0)::text as current,
      coalesce(sum(outstanding) filter (where aging_date < ${asOfDate} and aging_date >= (${asOfDate}::date - 30)), 0)::text as d1to30,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 30) and aging_date >= (${asOfDate}::date - 60)), 0)::text as d31to60,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 60) and aging_date >= (${asOfDate}::date - 90)), 0)::text as d61to90,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 90)), 0)::text as d90plus
    from open group by customer_id, store_id order by customer_id, store_id
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({
    customerId: String(r.customer_id ?? r.customerId),
    storeId: String(r.store_id ?? r.storeId),
    current: money(r.current!),
    d1to30: money(r.d1to30!),
    d31to60: money(r.d31to60!),
    d61to90: money(r.d61to90!),
    d90plus: money(r.d90plus!),
  }));
}

export interface PlatformAgingBucket {
  channelId: string;
  channelName: string;
  storeId: string;
  receivableAccountCode: string;
  current: string;
  d1to30: string;
  d31to60: string;
  d61to90: string;
  d90plus: string;
}

/**
 * T-507 - what each delivery platform owes, aged. The platform receivable has no charge documents: the verified sales day debits the
 * channel's own receivable account (`sales_channels.receivable_account_code`, never a hard-coded 1220) and a settlement credits it, so the
 * ledger lines ARE the items. Same bucket edges as `aging` above; each debit is aged by its journal entry date and credits are matched
 * FIFO (oldest debit first) per channel. A channel owed a net credit shows it in `current` so the row still ties to the ledger.
 */
export async function platformAging(
  tx: Tx,
  orgId: string,
  asOfDate: string,
  storeId?: string,
): Promise<PlatformAgingBucket[]> {
  const rows = (await tx.execute(sql`
    with lines as (
      select sc.id as channel_id, sc.name as channel_name, sc.store_id, sc.receivable_account_code as code,
             je.entry_date, jl.id as line_id, (jl.debit - jl.credit) as net
      from journal_lines jl
      join journal_entries je on je.id = jl.entry_id
      join accounts a on a.id = jl.account_id
      join sales_channels sc on sc.id::text = jl.party_id and sc.org_id = je.org_id and sc.receivable_account_code = a.code
      where je.org_id = ${orgId} and je.status <> 'draft' and jl.party_type = 'channel'
        -- A void posts a full-mirror reversal (journal_entries.reversal_of_entry_id). Net each reversal against the entry it reverses by
        -- dropping BOTH from the aging items; otherwise its credit would FIFO-consume the oldest unrelated debit. A full reversal nets to
        -- zero, so the account balance (platformControlBalance, which keeps every line) still ties.
        and je.reversal_of_entry_id is null
        and not exists (select 1 from journal_entries rv where rv.reversal_of_entry_id = je.id and rv.status <> 'draft')
        ${storeId ? sql`and jl.store_id = ${storeId}` : sql``}
    ),
    credited as (
      select channel_id, coalesce(sum(-net) filter (where net < 0), 0) as credits,
             coalesce(sum(net) filter (where net > 0), 0) as debits
      from lines group by channel_id
    ),
    items as (
      select l.channel_id, l.channel_name, l.store_id, l.code, l.entry_date, l.net as amount,
             sum(l.net) over (partition by l.channel_id order by l.entry_date, l.line_id) as running
      from lines l where l.net > 0
    ),
    open as (
      select i.channel_id, i.channel_name, i.store_id, i.code, i.entry_date as aging_date,
             greatest(0, least(i.amount, i.running - c.credits)) as outstanding
      from items i join credited c on c.channel_id = i.channel_id
      union all
      select l.channel_id, l.channel_name, l.store_id, l.code, ${asOfDate}::date as aging_date, (c.debits - c.credits) as outstanding
      from (select distinct channel_id, channel_name, store_id, code from lines) l
      join credited c on c.channel_id = l.channel_id
      where c.credits > c.debits
    )
    select channel_id::text, channel_name, store_id::text, code,
      coalesce(sum(outstanding) filter (where aging_date >= ${asOfDate}), 0)::text as current,
      coalesce(sum(outstanding) filter (where aging_date < ${asOfDate} and aging_date >= (${asOfDate}::date - 30)), 0)::text as d1to30,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 30) and aging_date >= (${asOfDate}::date - 60)), 0)::text as d31to60,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 60) and aging_date >= (${asOfDate}::date - 90)), 0)::text as d61to90,
      coalesce(sum(outstanding) filter (where aging_date < (${asOfDate}::date - 90)), 0)::text as d90plus
    from open
    group by channel_id, channel_name, store_id, code
    having abs(sum(outstanding)) > ${EPSILON}
    order by channel_name, channel_id
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({
    channelId: String(r.channel_id),
    channelName: String(r.channel_name),
    storeId: String(r.store_id),
    receivableAccountCode: String(r.code),
    current: Number(r.current).toFixed(2),
    d1to30: Number(r.d1to30).toFixed(2),
    d31to60: Number(r.d31to60).toFixed(2),
    d61to90: Number(r.d61to90).toFixed(2),
    d90plus: Number(r.d90plus).toFixed(2),
  }));
}

/** T-507 - the platform receivable accounts' own balance (each channel on the account it names), as the aging's tie-out. */
export async function platformControlBalance(tx: Tx, orgId: string, storeId?: string): Promise<string> {
  const [row] = (await tx.execute(sql`
    select coalesce(sum(jl.debit - jl.credit), 0)::text as balance
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId} and je.status <> 'draft' and jl.party_type = 'channel'
      and exists (
        select 1 from sales_channels sc
        where sc.id::text = jl.party_id and sc.org_id = je.org_id and sc.receivable_account_code = a.code
      )
      ${storeId ? sql`and jl.store_id = ${storeId}` : sql``}
  `)) as unknown as Record<string, string>[];
  return Number(row?.balance ?? 0).toFixed(2);
}

/** T-507 - open or submitted sales days with a platform (non-remitted) channel amount above zero: sales not yet receivable. */
export async function daysWaitingForVerification(tx: Tx, orgId: string, storeId?: string): Promise<number> {
  const [row] = (await tx.execute(sql`
    select count(*)::int as n
    from sales_days sd
    where sd.org_id = ${orgId} and sd.status in ('open', 'submitted')
      ${storeId ? sql`and sd.store_id = ${storeId}` : sql``}
      and exists (
        select 1 from sales_day_channels sdc join sales_channels sc on sc.id = sdc.channel_id
        where sdc.sales_day_id = sd.id and sc.is_remitted_daily = false and sdc.amount > 0
      )
  `)) as unknown as { n: number }[];
  return row ? Number(row.n) : 0;
}

/**
 * ⛔ Lock the charges a collection is about to settle, BEFORE reading their balances.
 *
 * ⚠️ AP's equivalent test **passed before its lock existed**, purely because the winning
 * transaction happened to commit before the loser read. This one is written knowing that: without
 * the lock two collections both see a charge as open and both settle it.
 */
export async function lockChargesForAllocation(tx: Tx, orgId: string, chargeIds: string[]): Promise<void> {
  if (chargeIds.length === 0) return;
  const ids = sql.join(chargeIds.map((id) => sql`${id}`), sql`, `);
  await tx.execute(sql`
    select id from ar_charges where org_id = ${orgId} and id in (${ids}) order by id for update
  `);
}

// -------------------------------------------------------------------------------------
// collections, allocations, write-offs
// -------------------------------------------------------------------------------------

export interface ArCollectionRow {
  id: string;
  orgId: string;
  storeId: string;
  customerId: string;
  collectionDate: string;
  amount: string;
  platformFee: string;
  moneyAccountId: string;
  referenceNo: string | null;
  notes: string | null;
  receiptFileId: string | null;
  status: ArDocStatus;
  journalEntryId: string | null;
  createdBy: string;
}

/**
 * T-371 C2 — `amount` and `platformFee` are `(14,2)` brands. ✎R13: `platform_fee` is NOT NULL DEFAULT 0, so a blank
 * fee is OMITTED and the column default applies — the writer never invents `'0'`.
 */
export type InsertCollectionInput = Pick<
  SafeInsert<typeof arCollections>,
  'orgId' | 'storeId' | 'customerId' | 'collectionDate' | 'moneyAccountId' | 'createdBy'
> & {
  amount: Money;
  platformFee?: Money;
  referenceNo: string | null;
  notes: string | null;
  receiptFileId: string | null;
};

export async function insertCollection(tx: Tx, input: InsertCollectionInput): Promise<{ id: string }> {
  const [row] = await tx.insert(arCollections).values(input).returning({ id: arCollections.id });
  return row!;
}

export async function getCollectionById(tx: Tx, orgId: string, id: string): Promise<ArCollectionRow | undefined> {
  const [row] = await tx
    .select()
    .from(arCollections)
    .where(and(eq(arCollections.id, id), eq(arCollections.orgId, orgId)))
    .limit(1);
  return row as ArCollectionRow | undefined;
}

export async function markCollectionPosted(
  tx: Tx,
  orgId: string,
  id: string,
  input: { journalEntryId: string },
): Promise<void> {
  await tx
    .update(arCollections)
    .set({ status: 'posted', journalEntryId: input.journalEntryId, postedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(arCollections.id, id), eq(arCollections.orgId, orgId)));
}

export async function markCollectionVoided(
  tx: Tx,
  orgId: string,
  id: string,
  input: { voidedBy: string; voidReason: string },
): Promise<void> {
  const updated = await tx
    .update(arCollections)
    .set({ status: 'voided', voidedBy: input.voidedBy, voidedAt: sql`now()`, voidReason: input.voidReason, updatedAt: sql`now()` })
    .where(and(eq(arCollections.id, id), eq(arCollections.orgId, orgId), sql`${arCollections.status} <> 'voided'`))
    .returning({ id: arCollections.id });
  if (updated.length === 0) throw recordGone(`markCollectionVoided: collection ${id} does not exist or is already voided`, 'collection');
}

export async function insertAllocations(
  tx: Tx,
  collectionId: string,
  allocations: { chargeId: string; amountApplied: Money }[],
): Promise<void> {
  if (allocations.length === 0) return;
  const rows: (SafeInsert<typeof arCollectionAllocations> & { amountApplied: Money })[] = allocations.map((a) => ({
    arCollectionId: collectionId,
    arChargeId: a.chargeId,
    amountApplied: a.amountApplied,
  }));
  await tx.insert(arCollectionAllocations).values(rows);
}

/** T-371 C2 — `amount` is a `(14,2)` brand. */
export type InsertWriteOffInput = Pick<
  SafeInsert<typeof arWriteOffs>,
  'orgId' | 'arChargeId' | 'reason' | 'journalEntryId' | 'writtenOffBy'
> & {
  amount: Money;
};

export async function insertWriteOff(tx: Tx, input: InsertWriteOffInput): Promise<{ id: string }> {
  const [row] = await tx.insert(arWriteOffs).values(input).returning({ id: arWriteOffs.id });
  return row!;
}

/** T-367 / DEF-201 (R1) — a write-off retry resolves the journal entry its idempotency key already
 *  named back to the `ar_write_offs` row it posted, instead of inserting a second one. */
export async function getWriteOffByEntryId(
  tx: Tx,
  orgId: string,
  journalEntryId: string,
): Promise<{ id: string } | undefined> {
  const [row] = await tx
    .select({ id: arWriteOffs.id })
    .from(arWriteOffs)
    .where(and(eq(arWriteOffs.orgId, orgId), eq(arWriteOffs.journalEntryId, journalEntryId)))
    .limit(1);
  return row;
}

// -------------------------------------------------------------------------------------
// registers — T-226
// -------------------------------------------------------------------------------------

export interface ArChargeListRow {
  chargeId: string;
  storeId: string;
  chargeDate: string;
  dueDate: string | null;
  referenceNo: string | null;
  notes: string | null;
  totalAmount: string;
  allocatedAmount: string;
  writtenOffAmount: string;
  /** T-494: credit notes and posted returns already taken off this charge (2dp). */
  creditedAmount: string;
  outstanding: string;
  status: ArDocStatus;
  journalEntryId: string | null;
  createdBy: string;
}

/**
 * Every charge a customer has, settled or not — the register `openItems` deliberately is not.
 *
 * ⭐ `allocated` / `writtenOff` / `outstanding` come out of the SAME CTEs `openItems` uses, in one
 * statement. ⛔ Computing outstanding in TypeScript from two other queries would be a second
 * derivation of one figure, and two derivations of one figure are exactly how v1's stored
 * `outstandingBalance` came to disagree with its own inputs on 106 of 794 live rows.
 *
 * ⚠️ A voided charge reports `outstanding = 0.00`, never its arithmetic remainder. Its entry was
 * reversed, so nothing is owed on it — reporting the remainder would show a debt that does not
 * exist and would not tie to `1210`.
 */
export interface ArRegisterFilter {
  storeId?: string;
  storeIds?: readonly string[];
  limit?: number;
  offset?: number;
  /** Charge date range, YYYY-MM-DD, both ends included. */
  from?: string;
  to?: string;
  /** The number lookup: the charge's reference no., prefix, case-insensitive. When set, `alsoOpen` is ignored. */
  q?: string;
  /** Also return every posted charge that still has an outstanding balance, whatever its date (an unpaid invoice is never hidden by the range). */
  alsoOpen?: boolean;
}

/** The charges of one customer with their settled/outstanding figures, filtered but not ordered or paged (the list and its count share it). */
function chargesQuery(orgId: string, customerId: string, opts: ArRegisterFilter) {
  const storeFilter = opts.storeId
    ? sql`and ch.store_id = ${opts.storeId}`
    : opts.storeIds
      ? sql`and ${(opts.storeIds.length === 0 ? sql`false` : sql`ch.store_id in (${storeList(opts.storeIds)})`)}`
      : sql``;
  const typed = (opts.q ?? '').trim();
  const inRange = and(opts.from ? sql`t.charge_date::date >= ${opts.from}::date` : undefined, opts.to ? sql`t.charge_date::date <= ${opts.to}::date` : undefined);
  const pick = typed
    ? and(sql`upper(t.reference_no) like upper(${`${escapeLike(typed)}%`})`, inRange)
    : opts.alsoOpen && inRange
      ? sql`(${inRange} or (t.status = 'posted' and t.outstanding::numeric > 0))`
      : inRange;
  return sql`
    select t.* from (
    with allocated as (
      select a.ar_charge_id, sum(a.amount_applied) as amt
      from ar_collection_allocations a
      join ar_collections c on c.id = a.ar_collection_id
      where c.status = 'posted'
        and a.ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} and ch.customer_id = ${customerId} ${storeFilter})
      group by a.ar_charge_id
    ),
    written as (
      select ar_charge_id, sum(amount) as amt from ar_write_offs
      where ar_charge_id in (select ch.id from ar_charges ch where ch.org_id = ${orgId} and ch.customer_id = ${customerId} ${storeFilter})
      group by ar_charge_id
    ),
    ${creditedCtes(orgId, sql`and o.customer_id = ${customerId}`)}
    select ch.id as charge_id, ch.store_id, ch.charge_date::text as charge_date,
           ch.due_date::text as due_date, ch.reference_no, ch.notes,
           ch.total_amount::text as total_amount,
           coalesce(al.amt, 0)::text as allocated_amount,
           coalesce(w.amt, 0)::text as written_off_amount,
           (case when ch.status = 'posted' then coalesce(cr.amt, 0) else 0 end)::text as credited_amount,
           (case when ch.status = 'posted'
                 then ch.total_amount - coalesce(al.amt, 0) - coalesce(w.amt, 0) - coalesce(cr.amt, 0)
                 else 0 end)::text as outstanding,
           ch.status, ch.journal_entry_id, ch.created_by, ch.created_at
    from ar_charges ch
    left join allocated al on al.ar_charge_id = ch.id
    left join written w on w.ar_charge_id = ch.id
    left join credited cr on cr.ar_charge_id = ch.id
    where ch.org_id = ${orgId} and ch.customer_id = ${customerId} ${storeFilter}
    ) t
    ${pick ? sql`where ${pick}` : sql``}`;
}

export async function listChargesForCustomer(tx: Tx, orgId: string, customerId: string, opts: ArRegisterFilter = {}): Promise<ArChargeListRow[]> {
  const rows = (await tx.execute(sql`${chargesQuery(orgId, customerId, opts)}
    order by t.charge_date desc, t.created_at desc, t.charge_id desc
    limit ${opts.limit ?? 200} offset ${opts.offset ?? 0}
  `)) as unknown as Record<string, string>[];
  return rows.map((r) => ({
    chargeId: String(r.charge_id),
    storeId: String(r.store_id),
    chargeDate: String(r.charge_date),
    dueDate: r.due_date ? String(r.due_date) : null,
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    notes: r.notes ? String(r.notes) : null,
    totalAmount: Number(r.total_amount).toFixed(2),
    allocatedAmount: Number(r.allocated_amount).toFixed(2),
    writtenOffAmount: Number(r.written_off_amount).toFixed(2),
    creditedAmount: Number(r.credited_amount).toFixed(2),
    outstanding: Number(r.outstanding).toFixed(2),
    status: String(r.status) as ArDocStatus,
    journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
    createdBy: String(r.created_by),
  }));
}

/** T-737 S4: one page (50) of a customer's charges: the date range (and any unpaid charge, whatever its date) or the reference-no lookup, newest first. */
export async function listChargesPage(tx: Tx, orgId: string, customerId: string, f: ArRegisterFilter & { page?: number }): Promise<Paged<ArChargeListRow>> {
  const [c] = (await tx.execute(sql`select count(*)::int as n from (${chargesQuery(orgId, customerId, f)}) x`)) as unknown as { n: number }[];
  const total = Number(c?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = await listChargesForCustomer(tx, orgId, customerId, { ...f, limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE });
  return { rows, total, page, pageSize: LIST_PAGE_SIZE };
}

export interface ArCollectionAllocationView {
  chargeId: string;
  referenceNo: string | null;
  chargeDate: string;
  amountApplied: string;
}

export interface ArCollectionListRow {
  collectionId: string;
  storeId: string;
  collectionDate: string;
  amount: string;
  platformFee: string;
  moneyAccountId: string;
  moneyAccountName: string | null;
  referenceNo: string | null;
  notes: string | null;
  receiptFileId: string | null;
  status: ArDocStatus;
  journalEntryId: string | null;
  allocations: ArCollectionAllocationView[];
}

/**
 * What has come back in — and the half a list of amounts cannot answer: WHICH debts each payment
 * settled.
 *
 * ⭐ The allocations are aggregated in the same statement rather than fetched per row. A follow-up
 * query per collection is an N+1 on a page whose entire purpose is showing many rows.
 */
/** The WHERE (on `ar_collections co`) of a customer's collections: store scope, collection-date range, reference-no prefix lookup. */
function collectionsWhere(orgId: string, customerId: string, opts: ArRegisterFilter) {
  const storeFilter = opts.storeId
    ? sql`co.store_id = ${opts.storeId}`
    : opts.storeIds
      ? opts.storeIds.length === 0 ? sql`false` : sql`co.store_id in (${storeList(opts.storeIds)})`
      : undefined;
  const typed = (opts.q ?? '').trim();
  return and(
    sql`co.org_id = ${orgId}`,
    sql`co.customer_id = ${customerId}`,
    storeFilter,
    opts.from ? sql`co.collection_date >= ${opts.from}::date` : undefined,
    opts.to ? sql`co.collection_date <= ${opts.to}::date` : undefined,
    typed ? sql`upper(co.reference_no) like upper(${`${escapeLike(typed)}%`})` : undefined,
  );
}

export async function listCollectionsForCustomer(
  tx: Tx,
  orgId: string,
  customerId: string,
  opts: ArRegisterFilter = {},
): Promise<ArCollectionListRow[]> {
  const rows = (await tx.execute(sql`
    select co.id as collection_id, co.store_id, co.collection_date::text as collection_date,
           co.amount::text as amount, co.platform_fee::text as platform_fee,
           co.money_account_id, ma.name as money_account_name,
           co.reference_no, co.notes, co.receipt_file_id, co.status, co.journal_entry_id,
           coalesce(
             (select json_agg(json_build_object(
                        'chargeId', a.ar_charge_id,
                        'referenceNo', ch.reference_no,
                        'chargeDate', ch.charge_date::text,
                        'amountApplied', a.amount_applied::text)
                      order by ch.charge_date asc)
              from ar_collection_allocations a
              join ar_charges ch on ch.id = a.ar_charge_id
              where a.ar_collection_id = co.id),
             '[]'::json) as allocations
    from ar_collections co
    left join money_accounts ma on ma.id = co.money_account_id
    where ${collectionsWhere(orgId, customerId, opts)}
    order by co.collection_date desc, co.created_at desc, co.id desc
    limit ${opts.limit ?? 200} offset ${opts.offset ?? 0}
  `)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({
    collectionId: String(r.collection_id),
    storeId: String(r.store_id),
    collectionDate: String(r.collection_date),
    amount: Number(r.amount).toFixed(2),
    platformFee: Number(r.platform_fee).toFixed(2),
    moneyAccountId: String(r.money_account_id),
    moneyAccountName: r.money_account_name ? String(r.money_account_name) : null,
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    notes: r.notes ? String(r.notes) : null,
    receiptFileId: r.receipt_file_id ? String(r.receipt_file_id) : null,
    status: String(r.status) as ArDocStatus,
    journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
    allocations: ((r.allocations ?? []) as ArCollectionAllocationView[]).map((a) => ({
      chargeId: String(a.chargeId),
      referenceNo: a.referenceNo ? String(a.referenceNo) : null,
      chargeDate: String(a.chargeDate),
      amountApplied: Number(a.amountApplied).toFixed(2),
    })),
  }));
}

/** T-737 S4: one page (50) of a customer's collections inside a date range, or found by reference no., newest first. */
export async function listCollectionsPage(tx: Tx, orgId: string, customerId: string, f: ArRegisterFilter & { page?: number }): Promise<Paged<ArCollectionListRow>> {
  const [c] = (await tx.execute(sql`select count(*)::int as n from ar_collections co where ${collectionsWhere(orgId, customerId, f)}`)) as unknown as { n: number }[];
  const total = Number(c?.n ?? 0);
  const page = clampPage(f.page ?? 1, total);
  const rows = await listCollectionsForCustomer(tx, orgId, customerId, { ...f, limit: LIST_PAGE_SIZE, offset: (page - 1) * LIST_PAGE_SIZE });
  return { rows, total, page, pageSize: LIST_PAGE_SIZE };
}

export interface ArWriteOffView {
  id: string;
  chargeId: string;
  amount: string;
  reason: string;
  journalEntryId: string;
  writtenOffBy: string;
  writtenOffAt: Date;
}

/**
 * ⚠️ Keyed by CHARGE, and a list rather than a total. Partial write-offs are supported, so
 * "written off" is a history: one number would hide that a debt was declared dead twice, by two
 * people, on two dates — which is precisely what anyone auditing a write-off wants to see.
 */
export async function listWriteOffsForCharge(tx: Tx, orgId: string, chargeId: string): Promise<ArWriteOffView[]> {
  const rows = await tx
    .select()
    .from(arWriteOffs)
    .where(and(eq(arWriteOffs.orgId, orgId), eq(arWriteOffs.arChargeId, chargeId)))
    .orderBy(arWriteOffs.writtenOffAt);
  return rows.map((r) => ({
    id: r.id,
    chargeId: r.arChargeId,
    amount: Number(r.amount).toFixed(2),
    reason: r.reason,
    journalEntryId: r.journalEntryId,
    writtenOffBy: r.writtenOffBy,
    writtenOffAt: r.writtenOffAt,
  }));
}
