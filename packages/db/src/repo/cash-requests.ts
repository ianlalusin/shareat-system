/**
 * The only place SQL is written for cash requests. T-144, bible row 159.
 *
 * ## ⭐ `floatPositionOf` is the point of this file
 *
 * v1 stores `remainingAmount` and `varianceAmount`; both are subtractions of things the ledger
 * already knows. Here the float is read off `1120`, attributed by the party — so *"who still owes
 * a liquidation?"* has exactly one answer.
 */
import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { LIST_PAGE_SIZE, clampPage, type Paged } from './list-search';
import type { Tx } from '../client';
import { cashRequests, type CashRequestStatus } from '../../schema/cash-requests';
import { recordGone } from './record-gone';
import { refuse } from '../refusal';
import type { Money } from '@shareat/core/money';
import type { SafeInsert, SafeUpdate } from './numeric-input';

export const STAFF_FLOAT_CODE = '1120';
export const RELEASE_SOURCE = 'cash_request_release';
export const RETURN_SOURCE = 'cash_request_return';
export const SHORTAGE_SOURCE = 'cash_request_shortage';
export const PARTY_TYPE = 'cash_request';

/**
 * DEF-1100: a `released` request has money out only while the ledger says so (the sum `floatPositionOf` calls outstanding). A float spent to the last
 * centavo stays `released`, so a voided expense opens it again by itself. Every read that means "money is out" goes through this.
 */
export const floatHoldsCash = (orgColumn: SQL, idColumn: SQL): SQL => sql`(
  select coalesce(sum(jl.debit - jl.credit), 0)
  from journal_lines jl
  join journal_entries je on je.id = jl.entry_id
  join accounts a on a.id = jl.account_id
  where je.org_id = ${orgColumn} and jl.party_type = ${PARTY_TYPE} and jl.party_id = ${idColumn}::text
    and a.code = ${STAFF_FLOAT_CODE} and je.status <> 'draft'
) > 0`;

const moneyOut = (): SQL => and(eq(cashRequests.status, 'released'), floatHoldsCash(sql`${cashRequests.orgId}`, sql`${cashRequests.id}`))!;

export interface CashRequestRow {
  id: string;
  orgId: string;
  storeId: string;
  requestedFor: string;
  purpose: string;
  requestedAmount: string;
  requestedOn: string;
  status: CashRequestStatus;
  approvedAmount: string | null;
  approvedBy: string | null;
  decidedOn: string | null;
  rejectReason: string | null;
  releasedFromMoneyAccountId: string | null;
  releasedOn: string | null;
  releasedBy: string | null;
  notes: string | null;
  createdAt: Date;
}

/** T-371 C2 — `requestedAmount` is NOT NULL, no default: a `Money` brand minted by `money()`/`decimal()`. */
export type InsertRequestInput = Pick<
  SafeInsert<typeof cashRequests>,
  'orgId' | 'storeId' | 'requestedFor' | 'purpose' | 'requestedOn' | 'createdBy'
> & {
  requestedAmount: Money;
  notes: string | null;
};

export async function insertRequest(
  tx: Tx,
  input: InsertRequestInput,
): Promise<{ id: string }> {
  const [row] = await tx.insert(cashRequests).values(input).returning({ id: cashRequests.id });
  return row!;
}

export async function getById(
  tx: Tx,
  orgId: string,
  id: string,
): Promise<CashRequestRow | undefined> {
  const [row] = await tx
    .select()
    .from(cashRequests)
    .where(and(eq(cashRequests.id, id), eq(cashRequests.orgId, orgId)))
    .limit(1);
  return row as CashRequestRow | undefined;
}

export interface RequestsPageFilter {
  /** requested_on range, YYYY-MM-DD, both ends included. */
  from?: string;
  to?: string;
  /** Only these stores (an empty list matches nothing); omitted = every store. */
  storeIds?: readonly string[];
  page?: number;
}

/** T-737 S4: one page (50) of the register, newest request first, in the database. Range = cash_requests_org_requested_idx (0344). */
export async function listRequestsPage(tx: Tx, orgId: string, f: RequestsPageFilter = {}): Promise<Paged<CashRequestRow>> {
  const where = and(
    eq(cashRequests.orgId, orgId),
    f.from ? gte(cashRequests.requestedOn, f.from) : undefined,
    f.to ? lte(cashRequests.requestedOn, f.to) : undefined,
    f.storeIds ? (f.storeIds.length ? inArray(cashRequests.storeId, [...f.storeIds]) : sql`false`) : undefined,
  );
  const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(cashRequests).where(where);
  const total = c?.n ?? 0;
  const page = clampPage(f.page ?? 1, total);
  const rows = await tx
    .select()
    .from(cashRequests)
    .where(where)
    .orderBy(desc(cashRequests.requestedOn), desc(cashRequests.id))
    .limit(LIST_PAGE_SIZE)
    .offset((page - 1) * LIST_PAGE_SIZE);
  return { rows: rows as CashRequestRow[], total, page, pageSize: LIST_PAGE_SIZE };
}

/** Every request still open (asked, or released with money still out), whatever its date: the figures that must not hide behind a date range. Few by nature. */
export async function listOpenRequests(tx: Tx, orgId: string, storeIds?: readonly string[]): Promise<CashRequestRow[]> {
  const rows = await tx
    .select()
    .from(cashRequests)
    .where(
      and(
        eq(cashRequests.orgId, orgId),
        or(eq(cashRequests.status, 'requested'), moneyOut()),
        storeIds ? (storeIds.length ? inArray(cashRequests.storeId, [...storeIds]) : sql`false`) : undefined,
      ),
    )
    .orderBy(desc(cashRequests.requestedOn), desc(cashRequests.id));
  return rows as CashRequestRow[];
}

/** T-371 C2 — `approvedAmount` is nullable (14,2): a `Money` brand or null. */
export type UpdateRequestValues = Pick<
  SafeUpdate<typeof cashRequests>,
  'approvedBy' | 'decidedOn' | 'rejectReason' | 'releasedFromMoneyAccountId' | 'releasedOn' | 'releasedBy'
> & {
  status?: CashRequestStatus;
  approvedAmount?: Money | null;
};

export async function update(
  tx: Tx,
  orgId: string,
  id: string,
  values: UpdateRequestValues,
  /** DEF-887: the status(es) the row must still be in. A row that moved on since it was read updates nothing and refuses. */
  expectedStatus?: CashRequestStatus | readonly CashRequestStatus[],
): Promise<void> {
  const expected = expectedStatus === undefined ? undefined : ([] as CashRequestStatus[]).concat(expectedStatus);
  const updated = await tx
    .update(cashRequests)
    .set({ ...values, updatedAt: sql`now()` })
    .where(
      and(
        eq(cashRequests.id, id),
        eq(cashRequests.orgId, orgId),
        ...(expected ? [inArray(cashRequests.status, expected)] : []),
      ),
    )
    .returning({ id: cashRequests.id });
  if (updated.length === 0 && expected && (await getById(tx, orgId, id))) {
    throw refuse(
      `update: cash request ${id} is no longer ${expected.join('/')}`,
      'This cash request was changed by someone else a moment ago. Reload the page and look again.',
    );
  }
  if (updated.length === 0) {
    throw recordGone(`update: cash request ${id} does not exist in org ${orgId}`, 'cash request');
  }
}

// -------------------------------------------------------------------------------------
// ⭐ Derived — the float, read off 1120
// -------------------------------------------------------------------------------------

export interface FloatPosition {
  released: string;
  /** Spent through expenses — T-122 already posts these against `1120`. */
  spent: string;
  returned: string;
  short: string;
  /** ⭐ What the holder still has. **Zero closes the request** — derived, never stamped. */
  outstanding: string;
}

/**
 * The float's position, from the ledger.
 *
 * ⭐ **`outstanding` is simply the balance of `1120` for this party** — every debit is money going
 * out to the holder, every credit is money accounted for. That it equals
 * `released − spent − returned − short` is arithmetic, not a second definition, which is exactly
 * why it cannot disagree with itself.
 *
 * ⚠️ Reversed entries are INCLUDED: they and their reversals net to zero. Excluding the original
 * while keeping its mirror is the mistake T-126 made and its tests caught.
 */
export async function floatPositionOf(
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<FloatPosition> {
  const [row] = (await tx.execute(sql`
    select
      coalesce(sum(case when je.source_type = ${RELEASE_SOURCE}  then jl.debit  - jl.credit else 0 end), 0)::text as released,
      coalesce(sum(case when je.source_type = ${RETURN_SOURCE}   then jl.credit - jl.debit  else 0 end), 0)::text as returned,
      coalesce(sum(case when je.source_type = ${SHORTAGE_SOURCE} then jl.credit - jl.debit  else 0 end), 0)::text as short,
      coalesce(sum(case when je.source_type not in (${RELEASE_SOURCE}, ${RETURN_SOURCE}, ${SHORTAGE_SOURCE})
                        then jl.credit - jl.debit else 0 end), 0)::text as spent,
      coalesce(sum(jl.debit - jl.credit), 0)::text as outstanding
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and jl.party_id = ${requestId}
      and a.code = ${STAFF_FLOAT_CODE}
      and je.status <> 'draft'
  `)) as unknown as Record<string, string>[];

  const n = (k: string, alt: string) => Number(row?.[k] ?? row?.[alt] ?? 0);
  return {
    released: n('released', 'released').toFixed(2),
    spent: n('spent', 'spent').toFixed(2),
    returned: n('returned', 'returned').toFixed(2),
    short: n('short', 'short').toFixed(2),
    outstanding: n('outstanding', 'outstanding').toFixed(2),
  };
}

/** Every request's float in one query — the register's N+1 guard. */
export async function floatsByRequest(
  tx: Tx,
  orgId: string,
): Promise<Map<string, FloatPosition>> {
  const rows = await tx.execute(sql`
    select jl.party_id as request_id,
      coalesce(sum(case when je.source_type = ${RELEASE_SOURCE}  then jl.debit  - jl.credit else 0 end), 0)::text as released,
      coalesce(sum(case when je.source_type = ${RETURN_SOURCE}   then jl.credit - jl.debit  else 0 end), 0)::text as returned,
      coalesce(sum(case when je.source_type = ${SHORTAGE_SOURCE} then jl.credit - jl.debit  else 0 end), 0)::text as short,
      coalesce(sum(case when je.source_type not in (${RELEASE_SOURCE}, ${RETURN_SOURCE}, ${SHORTAGE_SOURCE})
                        then jl.credit - jl.debit else 0 end), 0)::text as spent,
      coalesce(sum(jl.debit - jl.credit), 0)::text as outstanding
    from journal_lines jl
    join journal_entries je on je.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    where je.org_id = ${orgId}
      and jl.party_type = ${PARTY_TYPE}
      and a.code = ${STAFF_FLOAT_CODE}
      and je.status <> 'draft'
    group by jl.party_id
  `);

  const map = new Map<string, FloatPosition>();
  for (const r of rows as unknown as Record<string, string>[]) {
    map.set(String(r.request_id ?? r.requestId), {
      released: Number(r.released ?? 0).toFixed(2),
      spent: Number(r.spent ?? 0).toFixed(2),
      returned: Number(r.returned ?? 0).toFixed(2),
      short: Number(r.short ?? 0).toFixed(2),
      outstanding: Number(r.outstanding ?? 0).toFixed(2),
    });
  }
  return map;
}

/** ⭐ Floats still in someone's hands — the list that must not hide. */
export async function openFloats(tx: Tx, orgId: string): Promise<CashRequestRow[]> {
  const rows = await tx
    .select()
    .from(cashRequests)
    .where(and(eq(cashRequests.orgId, orgId), moneyOut()))
    .orderBy(desc(cashRequests.releasedOn));
  return rows as CashRequestRow[];
}

/**
 * ⭐ T-414 (ruling 6): lock the named requests for the rest of this transaction (`SELECT ... FOR UPDATE`).
 *
 * `approveExpense` calls this BEFORE it reads `floatPositionOf`, so two approvals drawing on one float serialise on the
 * request row: the second waits for the first to commit, then reads the balance the first left. ⛔ Without the lock both
 * read the same outstanding and both pass. Ids are de-duplicated and locked in id order, so two approvals naming the
 * same requests in a different order cannot deadlock. A request that does not exist in this org is simply absent.
 */
export async function lockForSpend(tx: Tx, orgId: string, ids: readonly string[]): Promise<CashRequestRow[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await tx
    .select()
    .from(cashRequests)
    .where(and(eq(cashRequests.orgId, orgId), inArray(cashRequests.id, unique)))
    .orderBy(asc(cashRequests.id))
    .for('update');
  return rows as CashRequestRow[];
}

// ---- T-692: the dashboard's own-requests and to-approve reads -----------------------------------------------------------

/** ⭐ T-692 `me-requests`: the person's OWN cash requests that are still open (asked, approved, or released with money still out), newest first. Own = `created_by`; no person parameter. */
export async function openOfCreator(tx: Tx, orgId: string, personId: string): Promise<CashRequestRow[]> {
  const rows = await tx
    .select()
    .from(cashRequests)
    .where(and(eq(cashRequests.orgId, orgId), eq(cashRequests.createdBy, personId), or(inArray(cashRequests.status, ['requested', 'approved']), moneyOut())))
    .orderBy(desc(cashRequests.createdAt))
    .limit(50);
  return rows as CashRequestRow[];
}

/** T-692 `mgr-waiting`: how many requests wait for a decision (`requested`) at these stores. An empty list is 0, never "all stores". */
export async function countAwaitingDecision(tx: Tx, orgId: string, storeIds: readonly string[]): Promise<number> {
  if (storeIds.length === 0) return 0;
  const rows = await tx
    .select({ id: cashRequests.id })
    .from(cashRequests)
    .where(and(eq(cashRequests.orgId, orgId), eq(cashRequests.status, 'requested'), inArray(cashRequests.storeId, [...storeIds])));
  return rows.length;
}
