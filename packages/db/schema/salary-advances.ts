/**
 * T-678 (migration 0311) - salary advances: cash a colleague is handed from the till, recorded on the spot, taken back from pay.
 * Spec: C:\shareat\678-spec.md "Ian's answers, 5 Dec - FINAL RULINGS" R1-R7 (bible row 525).
 *
 * `salary_advances`        one row per advance: store, person, amount, reason, money account, who and when (server time), and the journal entry it posted
 *                          (Dr 1230 party employee / Cr the money account, `salary_advance.disbursement`). States stored: paid | voided. "Repaid" is NOT stored: it is
 *                          what the person's deduction agreement (source 'salary_advance') shows once it is completed (balance 0), so nothing has to be updated when payroll recovers it.
 * `salary_advance_policies` one row per store: the limits (max per advance, max owed per person, allowed weekdays). A NULL value = no limit (v1's default).
 * `payroll_advance_deductions` the amount the manager typed for one person on one pay run (R7), with the suggestion that was pre-filled and who set it.
 *
 * NOTE: hand-added in migration 0311 - ENABLE + FORCE RLS and `<table>_org_isolation` (app_current_org()); grants (SELECT, INSERT; salary_advances: column-level UPDATE on
 * the void columns; policies: UPDATE on the limit columns; no DELETE anywhere). The amount/limit/weekday checks are mirrored below.
 */
import { sql } from 'drizzle-orm';
import { check, type AnyPgColumn, foreignKey, index, numeric, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries } from './journal';
import { moneyAccounts } from './money-accounts';
import { organizations } from './organizations';
import { payRuns } from './payroll';
import { persons } from './persons';
import { stores } from './stores';

const finite = (col: AnyPgColumn) => sql`${col} > '-Infinity'::numeric and ${col} < 'Infinity'::numeric`;

export const SALARY_ADVANCE_STATUSES = ['paid', 'voided'] as const;
export type SalaryAdvanceStatus = (typeof SALARY_ADVANCE_STATUSES)[number];

export const salaryAdvances = pgTable(
  'salary_advances',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    personId: uuid('person_id').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    reason: text('reason').notNull(),
    moneyAccountId: uuid('money_account_id').notNull(),
    /** The form's once-per-render id: a double-submit finds this row instead of paying twice. */
    requestId: uuid('request_id').notNull(),
    /** The `salary_advance.disbursement` entry (also the deduction agreement's source entry). */
    journalEntryId: uuid('journal_entry_id').notNull(),
    /** A manager or admin went past a store limit; the reason they typed (audited as salary_advance.override). */
    overrideReason: text('override_reason'),
    recordedBy: uuid('recorded_by').notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    status: text('status', { enum: SALARY_ADVANCE_STATUSES }).notNull().default('paid'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidedBy: uuid('voided_by'),
    voidReason: text('void_reason'),
    voidEntryId: uuid('void_entry_id'),
  },
  (t) => [
    unique('salary_advances_org_id_id_unique').on(t.orgId, t.id),
    uniqueIndex('salary_advances_org_request_key').on(t.orgId, t.requestId),
    uniqueIndex('salary_advances_org_entry_key').on(t.orgId, t.journalEntryId),
    index('salary_advances_org_person_idx').on(t.orgId, t.personId, t.recordedAt),
    index('salary_advances_org_store_idx').on(t.orgId, t.storeId, t.recordedAt),
    check('salary_advances_amount_positive_check', sql`${t.amount} > 0`),
    check('salary_advances_amount_finite_check', finite(t.amount)),
    check('salary_advances_reason_check', sql`length(trim(${t.reason})) >= 8`),
    check('salary_advances_status_check', sql`${t.status} in ('paid', 'voided')`),
    check(
      'salary_advances_void_stamps_check',
      sql`(${t.status} = 'voided') = (${t.voidedAt} is not null) and (${t.status} = 'voided') = (${t.voidedBy} is not null) and (${t.status} = 'voided') = (${t.voidReason} is not null) and (${t.status} = 'voided') = (${t.voidEntryId} is not null)`,
    ),
    check('salary_advances_override_reason_check', sql`${t.overrideReason} is null or length(trim(${t.overrideReason})) >= 8`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'salary_advances_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'salary_advances_person_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.moneyAccountId], foreignColumns: [moneyAccounts.orgId, moneyAccounts.id], name: 'salary_advances_money_account_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.journalEntryId], foreignColumns: [journalEntries.orgId, journalEntries.id], name: 'salary_advances_journal_entry_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.recordedBy], foreignColumns: [persons.orgId, persons.id], name: 'salary_advances_recorded_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.voidedBy], foreignColumns: [persons.orgId, persons.id], name: 'salary_advances_voided_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.voidEntryId], foreignColumns: [journalEntries.orgId, journalEntries.id], name: 'salary_advances_void_entry_id_same_org_fk' }).onDelete('restrict'),
  ],
);

export const salaryAdvancePolicies = pgTable(
  'salary_advance_policies',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id').notNull(),
    /** NULL = no limit. */
    maxPerAdvance: numeric('max_per_advance', { precision: 14, scale: 2 }),
    /** NULL = no limit. Counts ALL of the person's 1230 balance, not only advances. */
    maxOwed: numeric('max_owed', { precision: 14, scale: 2 }),
    /** 0 = Sunday ... 6 = Saturday. NULL = any day. */
    allowedWeekdays: smallint('allowed_weekdays').array(),
    updatedBy: uuid('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('salary_advance_policies_org_id_id_unique').on(t.orgId, t.id),
    uniqueIndex('salary_advance_policies_org_store_key').on(t.orgId, t.storeId),
    check('salary_advance_policies_max_per_advance_check', sql`${t.maxPerAdvance} is null or ${t.maxPerAdvance} > 0`),
    check('salary_advance_policies_max_owed_check', sql`${t.maxOwed} is null or ${t.maxOwed} > 0`),
    check('salary_advance_policies_max_per_advance_finite_check', finite(t.maxPerAdvance)),
    check('salary_advance_policies_max_owed_finite_check', finite(t.maxOwed)),
    check(
      'salary_advance_policies_weekdays_check',
      sql`${t.allowedWeekdays} is null or (cardinality(${t.allowedWeekdays}) between 1 and 7 and ${t.allowedWeekdays} <@ array[0,1,2,3,4,5,6]::smallint[])`,
    ),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'salary_advance_policies_store_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'salary_advance_policies_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const payrollAdvanceDeductions = pgTable(
  'payroll_advance_deductions',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    runId: uuid('run_id').notNull(),
    personId: uuid('person_id').notNull(),
    /** What the manager typed for this person on this run (0 allowed). It replaces the 20% suggestion for that person. */
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    /** The pre-filled suggestion the box showed: min(owed, 20% of gross). */
    suggested: numeric('suggested', { precision: 14, scale: 2 }).notNull(),
    setBy: uuid('set_by').notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('payroll_advance_deductions_run_person_key').on(t.orgId, t.runId, t.personId),
    check('payroll_advance_deductions_amount_check', sql`${t.amount} >= 0`),
    check('payroll_advance_deductions_suggested_check', sql`${t.suggested} >= 0`),
    check('payroll_advance_deductions_amount_finite_check', finite(t.amount)),
    check('payroll_advance_deductions_suggested_finite_check', finite(t.suggested)),
    foreignKey({ columns: [t.orgId, t.runId], foreignColumns: [payRuns.orgId, payRuns.id], name: 'payroll_advance_deductions_run_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.personId], foreignColumns: [persons.orgId, persons.id], name: 'payroll_advance_deductions_person_id_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.setBy], foreignColumns: [persons.orgId, persons.id], name: 'payroll_advance_deductions_set_by_same_org_fk' }).onDelete('restrict'),
  ],
);
