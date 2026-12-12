/**
 * The only place SQL is written for the loan-dock statement (T-705, migration 0317). A statement is append-style: inserted once, and the only
 * thing that ever changes is `reversal_entry_id` (the reversal). Money columns are never updated.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { money, type Money } from '@shareat/core/money';
import type { Tx } from '../client';
import { settlementLoanStatements } from '../../schema/settlement-loan-statements';

export interface LoanStatementRow {
  id: string;
  loanId: string;
  payingStoreId: string;
  payingStoreName: string;
  settlementDate: string;
  amount: Money;
  reason: string;
  journalEntryId: string;
  reversalEntryId: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
}

interface Raw {
  id: string; loan_id: string; paying_store_id: string; paying_store_name: string; settlement_date: string; amount: string; reason: string;
  journal_entry_id: string; reversal_entry_id: string | null; created_by: string; created_by_name: string | null; created_at: Date;
}

const SELECT = sql`
  select s.id::text as id, s.loan_id::text as loan_id, s.paying_store_id::text as paying_store_id, st.name as paying_store_name,
         s.settlement_date::text as settlement_date, s.amount::text as amount, s.reason,
         s.journal_entry_id::text as journal_entry_id, s.reversal_entry_id::text as reversal_entry_id,
         s.created_by::text as created_by, p.display_name as created_by_name, s.created_at
    from settlement_loan_statements s
    join stores st on st.org_id = s.org_id and st.id = s.paying_store_id
    left join persons p on p.org_id = s.org_id and p.id = s.created_by`;

const toRow = (r: Raw): LoanStatementRow => ({
  id: r.id, loanId: r.loan_id, payingStoreId: r.paying_store_id, payingStoreName: r.paying_store_name, settlementDate: r.settlement_date, amount: money(r.amount),
  reason: r.reason, journalEntryId: r.journal_entry_id, reversalEntryId: r.reversal_entry_id, createdBy: r.created_by, createdByName: r.created_by_name, createdAt: r.created_at,
});

export async function insert(
  tx: Tx,
  orgId: string,
  row: { id: string; loanId: string; payingStoreId: string; settlementDate: string; amount: Money; reason: string; journalEntryId: string; createdBy: string },
): Promise<string> {
  await tx.insert(settlementLoanStatements).values({ ...row, orgId });
  return row.id;
}

export async function getById(tx: Tx, orgId: string, id: string, opts: { forUpdate?: boolean } = {}): Promise<LoanStatementRow | undefined> {
  const rows = (await tx.execute(sql`${SELECT} where s.org_id = ${orgId} and s.id = ${id} ${opts.forUpdate ? sql`for update of s` : sql``}`)) as unknown as Raw[];
  return rows[0] ? toRow(rows[0]) : undefined;
}

/** Every UNREVERSED statement dated on or before `throughDate`: what the loan check adds to the files, per loan and date. */
export async function liveThrough(tx: Tx, orgId: string, throughDate: string): Promise<LoanStatementRow[]> {
  const rows = (await tx.execute(sql`${SELECT} where s.org_id = ${orgId} and s.reversal_entry_id is null and s.settlement_date <= ${throughDate} order by s.settlement_date, s.created_at, s.id`)) as unknown as Raw[];
  return rows.map(toRow);
}

/** The unreversed statements of one date (the day screen's recorded rows). */
export async function liveOnDate(tx: Tx, orgId: string, settlementDate: string): Promise<LoanStatementRow[]> {
  const rows = (await tx.execute(sql`${SELECT} where s.org_id = ${orgId} and s.reversal_entry_id is null and s.settlement_date = ${settlementDate} order by s.created_at, s.id`)) as unknown as Raw[];
  return rows.map(toRow);
}

/** Stamps the reversal. Only an unreversed statement moves; false = it was reversed already. */
export async function markReversed(tx: Tx, orgId: string, id: string, reversalEntryId: string): Promise<boolean> {
  const rows = await tx
    .update(settlementLoanStatements)
    .set({ reversalEntryId })
    .where(and(eq(settlementLoanStatements.orgId, orgId), eq(settlementLoanStatements.id, id), isNull(settlementLoanStatements.reversalEntryId)))
    .returning({ id: settlementLoanStatements.id });
  return rows.length === 1;
}

/** A store's active Grab channel (the party of the 1220 line the statement posts at that store), or null when it has none. */
export async function grabChannelOfStore(tx: Tx, orgId: string, storeId: string): Promise<{ id: string; name: string } | null> {
  const rows = (await tx.execute(sql`
    select id::text as id, name from sales_channels where org_id = ${orgId} and store_id = ${storeId} and platform = 'grab' and is_active order by created_at, id limit 1
  `)) as unknown as { id: string; name: string }[];
  return rows[0] ?? null;
}

/** Does the store hold a CURRENT Grab day line for the date, or an active deduction row on one? (R2 c: "its payout file for this day is loaded".) */
export async function storeHasGrabFileForDate(tx: Tx, orgId: string, storeId: string, salesDate: string): Promise<boolean> {
  const rows = (await tx.execute(sql`
    select 1 from settlement_day_lines l
     where l.org_id = ${orgId} and l.store_id = ${storeId} and l.sales_date = ${salesDate} and l.is_current and l.platform = 'grab' limit 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}

/** BOOKED current Grab days of ANY store of the org on this date that dock a loan: the loan check is company-wide, so every one of them leaned on the statement. */
export async function bookedLoanDaysOn(tx: Tx, orgId: string, salesDate: string): Promise<{ lineId: string; storeId: string; storeName: string }[]> {
  const rows = (await tx.execute(sql`
    select l.id::text as line_id, l.store_id::text as store_id, st.name as store_name
      from settlement_day_lines l join stores st on st.org_id = l.org_id and st.id = l.store_id
     where l.org_id = ${orgId} and l.sales_date = ${salesDate} and l.is_current and l.platform = 'grab'
       and l.review_state = 'booked' and l.loan_deduction > 0
     order by st.name, l.id
  `)) as unknown as { line_id: string; store_id: string; store_name: string }[];
  return rows.map((r) => ({ lineId: r.line_id, storeId: r.store_id, storeName: r.store_name }));
}
