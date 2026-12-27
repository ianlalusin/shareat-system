/**
 * v1_replay_runs + v1_replay_links - T-725 R0 (migration 0322). docs/tasks/725-replay-harness.md.
 * The only place SQL is written for the replay harness. Every function runs under the caller's org principal (`withOrgPrincipal`).
 *
 * A link is the harness's memory of ONE v1 record: `landed` (the v2 document it made) or `refused` (a plain reason). Nothing here decides which: the domain does,
 * and writes the link in the same transaction as the v2 document it describes.
 */
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import {
  v1ReplayLinks,
  v1ReplayRuns,
  v1ReplaySettings,
  type V1ReplayCounts,
  type V1ReplayLinkRow,
  type V1ReplayMode,
  type V1ReplayRunRow,
  type V1ReplayRunStatus,
} from '../../schema/v1-replay';
import { salesDays } from '../../schema/sales-days';
import type { Money } from '@shareat/core/money';
import { persons } from '../../schema/persons';
import { personCredentials, sessions } from '../../schema/sessions';
import { posV1StoreLinks } from '../../schema/pos-v1';
import { entryLive } from './deduction-agreements';

export type { V1ReplayCounts, V1ReplayLinkRow, V1ReplayRunRow, V1ReplayMode, V1ReplayRunStatus };

export interface InsertRunInput {
  readonly orgId: string;
  readonly startedBy: string;
  readonly kinds: readonly string[];
  readonly storeIds: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly mode: V1ReplayMode;
}

export async function insertRun(tx: Tx, input: InsertRunInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(v1ReplayRuns)
    .values({ ...input, kinds: [...input.kinds], storeIds: [...input.storeIds] })
    .returning({ id: v1ReplayRuns.id });
  return row!;
}

export async function finishRun(tx: Tx, orgId: string, runId: string, status: Exclude<V1ReplayRunStatus, 'running'>, counts: V1ReplayCounts): Promise<void> {
  await tx
    .update(v1ReplayRuns)
    .set({ status, counts, finishedAt: sql`now()` })
    .where(and(eq(v1ReplayRuns.orgId, orgId), eq(v1ReplayRuns.id, runId)));
}

export async function getLink(tx: Tx, orgId: string, kind: string, v1Path: string): Promise<V1ReplayLinkRow | undefined> {
  const [row] = await tx
    .select()
    .from(v1ReplayLinks)
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.kind, kind), eq(v1ReplayLinks.v1Path, v1Path)))
    .limit(1);
  return row;
}

export interface LinkFacts {
  /** T-734 S5: a link id chosen BEFORE the record lands (an org-wide kind stamps it on the rows it makes). Absent = the database default. */
  readonly id?: string;
  readonly runId: string;
  readonly storeId: string | null;
  readonly businessDate: string | null;
  readonly v1Hash: string;
  readonly v1Amount: Money | null;
  readonly state: 'landed' | 'refused';
  readonly v2Table: string | null;
  readonly v2Id: string | null;
  readonly reason: string | null;
  /** T-726: v1 values for fields another v2 record owns (or `gap.<field>` amounts on a refused day); null for none. */
  readonly v1Checks: Record<string, unknown> | null;
}

export async function insertLink(tx: Tx, orgId: string, kind: string, v1Path: string, facts: LinkFacts): Promise<{ id: string }> {
  const [row] = await tx.insert(v1ReplayLinks).values({ orgId, kind, v1Path, ...facts }).returning({ id: v1ReplayLinks.id });
  return row!;
}

/** A refused record judged again (landed this time, or refused for a new reason): the row is rewritten whole, in place. */
export async function rewriteLink(tx: Tx, orgId: string, linkId: string, facts: LinkFacts): Promise<void> {
  const { id: _keep, ...rest } = facts;
  void _keep;
  await tx
    .update(v1ReplayLinks)
    .set({ ...rest, createdAt: sql`now()` })
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId)));
}

/** Flags a landed link `changed in v1` (reason set) or clears the flag (reason null): the v2 document and the stored hash are left alone. */
export async function setLinkReason(tx: Tx, orgId: string, linkId: string, reason: string | null): Promise<void> {
  await tx
    .update(v1ReplayLinks)
    .set({ reason })
    .where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId), eq(v1ReplayLinks.state, 'landed')));
}

export async function deleteLink(tx: Tx, orgId: string, linkId: string): Promise<void> {
  await tx.delete(v1ReplayLinks).where(and(eq(v1ReplayLinks.orgId, orgId), eq(v1ReplayLinks.id, linkId)));
}

export interface ListLinksInput {
  readonly kinds?: readonly string[];
  readonly storeIds?: readonly string[];
  readonly from?: string;
  readonly to?: string;
}

export async function listLinks(tx: Tx, orgId: string, input: ListLinksInput = {}): Promise<V1ReplayLinkRow[]> {
  const where = [eq(v1ReplayLinks.orgId, orgId)];
  if (input.kinds && input.kinds.length > 0) where.push(inArray(v1ReplayLinks.kind, [...input.kinds]));
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(v1ReplayLinks.storeId, [...input.storeIds]));
  if (input.from) where.push(gte(v1ReplayLinks.businessDate, input.from));
  if (input.to) where.push(lte(v1ReplayLinks.businessDate, input.to));
  return tx
    .select()
    .from(v1ReplayLinks)
    .where(and(...where))
    .orderBy(asc(v1ReplayLinks.businessDate), asc(v1ReplayLinks.v1Path));
}

/**
 * What the v2 side holds for the match: the live (not voided) sales days the replay made, per store and business date. A day someone edited after it landed
 * is counted at its CURRENT total, so an edit shows up as a difference.
 */
export async function salesDayTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string }[]> {
  const where = [
    eq(v1ReplayLinks.orgId, orgId),
    eq(v1ReplayLinks.kind, 'sales_day'),
    eq(v1ReplayLinks.state, 'landed'),
    sql`${salesDays.status} <> 'voided'`,
    gte(salesDays.businessDate, input.from),
    lte(salesDays.businessDate, input.to),
  ];
  if (input.storeIds && input.storeIds.length > 0) where.push(inArray(salesDays.storeId, [...input.storeIds]));
  const rows = await tx
    .select({
      storeId: salesDays.storeId,
      businessDate: salesDays.businessDate,
      count: sql<number>`count(*)::int`,
      amount: sql<string>`coalesce(sum(${salesDays.totalSales}), 0)::text`,
    })
    .from(v1ReplayLinks)
    .innerJoin(salesDays, and(eq(salesDays.id, v1ReplayLinks.v2Id), eq(salesDays.orgId, v1ReplayLinks.orgId)))
    .where(and(...where))
    .groupBy(salesDays.storeId, salesDays.businessDate)
    .orderBy(asc(salesDays.businessDate), asc(salesDays.storeId));
  return rows;
}

/**
 * T-726: what v2 holds for the `remittance` kind, per store and per V1 sales-day date (the link's business date, not the date the cash was handed over, so a handover on a later
 * date still lines up with the v1 day it settles): live (posted) remittances the replay made, the cash on their lines, and their variance (signed: negative short).
 */
export async function remittanceTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n,
           coalesce(sum((select coalesce(sum(rl.amount), 0) from remittance_lines rl where rl.remittance_id = r.id)), 0)::text as amount,
           coalesce(sum((select coalesce(sum(v.amount), 0) from remittance_variances v where v.remittance_id = r.id)), 0)::text as variance,
           coalesce(sum((select coalesce(sum(rl.amount), 0) from remittance_lines rl join money_accounts m on m.id = rl.from_money_account_id where rl.remittance_id = r.id and m.instrument = 'cash')), 0)::text as cash,
           coalesce(sum((select coalesce(sum(rl.amount), 0) from remittance_lines rl join money_accounts m on m.id = rl.from_money_account_id where rl.remittance_id = r.id and m.instrument <> 'cash')), 0)::text as online
    from v1_replay_links l
    join remittances r on r.id = l.v2_id and r.org_id = l.org_id and r.status = 'posted'
    where l.org_id = ${orgId} and l.kind = 'remittance' and l.state = 'landed' and l.v2_table = 'remittances'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    storeId: String(r['store_id']),
    businessDate: String(r['business_date']),
    count: Number(r['n']),
    amount: String(r['amount']),
    extra: { variance: String(r['variance']), cash: String(r['cash']), online: String(r['online']) },
  }));
}

/** T-777 WO-30: the money transfers the replay landed, per store and the date they landed on. */
export async function cashTransferTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n, coalesce(sum(t.amount_in), 0)::text as amount
    from v1_replay_links l
    join money_transfers t on t.id = l.v2_id and t.org_id = l.org_id and t.status = 'posted'
    where l.org_id = ${orgId} and l.kind = 'cash_transfer' and l.state = 'landed' and l.v2_table = 'money_transfers'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    storeId: String(r['store_id']),
    businessDate: String(r['business_date']),
    count: Number(r['n']),
    amount: String(r['amount']),
  }));
}

/** The store's "Last day on v1" (T-724: `pos_v1_store_links.v1_last_day`), or null when none is set or the store has no live link. */
export async function v1LastDayOfStore(tx: Tx, orgId: string, storeId: string): Promise<string | null> {
  const [row] = await tx
    .select({ day: posV1StoreLinks.v1LastDay })
    .from(posV1StoreLinks)
    .where(and(eq(posV1StoreLinks.orgId, orgId), eq(posV1StoreLinks.storeId, storeId), isNull(posV1StoreLinks.unlinkedAt)))
    .limit(1);
  return row?.day ?? null;
}

/** The org's stored replay actor person id (v1_replay_settings), or undefined before its first use. Never looked up by name. */
export async function getActorPersonId(tx: Tx, orgId: string): Promise<string | undefined> {
  const [row] = await tx.select({ id: v1ReplaySettings.actorPersonId }).from(v1ReplaySettings).where(eq(v1ReplaySettings.orgId, orgId)).limit(1);
  return row?.id;
}

/** Stores the actor for the org; false when a concurrent run stored one first (the caller re-reads). */
export async function insertActorIfAbsent(tx: Tx, orgId: string, personId: string): Promise<boolean> {
  const rows = await tx.insert(v1ReplaySettings).values({ orgId, actorPersonId: personId }).onConflictDoNothing().returning({ orgId: v1ReplaySettings.orgId });
  return rows.length > 0;
}

/** What makes a person unfit to be the replay actor: not an active person-kind row, or any way to sign in as it. */
export async function actorSignInFacts(
  tx: Tx,
  orgId: string,
  personId: string,
): Promise<{ usable: boolean; liveCredentials: number; liveSessions: number }> {
  const [p] = await tx
    .select({ kind: persons.kind, accountStatus: persons.accountStatus })
    .from(persons)
    .where(and(eq(persons.orgId, orgId), eq(persons.id, personId)))
    .limit(1);
  const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(personCredentials).where(and(eq(personCredentials.personId, personId), isNull(personCredentials.revokedAt)));
  const [s] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(sessions)
    .where(and(eq(sessions.personId, personId), isNull(sessions.endedAt), sql`${sessions.expiresAt} > now()`));
  return { usable: p?.kind === 'person' && p.accountStatus === 'active', liveCredentials: c?.n ?? 0, liveSessions: s?.n ?? 0 };
}

/**
 * T-732: what v2 holds for the `supplier_invoice` kind, per store and invoice date (the link's business date = the v1 receipt date): live (not voided) invoices the replay made, their
 * total, and `extra` counts (strings): how many are verified, still pending, and landed WITHOUT a proof photo (`receipt_file_id` null).
 */
export async function supplierInvoiceTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n,
           coalesce(sum(si.total_amount), 0)::text as amount,
           count(*) filter (where si.status = 'verified')::int as verified,
           count(*) filter (where si.status = 'pending')::int as pending,
           count(*) filter (where si.receipt_file_id is null)::int as no_photo
    from v1_replay_links l
    join supplier_invoices si on si.id = l.v2_id and si.org_id = l.org_id and si.status <> 'voided'
    where l.org_id = ${orgId} and l.kind = 'supplier_invoice' and l.state = 'landed' and l.v2_table = 'supplier_invoices'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({
    storeId: String(r['store_id']),
    businessDate: String(r['business_date']),
    count: Number(r['n']),
    amount: String(r['amount']),
    extra: { verified: String(r['verified']), pending: String(r['pending']), noPhoto: String(r['no_photo']) },
  }));
}

/** T-732 preflight: the fiscal periods that touch [from, to], oldest first, as plain dates and status. */
export async function periodsOverlapping(tx: Tx, orgId: string, from: string, to: string): Promise<{ startsOn: string; endsOn: string; status: string }[]> {
  const rows = await tx.execute(sql`
    select starts_on::text as starts_on, ends_on::text as ends_on, status::text as status
    from fiscal_periods
    where org_id = ${orgId} and starts_on <= ${to} and ends_on >= ${from}
    order by starts_on`);
  return (rows as unknown as Record<string, unknown>[]).map((r) => ({ startsOn: String(r['starts_on']), endsOn: String(r['ends_on']), status: String(r['status']) }));
}

/** T-732 S2: Ian's Verify-old-bills switch; false before the replay actor exists (no row). */
export async function getVerifyOldBills(tx: Tx, orgId: string): Promise<boolean> {
  const [row] = await tx.select({ on: v1ReplaySettings.verifyOldBills }).from(v1ReplaySettings).where(eq(v1ReplaySettings.orgId, orgId)).limit(1);
  return row?.on === true;
}

/** Sets the switch (the row exists once the replay actor does). Returns the value it replaced, or undefined when there is no row. */
export async function setVerifyOldBills(tx: Tx, orgId: string, on: boolean): Promise<boolean | undefined> {
  const before = await tx.select({ on: v1ReplaySettings.verifyOldBills }).from(v1ReplaySettings).where(eq(v1ReplaySettings.orgId, orgId)).limit(1);
  if (before.length === 0) return undefined;
  await tx.update(v1ReplaySettings).set({ verifyOldBills: on }).where(eq(v1ReplaySettings.orgId, orgId));
  return before[0]!.on;
}

/** The finished (succeeded) replay runs that touch [from, to]: the match calls a check "has run" when one covers its kind, store and day. */
export async function finishedRunsOverlapping(tx: Tx, orgId: string, from: string, to: string): Promise<{ kinds: string[]; storeIds: string[]; dateFrom: string; dateTo: string }[]> {
  const rows = await tx
    .select({ kinds: v1ReplayRuns.kinds, storeIds: v1ReplayRuns.storeIds, dateFrom: v1ReplayRuns.dateFrom, dateTo: v1ReplayRuns.dateTo })
    .from(v1ReplayRuns)
    .where(and(eq(v1ReplayRuns.orgId, orgId), eq(v1ReplayRuns.mode, 'replay'), eq(v1ReplayRuns.status, 'succeeded'), lte(v1ReplayRuns.dateFrom, to), gte(v1ReplayRuns.dateTo, from)));
  return rows.map((r) => ({ kinds: [...r.kinds], storeIds: [...r.storeIds], dateFrom: r.dateFrom, dateTo: r.dateTo }));
}

/**
 * T-732 S2, kind `expense`: per store and business date, the live (not voided) expenses the replay made: count, sum of total_amount, and `extra` figures in pesos for the match:
 * posted / draft counts, what left the CASHIER till in cash (posted only), online per v2 money account (`online.<id>`, posted only), credit and reimbursable, and the total per v2 group (`group.<G>`).
 */
export async function expenseTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const scope = sql`l.org_id = ${orgId} and l.kind = 'expense' and l.state = 'landed' and l.v2_table = 'expenses' and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}`;
  const totals = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n, coalesce(sum(e.total_amount), 0)::text as amount,
           count(*) filter (where e.status = 'posted')::int as posted, count(*) filter (where e.status = 'draft')::int as draft
    from v1_replay_links l
    join expenses e on e.id = l.v2_id and e.org_id = l.org_id and e.status <> 'voided'
    where ${scope}
    group by l.store_id, l.business_date`)) as unknown as Record<string, unknown>[];
  const methods = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, p.method as method, p.money_account_id::text as account, ma.custodian as custodian,
           coalesce(sum(p.amount), 0)::text as amount
    from v1_replay_links l
    join expenses e on e.id = l.v2_id and e.org_id = l.org_id and e.status = 'posted'
    join expense_payments p on p.expense_id = e.id
    left join money_accounts ma on ma.id = p.money_account_id
    where ${scope}
    group by l.store_id, l.business_date, p.method, p.money_account_id, ma.custodian`)) as unknown as Record<string, unknown>[];
  const groups = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, c."group" as grp, coalesce(sum(e.total_amount), 0)::text as amount
    from v1_replay_links l
    join expenses e on e.id = l.v2_id and e.org_id = l.org_id and e.status <> 'voided'
    join expense_categories c on c.id = e.category_id
    where ${scope}
    group by l.store_id, l.business_date, c."group"`)) as unknown as Record<string, unknown>[];
  const key = (r: Record<string, unknown>) => `${String(r['store_id'])}|${String(r['business_date'])}`;
  const out = new Map<string, { storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }>();
  for (const r of totals) {
    out.set(key(r), { storeId: String(r['store_id']), businessDate: String(r['business_date']), count: Number(r['n']), amount: String(r['amount']), extra: { posted: String(r['posted']), draft: String(r['draft']) } });
  }
  const add = (map: Record<string, string>, k: string, v: string) => {
    map[k] = ((Math.round(Number(map[k] ?? '0') * 100) + Math.round(Number(v) * 100)) / 100).toFixed(2);
  };
  for (const r of methods) {
    const o = out.get(key(r));
    if (!o) continue;
    const method = String(r['method']);
    const amount = String(r['amount']);
    if (method === 'cash' && r['custodian'] === 'cashier') add(o.extra, 'cashierCash', amount);
    if (method === 'online') add(o.extra, 'online', amount);
    if (method === 'online' && r['account']) add(o.extra, `online.${String(r['account'])}`, amount);
    if (method === 'credit') add(o.extra, 'credit', amount);
    if (method === 'reimbursable') add(o.extra, 'reimbursable', amount);
  }
  for (const r of groups) {
    const o = out.get(key(r));
    if (o) o.extra[`group.${String(r['grp'])}`] = String(r['amount']);
  }
  return [...out.values()].sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeId.localeCompare(b.storeId));
}

/** The expense category named `category` (normalised as the unique index is) with its group, or undefined. */
export async function expenseCategoryByName(tx: Tx, orgId: string, category: string): Promise<{ id: string; group: string; category: string } | undefined> {
  const rows = (await tx.execute(sql`select id::text as id, "group" as grp, category from expense_categories where org_id = ${orgId} and lower(trim(category)) = lower(trim(${category})) limit 1`)) as unknown as Record<string, unknown>[];
  const r = rows[0];
  return r ? { id: String(r['id']), group: String(r['grp']), category: String(r['category']) } : undefined;
}

/** `online.<money account id>` pesos per `store|date` cell, from rows of (store_id, business_date, account, amount). */
function onlineByCell(rows: Record<string, unknown>[]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const r of rows) {
    const key = `${String(r['store_id'])}|${String(r['business_date'])}`;
    out.set(key, { ...out.get(key), [`online.${String(r['account'])}`]: String(r['amount']) });
  }
  return out;
}

/**
 * T-732 S3, kind `supplier_payment`: per store and business date, the live (not voided) AP payments the replay made: count, sum of amount, and `extra` pesos for the match:
 * `allocated` (sum of allocations), `unallocated` (amount - allocated), `cashFromCashier` (paid from a CASH account held by the cashier: what the sales day's `less.apPaymentsCashier` is checked against).
 */
export async function apPaymentTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n,
           coalesce(sum(p.amount), 0)::text as amount,
           coalesce(sum((select coalesce(sum(a.amount_applied), 0) from ap_payment_allocations a where a.ap_payment_id = p.id)), 0)::text as allocated,
           coalesce(sum(p.amount) filter (where ma.instrument = 'cash' and ma.custodian = 'cashier'), 0)::text as cashier
    from v1_replay_links l
    join ap_payments p on p.id = l.v2_id and p.org_id = l.org_id and p.status <> 'voided'
    left join money_accounts ma on ma.id = p.money_account_id
    where l.org_id = ${orgId} and l.kind = 'supplier_payment' and l.state = 'landed' and l.v2_table = 'ap_payments'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`)) as unknown as Record<string, unknown>[];
  const online = onlineByCell((await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, ma.id::text as account, sum(p.amount)::text as amount
    from v1_replay_links l
    join ap_payments p on p.id = l.v2_id and p.org_id = l.org_id and p.status <> 'voided'
    join money_accounts ma on ma.id = p.money_account_id and ma.instrument <> 'cash'
    where l.org_id = ${orgId} and l.kind = 'supplier_payment' and l.state = 'landed' and l.v2_table = 'ap_payments'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date, ma.id`)) as unknown as Record<string, unknown>[]);
  const cents = (v: unknown) => Math.round(Number(v) * 100);
  return rows.map((r) => ({
    storeId: String(r['store_id']),
    businessDate: String(r['business_date']),
    count: Number(r['n']),
    amount: String(r['amount']),
    extra: {
      allocated: String(r['allocated']),
      unallocated: ((cents(r['amount']) - cents(r['allocated'])) / 100).toFixed(2),
      cashFromCashier: String(r['cashier']),
      ...online.get(`${String(r['store_id'])}|${String(r['business_date'])}`),
    },
  }));
}

/**
 * T-777 S7: what v2 holds for the `advance` kind: live salary advances and live staff charges the replay made, per store and v1 date. `cashFromCashier` = the advances
 * that left the cashier till.
 */
export async function advanceTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n,
           coalesce(sum(x.amount), 0)::text as amount, coalesce(sum(x.cashier), 0)::text as cashier
    from v1_replay_links l
    join lateral (
      select a.amount, case when ma.instrument = 'cash' and ma.custodian = 'cashier' then a.amount else 0 end as cashier
      from salary_advances a join money_accounts ma on ma.id = a.money_account_id
      where l.v2_table = 'salary_advances' and a.id = l.v2_id and a.org_id = l.org_id and a.status = 'paid'
      union all
      select sum(jl.debit), 0 from journal_lines jl join accounts ac on ac.id = jl.account_id
      where l.v2_table = 'journal_entries' and jl.entry_id = l.v2_id and ac.code = '1230' and ${entryLive(sql`l.v2_id`)}
      having count(*) > 0
    ) x on true
    where l.org_id = ${orgId} and l.kind = 'advance' and l.state = 'landed'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`)) as unknown as Record<string, unknown>[];
  const online = onlineByCell((await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, ma.id::text as account, sum(a.amount)::text as amount
    from v1_replay_links l
    join salary_advances a on a.id = l.v2_id and a.org_id = l.org_id and a.status = 'paid'
    join money_accounts ma on ma.id = a.money_account_id and ma.instrument <> 'cash'
    where l.org_id = ${orgId} and l.kind = 'advance' and l.state = 'landed' and l.v2_table = 'salary_advances'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date, ma.id`)) as unknown as Record<string, unknown>[]);
  return rows.map((r) => ({
    storeId: String(r['store_id']),
    businessDate: String(r['business_date']),
    count: Number(r['n']),
    amount: String(r['amount']),
    extra: { cashFromCashier: String(r['cashier']), ...online.get(`${String(r['store_id'])}|${String(r['business_date'])}`) },
  }));
}

/** T-777 S7: what v2 holds for the `advance_repayment` kind: the 1230 credit of each live repayment entry the replay posted, per store and v1 date. */
export async function advanceRepaymentTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const rows = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, count(*)::int as n, coalesce(sum(x.amount), 0)::text as amount
    from v1_replay_links l
    join lateral (
      select sum(jl.credit) as amount from journal_lines jl join accounts ac on ac.id = jl.account_id
      where jl.entry_id = l.v2_id and ac.code = '1230' and ${entryLive(sql`l.v2_id`)}
      having count(*) > 0
    ) x on true
    where l.org_id = ${orgId} and l.kind = 'advance_repayment' and l.state = 'landed' and l.v2_table = 'journal_entries'
      and l.business_date >= ${input.from} and l.business_date <= ${input.to} ${stores}
    group by l.store_id, l.business_date
    order by l.business_date, l.store_id`)) as unknown as Record<string, unknown>[];
  return rows.map((r) => ({ storeId: String(r['store_id']), businessDate: String(r['business_date']), count: Number(r['n']), amount: String(r['amount']) }));
}

/** T-777 S7: what each person owes on 1230 at one store up to a day (ledger, every non-draft entry). */
export async function staffBalancesAtStore(tx: Tx, orgId: string, storeId: string, on: string): Promise<{ personId: string; name: string; balance: string }[]> {
  return (await tx.execute(sql`
    select jl.party_id::text as "personId", p.display_name as name, sum(jl.debit - jl.credit)::text as balance
    from journal_lines jl
    join journal_entries e on e.id = jl.entry_id
    join accounts a on a.id = jl.account_id
    join persons p on p.org_id = e.org_id and p.id::text = jl.party_id::text
    where e.org_id = ${orgId} and e.status <> 'draft' and e.entry_date <= ${on} and a.code = '1230' and jl.party_type = 'employee' and jl.store_id = ${storeId}
    group by jl.party_id, p.display_name`)) as unknown as { personId: string; name: string; balance: string }[];
}

/** T-777 S7 wipe guard: the facts of a journal entry the replay made on 1230 (a staff charge or a repayment). Undefined when the org has no such entry. */
export async function staffEntryFacts(
  tx: Tx,
  orgId: string,
  entryId: string,
): Promise<{ status: string; sourceType: string; postedBy: string | null; periodStatus: string; personId: string | null; charged: string } | undefined> {
  const rows = (await tx.execute(sql`
    select e.status, e.source_type as "sourceType", e.posted_by as "postedBy", p.status as "periodStatus",
           (array_agg(jl.party_id) filter (where a.code = '1230' and jl.party_type = 'employee'))[1] as "personId",
           coalesce(sum(jl.debit - jl.credit) filter (where a.code = '1230' and jl.party_type = 'employee'), 0)::text as charged
    from journal_entries e
    join fiscal_periods p on p.id = e.period_id
    join journal_lines jl on jl.entry_id = e.id
    join accounts a on a.id = jl.account_id
    where e.org_id = ${orgId} and e.id = ${entryId}
    group by e.id, p.status`)) as unknown as { status: string; sourceType: string; postedBy: string | null; periodStatus: string; personId: string | null; charged: string }[];
  return rows[0];
}

/** T-732 S3 wipe guard: has anyone other than `actorPersonId` written an audit row about this payment? (A person who acted on it has made it theirs.) */
export async function paymentTouchedByOthers(tx: Tx, orgId: string, paymentId: string, actorPersonId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from audit_log where org_id = ${orgId} and entity_id = ${paymentId}::uuid and actor_person_id is distinct from ${actorPersonId}::uuid limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/** T-732 S3 wipe guard: does the payment allocate to an expense a person (not `actorPersonId`) created or approved? Such an expense is theirs, so the payment that settled it is left alone. */
export async function paymentAllocationsTouchedByOthers(tx: Tx, orgId: string, paymentId: string, actorPersonId: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from ap_payment_allocations a join expenses e on e.id = a.expense_id
    where a.ap_payment_id = ${paymentId}::uuid and e.org_id = ${orgId}
      and (e.created_by is distinct from ${actorPersonId}::uuid or (e.approved_by is not null and e.approved_by is distinct from ${actorPersonId}::uuid)) limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/**
 * T-777 S6, kind `cash_request`: per store and release day, the live requests the replay made and the money released; `releasedFromCashier` leaves out envelope releases, as v1's
 * sales day does; `returnedToCashier` is counted on the day of the RETURN (a day with only a return gives a count of 0); `left.<request>` = what a request v1 calls closed still holds.
 */
export async function cashRequestTotalsOfLinks(
  tx: Tx,
  orgId: string,
  input: { readonly storeIds?: readonly string[]; readonly from: string; readonly to: string },
): Promise<{ storeId: string; businessDate: string; count: number; amount: string; extra: Record<string, string> }[]> {
  const stores = input.storeIds && input.storeIds.length > 0 ? sql`and l.store_id in (${sql.join(input.storeIds.map((s) => sql`${s}::uuid`), sql`, `)})` : sql``;
  const scope = sql`l.org_id = ${orgId} and l.kind = 'cash_request' and l.state = 'landed' and l.v2_table = 'cash_requests' ${stores}`;
  const released = (await tx.execute(sql`
    select l.store_id::text as store_id, l.business_date::text as business_date, r.id::text as request_id, r.approved_amount::text as amount,
           case when ma.instrument <> 'cash' then ma.id::text end as online_account,
           (ma.instrument = 'cash' and ma.custodian = 'cashier' and l.v1_checks->>'envelope' is null) as from_till,
           l.v1_checks->>'v1Status' as v1_status,
           (select coalesce(sum(jl.debit - jl.credit), 0) from journal_lines jl join journal_entries je on je.id = jl.entry_id join accounts a on a.id = jl.account_id
             where je.org_id = r.org_id and je.status <> 'draft' and a.code = '1120' and jl.party_type = 'cash_request' and jl.party_id = r.id::text)::text as held
    from v1_replay_links l
    join cash_requests r on r.id = l.v2_id and r.org_id = l.org_id and r.status <> 'cancelled'
    join money_accounts ma on ma.id = r.released_from_money_account_id
    where ${scope} and l.business_date >= ${input.from} and l.business_date <= ${input.to}
    order by l.business_date, l.store_id, r.id`)) as unknown as Record<string, unknown>[];
  const returns = (await tx.execute(sql`
    select l.store_id::text as store_id, je.entry_date::text as business_date, coalesce(sum(jl.debit), 0)::text as amount
    from v1_replay_links l
    join journal_entries je on je.org_id = l.org_id and je.source_type = 'cash_request_return' and je.source_id = l.v2_id::text and ${entryLive(sql`je.id`)}
    join journal_lines jl on jl.entry_id = je.id
    join accounts a on a.id = jl.account_id and a.code = '1110'
    where ${scope} and je.entry_date >= ${input.from} and je.entry_date <= ${input.to}
    group by l.store_id, je.entry_date`)) as unknown as Record<string, unknown>[];

  const out = new Map<string, { storeId: string; businessDate: string; count: number; amount: number; till: number; back: number; left: Record<string, string>; online: Record<string, number> }>();
  const cellOf = (r: Record<string, unknown>) => {
    const key = `${String(r['store_id'])}|${String(r['business_date'])}`;
    let c = out.get(key);
    if (!c) out.set(key, (c = { storeId: String(r['store_id']), businessDate: String(r['business_date']), count: 0, amount: 0, till: 0, back: 0, left: {}, online: {} }));
    return c;
  };
  const cents = (v: unknown) => Math.round(Number(v) * 100);
  const pesos = (c: number) => (c / 100).toFixed(2);
  for (const r of released) {
    const c = cellOf(r);
    c.count += 1;
    c.amount += cents(r['amount']);
    if (r['from_till']) c.till += cents(r['amount']);
    if (r['online_account']) {
      const k = `online.${String(r['online_account'])}`;
      c.online[k] = (c.online[k] ?? 0) + cents(r['amount']);
    }
    if (r['v1_status'] === 'closed' && cents(r['held']) > 0) c.left[`left.${String(r['request_id'])}`] = pesos(cents(r['held']));
  }
  for (const r of returns) cellOf(r).back += cents(r['amount']);
  return [...out.values()]
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a.storeId.localeCompare(b.storeId))
    .map((c) => ({ storeId: c.storeId, businessDate: c.businessDate, count: c.count, amount: pesos(c.amount), extra: { releasedFromCashier: pesos(c.till), returnedToCashier: pesos(c.back), ...Object.fromEntries(Object.entries(c.online).map(([k, v]) => [k, pesos(v)])), ...c.left } }));
}

/** T-777 S6: the float's own postings (release, return, shortage and their reversals), for the wipe. */
export async function cashRequestEntries(
  tx: Tx,
  orgId: string,
  requestId: string,
): Promise<{ id: string; sourceType: string; status: string; postedBy: string | null; reversal: boolean; periodStatus: string }[]> {
  const rows = (await tx.execute(sql`
    select e.id::text as id, e.source_type as "sourceType", e.status::text as status, e.posted_by::text as "postedBy", (e.reversal_of_entry_id is not null) as reversal, p.status::text as "periodStatus"
    from journal_entries e
    join fiscal_periods p on p.id = e.period_id
    where e.org_id = ${orgId} and e.source_id = ${requestId} and e.source_type in ('cash_request_release', 'cash_request_return', 'cash_request_shortage') and e.status <> 'draft'
    order by e.entry_date, e.id`)) as unknown as { id: string; sourceType: string; status: string; postedBy: string | null; reversal: boolean; periodStatus: string }[];
  return [...rows];
}

/** T-777 S6: expenses (draft or posted) and supplier payments not voided that still name a cash request. */
export async function liveSpendsOfCashRequest(tx: Tx, orgId: string, requestId: string): Promise<number> {
  const rows = (await tx.execute(sql`
    select (select count(*) from expense_payments p join expenses e on e.id = p.expense_id where e.org_id = ${orgId} and e.status <> 'voided' and p.cash_request_id = ${requestId})
         + (select count(*) from ap_payments where org_id = ${orgId} and status <> 'voided' and cash_request_id = ${requestId}) as n`)) as unknown as { n: string | number }[];
  return Number(rows[0]?.n ?? 0);
}
