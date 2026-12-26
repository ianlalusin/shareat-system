/**
 * The only place SQL is written for salary advances, their store policy and the amount typed on a pay run. T-678 (migration 0311).
 * Domain: packages/domain/src/salary-advance/index.ts. Spec: C:\shareat\678-spec.md R1-R7.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../client';
import type { Money } from '@shareat/core/money';
import { entryLive } from './deduction-agreements';
import { payrollAdvanceDeductions, salaryAdvancePolicies, salaryAdvances, type SalaryAdvanceStatus } from '../../schema/salary-advances';

export interface AdvanceRow {
  id: string;
  orgId: string;
  storeId: string;
  personId: string;
  amount: string;
  reason: string;
  moneyAccountId: string;
  requestId: string;
  journalEntryId: string;
  overrideReason: string | null;
  recordedBy: string;
  recordedAt: Date;
  status: SalaryAdvanceStatus;
  voidedAt: Date | null;
  voidedBy: string | null;
  voidReason: string | null;
  voidEntryId: string | null;
}

const COLUMNS = sql`
  a.id, a.org_id as "orgId", a.store_id as "storeId", a.person_id as "personId", a.amount::text as amount, a.reason,
  a.money_account_id as "moneyAccountId", a.request_id as "requestId", a.journal_entry_id as "journalEntryId",
  a.override_reason as "overrideReason", a.recorded_by as "recordedBy", a.recorded_at as "recordedAt", a.status,
  a.voided_at as "voidedAt", a.voided_by as "voidedBy", a.void_reason as "voidReason", a.void_entry_id as "voidEntryId"
`;

export async function insertAdvance(
  tx: Tx,
  input: {
    orgId: string;
    storeId: string;
    personId: string;
    amount: Money;
    reason: string;
    moneyAccountId: string;
    requestId: string;
    journalEntryId: string;
    overrideReason: string | null;
    recordedBy: string;
  },
): Promise<{ id: string }> {
  const [row] = await tx.insert(salaryAdvances).values(input).returning({ id: salaryAdvances.id });
  return row!;
}

export async function findByRequest(tx: Tx, orgId: string, requestId: string): Promise<AdvanceRow | null> {
  const rows = (await tx.execute(sql`select ${COLUMNS} from salary_advances a where a.org_id = ${orgId} and a.request_id = ${requestId}`)) as unknown as AdvanceRow[];
  return rows[0] ?? null;
}

/** The advance row, NOT locked (a right is judged on its store before anything is locked). */
export async function getById(tx: Tx, orgId: string, id: string): Promise<AdvanceRow | null> {
  const rows = (await tx.execute(sql`select ${COLUMNS} from salary_advances a where a.org_id = ${orgId} and a.id = ${id}`)) as unknown as AdvanceRow[];
  return rows[0] ?? null;
}

/** The advance row, locked for the rest of the transaction (a void and a payroll recovery of one advance run one after the other). */
export async function lockById(tx: Tx, orgId: string, id: string): Promise<AdvanceRow | null> {
  const rows = (await tx.execute(sql`select ${COLUMNS} from salary_advances a where a.org_id = ${orgId} and a.id = ${id} for update`)) as unknown as AdvanceRow[];
  return rows[0] ?? null;
}

/** A person's advances, newest first. */
export async function listForPerson(tx: Tx, orgId: string, personId: string): Promise<AdvanceRow[]> {
  return (await tx.execute(
    sql`select ${COLUMNS} from salary_advances a where a.org_id = ${orgId} and a.person_id = ${personId} order by a.recorded_at desc, a.id desc`,
  )) as unknown as AdvanceRow[];
}

/** Advances recorded at a store, newest first (the store's own list; `limit` rows). */
export async function listForStore(tx: Tx, orgId: string, storeId: string, limit: number): Promise<(AdvanceRow & { personName: string; recordedByName: string; entryDate: string })[]> {
  return (await tx.execute(
    sql`select ${COLUMNS}, p.display_name as "personName", r.display_name as "recordedByName",
               (select je.entry_date::text from journal_entries je where je.org_id = a.org_id and je.id = a.journal_entry_id) as "entryDate"
        from salary_advances a
        join persons p on p.org_id = a.org_id and p.id = a.person_id
        join persons r on r.org_id = a.org_id and r.id = a.recorded_by
        where a.org_id = ${orgId} and a.store_id = ${storeId}
        order by a.recorded_at desc, a.id desc limit ${limit}`,
  )) as unknown as (AdvanceRow & { personName: string; recordedByName: string; entryDate: string })[];
}

export async function markVoided(tx: Tx, orgId: string, id: string, by: { voidedBy: string; reason: string; voidEntryId: string }): Promise<boolean> {
  const rows = await tx
    .update(salaryAdvances)
    .set({ status: 'voided', voidedAt: sql`now()`, voidedBy: by.voidedBy, voidReason: by.reason, voidEntryId: by.voidEntryId })
    .where(and(eq(salaryAdvances.orgId, orgId), eq(salaryAdvances.id, id), eq(salaryAdvances.status, 'paid')))
    .returning({ id: salaryAdvances.id });
  return rows.length === 1;
}

/** True when ANY live recovery (payroll or cash) has been spent against the agreement whose source entry is `entryId` (R4: no void after that). */
export async function hasLiveRecovery(tx: Tx, orgId: string, entryId: string): Promise<boolean> {
  const rows = (await tx.execute(
    sql`select exists (
          select 1 from staff_deduction_agreements d
          join staff_deduction_recoveries r on r.org_id = d.org_id and r.agreement_id = d.id
          where d.org_id = ${orgId} and d.source_entry_id = ${entryId} and ${entryLive(sql`r.journal_entry_id`)}
        ) as found`,
  )) as unknown as { found: boolean }[];
  return rows[0]?.found === true;
}

/** What is still owed on one advance's agreement: amount less the live recoveries (agreement status 'completed' = repaid). */
export async function agreementStateOfEntries(
  tx: Tx,
  orgId: string,
  entryIds: string[],
): Promise<Map<string, { status: string; amount: string; recovered: string }>> {
  const out = new Map<string, { status: string; amount: string; recovered: string }>();
  if (entryIds.length === 0) return out;
  const rows = (await tx.execute(
    sql`select d.source_entry_id as "entryId", d.status, d.amount::text as amount,
               coalesce((select sum(r.amount) from staff_deduction_recoveries r
                         where r.org_id = d.org_id and r.agreement_id = d.id and ${entryLive(sql`r.journal_entry_id`)}), 0)::text as recovered
        from staff_deduction_agreements d
        where d.org_id = ${orgId} and d.source_type = 'salary_advance' and d.source_entry_id in (${sql.join(entryIds.map((e) => sql`${e}`), sql`, `)})`,
  )) as unknown as { entryId: string; status: string; amount: string; recovered: string }[];
  for (const r of rows) out.set(r.entryId, { status: r.status, amount: r.amount, recovered: r.recovered });
  return out;
}

export interface HistoryLine {
  entryId: string;
  entryDate: string;
  sourceType: string;
  debit: string;
  credit: string;
  memo: string | null;
  recordedAt: Date;
  /** the store the 1230 line was posted at (null on an old line with none) */
  storeId: string | null;
}

/** Every posting on 1230 for the person that this feature owns or touches: the advance and its void, cash repayments, and payroll recoveries (and a voided run's give-back). Newest first. */
export async function historyLines(tx: Tx, orgId: string, personId: string): Promise<HistoryLine[]> {
  return (await tx.execute(
    sql`select je.id as "entryId", je.entry_date::text as "entryDate", je.source_type as "sourceType",
               sum(jl.debit)::text as debit, sum(jl.credit)::text as credit, max(je.memo) as memo, max(je.created_at) as "recordedAt", min(jl.store_id::text) as "storeId"
        from journal_entries je
        join journal_lines jl on jl.entry_id = je.id
        join accounts ac on ac.id = jl.account_id
        where je.org_id = ${orgId} and je.status <> 'draft' and ac.code = '1230' and jl.party_type = 'employee' and jl.party_id = ${personId}
          and je.source_type in ('salary_advance', 'salary_advance_repayment', 'payrollpayslip')
        group by je.id
        order by je.entry_date desc, max(je.created_at) desc, je.id desc`,
  )) as unknown as HistoryLine[];
}

/** True when the person has an open employment at the store (an advance is for a colleague of the store). With `asOf`, one that ended on or after that day counts too. */
export async function hasOpenEmployment(tx: Tx, orgId: string, personId: string, storeId: string, asOf?: string): Promise<boolean> {
  const open = asOf ? sql`(e.ended_on is null or e.ended_on >= ${asOf})` : sql`e.ended_on is null`;
  const rows = (await tx.execute(
    sql`select exists (select 1 from employments e where e.org_id = ${orgId} and e.person_id = ${personId} and e.store_id = ${storeId} and ${open}) as found`,
  )) as unknown as { found: boolean }[];
  return rows[0]?.found === true;
}

/** Staff of the store with an open employment, for the form's person picker. */
export async function staffOfStore(tx: Tx, orgId: string, storeId: string): Promise<{ personId: string; name: string }[]> {
  return (await tx.execute(
    sql`select distinct p.id as "personId", p.display_name as name
        from employments e join persons p on p.org_id = e.org_id and p.id = e.person_id
        where e.org_id = ${orgId} and e.store_id = ${storeId} and e.ended_on is null
        order by p.display_name`,
  )) as unknown as { personId: string; name: string }[];
}

// ---- store policy --------------------------------------------------------------------------------------------------

export interface PolicyRow {
  id: string;
  maxPerAdvance: string | null;
  maxOwed: string | null;
  allowedWeekdays: number[] | null;
}

export async function getPolicy(tx: Tx, orgId: string, storeId: string): Promise<PolicyRow | null> {
  const rows = (await tx.execute(
    sql`select id, max_per_advance::text as "maxPerAdvance", max_owed::text as "maxOwed", allowed_weekdays as "allowedWeekdays"
        from salary_advance_policies where org_id = ${orgId} and store_id = ${storeId}`,
  )) as unknown as PolicyRow[];
  return rows[0] ?? null;
}

export async function upsertPolicy(
  tx: Tx,
  input: { orgId: string; storeId: string; maxPerAdvance: Money | null; maxOwed: Money | null; allowedWeekdays: number[] | null; updatedBy: string },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(salaryAdvancePolicies)
    .values(input)
    .onConflictDoUpdate({
      target: [salaryAdvancePolicies.orgId, salaryAdvancePolicies.storeId],
      set: { maxPerAdvance: input.maxPerAdvance, maxOwed: input.maxOwed, allowedWeekdays: input.allowedWeekdays, updatedBy: input.updatedBy, updatedAt: sql`now()` },
    })
    .returning({ id: salaryAdvancePolicies.id });
  return row!;
}

// ---- the amount typed on a pay run (R7) ----------------------------------------------------------------------------

export async function insertRunDeduction(
  tx: Tx,
  input: { orgId: string; runId: string; personId: string; amount: Money; suggested: Money; setBy: string },
): Promise<{ id: string }> {
  const [row] = await tx.insert(payrollAdvanceDeductions).values(input).returning({ id: payrollAdvanceDeductions.id });
  return row!;
}
/** Display names for a list of people. */
export async function personNames(tx: Tx, orgId: string, personIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return out;
  const rows = (await tx.execute(
    sql`select id, display_name as name from persons where org_id = ${orgId} and id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`,
  )) as unknown as { id: string; name: string }[];
  for (const r of rows) out.set(r.id, r.name);
  return out;
}
