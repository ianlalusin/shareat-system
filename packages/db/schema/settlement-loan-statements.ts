/**
 * T-705 (migration 0317) - the loan-dock statement: a loan that belongs to one store was partly docked from ANOTHER store's platform payout.
 *
 * Grab takes the daily instalment of a Lipa loan partly from Lipa's payout and partly from Malvar's. Malvar has no settlement file yet, so the loan
 * check for the day says "the files take less than the loans expect". An administrator records a STATEMENT: this much of the loan's payment on this
 * date was taken from that store's payout. The amount is never typed; the system sets it to expected minus files (domain `recordLoanDockStatement`).
 * One journal entry posts when it is recorded (`channel_settlement.loan_docked_from_store_not_live`), and reversing the statement posts the exact
 * opposite and stamps `reversal_entry_id`.
 *
 * Append-style: a statement is never edited or deleted. The app role has SELECT + INSERT, and UPDATE on `reversal_entry_id` only.
 *
 * NOTE: hand-added in migration 0317 - ENABLE + FORCE RLS and the policy `settlement_loan_statements_org_isolation` (app_current_org()), the grants,
 * the finite check on `amount`, the composite same-org FKs (to loans, stores, journal_entries, persons) and the partial unique index
 * `settlement_loan_statements_live_key` (loan_id, paying_store_id, settlement_date) WHERE reversal_entry_id IS NULL, mirrored below.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries } from './journal';
import { loans } from './loans';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const settlementLoanStatements = pgTable(
  'settlement_loan_statements',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    /** the loan, which belongs to ITS OWN store (loans.store_id) */
    loanId: uuid('loan_id').notNull(),
    /** the store whose payout Grab took this part from; never the loan's own store (the domain refuses) */
    payingStoreId: uuid('paying_store_id').notNull(),
    settlementDate: date('settlement_date', { mode: 'string' }).notNull(),
    /** a magnitude above zero: expected minus files, set by the system */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    journalEntryId: uuid('journal_entry_id').notNull(),
    reversalEntryId: uuid('reversal_entry_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('settlement_loan_statements_org_date_idx').on(t.orgId, t.settlementDate),
    // NOTE: partial unique - hand-added in migration 0317 as well; this mirror is what Drizzle can say.
    uniqueIndex('settlement_loan_statements_live_key').on(t.loanId, t.payingStoreId, t.settlementDate).where(sql`${t.reversalEntryId} is null`),
    check('settlement_loan_statements_amount_positive_check', sql`${t.amount} > 0`),
    check('settlement_loan_statements_amount_finite_check', sql`${t.amount} > '-Infinity'::numeric and ${t.amount} < 'Infinity'::numeric`),
    check('settlement_loan_statements_reason_check', sql`length(btrim(${t.reason})) > 0`),
    foreignKey({ columns: [t.orgId, t.loanId], foreignColumns: [loans.orgId, loans.id], name: 'settlement_loan_statements_loan_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.payingStoreId], foreignColumns: [stores.orgId, stores.id], name: 'settlement_loan_statements_paying_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.journalEntryId], foreignColumns: [journalEntries.orgId, journalEntries.id], name: 'settlement_loan_statements_journal_entry_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.reversalEntryId], foreignColumns: [journalEntries.orgId, journalEntries.id], name: 'settlement_loan_statements_reversal_entry_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.createdBy], foreignColumns: [persons.orgId, persons.id], name: 'settlement_loan_statements_created_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type SettlementLoanStatementRow = typeof settlementLoanStatements.$inferSelect;
