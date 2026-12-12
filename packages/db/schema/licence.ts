/**
 * T-693 (migration 0316) - a LICENSEE company: a separate company (ShareAt Davao) that uses our system and pays us a percentage of its gross sales.
 * C:\shareat\693-spec.md. Not a branch (own books, staff, stock, menu) and not a franchise (no commissary, nobody of ours inside it, no break-glass).
 *
 * `licence_agreements`: one row per licensee (UNIQUE licensee_org_id). `org_id` = the LICENSOR (Ian's company, who alone writes); `licensee_org_id` may only READ the row.
 *   RLS scope `dual_org_counterparty` (rls/registry.ts). Created by the owner path (the setup screen, T-694); the app role may only move billing_day and ended_on.
 * `licence_rates`: the percentage, one row per change, effective from the FIRST of a month (so a month has exactly one rate). Append-only: the app role has SELECT + INSERT, never
 *   UPDATE or DELETE, so "what was the rate in March" stays answerable. Licensor-side only.
 * `licence_fee_invoices`: the monthly fee as a DRAFT. No ledger line is written here: posting it is deliberately not built (no posting pattern in POSTING-PATTERNS.md covers a
 *   licence fee; BOSS adds the pattern first). statuses: draft | voided.
 *
 * NOTE: hand-added in migration 0316 - the UNIQUE keys, the CHECKs, the policies, the grants (column-level UPDATE) and the SECURITY DEFINER readers
 * licence_agreement_check / licence_sales_daily / licence_fee_days.
 */
import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { check, date, foreignKey, index, integer, numeric, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { customers } from './customers';
import { organizations } from './organizations';
import { persons } from './persons';

const finite = (col: AnyPgColumn) => sql`${col} > '-Infinity'::numeric and ${col} < 'Infinity'::numeric`;

export const LICENCE_INVOICE_STATUSES = ['draft', 'voided'] as const;
export type LicenceInvoiceStatus = (typeof LICENCE_INVOICE_STATUSES)[number];

export const licenceAgreements = pgTable(
  'licence_agreements',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    /** The LICENSOR (Ian's company). Owner of the row; the only side that writes. */
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    /** The LICENSEE (e.g. ShareAt Davao). UNIQUE: one licensor per licensee. May read the row. */
    licenseeOrgId: uuid('licensee_org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    /** The customer, in the LICENSOR's books, the fee is billed to. Composite (org_id, customer_id) -> customers. */
    customerId: uuid('customer_id').notNull(),
    /** The day of the month the fee falls due (1-28, so every month has it). Shown on the screen; the fee itself is prepared by a button. */
    billingDay: smallint('billing_day').notNull().default(5),
    /** The first date the licensor may see the licensee's sales (inclusive). */
    salesVisibleFrom: date('sales_visible_from').notNull(),
    /** The agreement ends on this date (Manila). NULL = running. */
    endedOn: date('ended_on'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('licence_agreements_differs_check', sql`${t.licenseeOrgId} <> ${t.orgId}`),
    check('licence_agreements_billing_day_check', sql`${t.billingDay} between 1 and 28`),
    // NOTE: UNIQUE (licensee_org_id), UNIQUE (org_id, id) - hand-added in migration 0316, no Drizzle mirror here.
    foreignKey({ columns: [t.orgId, t.customerId], foreignColumns: [customers.orgId, customers.id], name: 'licence_agreements_customer_same_org_fk' }).onDelete('restrict'),
  ],
);

export const licenceRates = pgTable(
  'licence_rates',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    agreementId: uuid('agreement_id').notNull(),
    /** The FIRST of a month. The rate applies to the whole of that month and every later month until another row starts. */
    effectiveFrom: date('effective_from').notNull(),
    /** Percent of gross sales, 2 decimals: 3.00 means 3%. */
    ratePercent: numeric('rate_percent', { precision: 5, scale: 2 }).notNull(),
    setBy: uuid('set_by').notNull(),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('licence_rates_agreement_from_key').on(t.agreementId, t.effectiveFrom),
    check('licence_rates_percent_check', sql`${t.ratePercent} >= 0 and ${t.ratePercent} <= 100`),
    check('licence_rates_rate_percent_finite_check', finite(t.ratePercent)),
    check('licence_rates_first_of_month_check', sql`extract(day from ${t.effectiveFrom}) = 1`),
    foreignKey({ columns: [t.orgId, t.agreementId], foreignColumns: [licenceAgreements.orgId, licenceAgreements.id], name: 'licence_rates_agreement_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.setBy], foreignColumns: [persons.orgId, persons.id], name: 'licence_rates_set_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export const licenceFeeInvoices = pgTable(
  'licence_fee_invoices',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id').notNull().references(() => organizations.id, { onDelete: 'restrict' }),
    agreementId: uuid('agreement_id').notNull(),
    /** The first day of the month the fee is for. */
    periodMonth: date('period_month').notNull(),
    /** How many VERIFIED days made up the gross. */
    daysCounted: integer('days_counted').notNull(),
    /** Gross sales of the verified days, before discounts and refunds. */
    grossSales: numeric('gross_sales', { precision: 14, scale: 2 }).notNull(),
    ratePercent: numeric('rate_percent', { precision: 5, scale: 2 }).notNull(),
    /** gross x rate, rounded once. NO VAT (Ian, 10 Dec 2026). */
    feeAmount: numeric('fee_amount', { precision: 14, scale: 2 }).notNull(),
    status: text('status', { enum: LICENCE_INVOICE_STATUSES }).notNull().default('draft'),
    preparedBy: uuid('prepared_by').notNull(),
    preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull().defaultNow(),
    voidedBy: uuid('voided_by'),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: text('void_reason'),
  },
  (t) => [
    // One live invoice per agreement and month; a voided one frees the month.
    uniqueIndex('licence_fee_invoices_live_month_key').on(t.agreementId, t.periodMonth).where(sql`${t.status} <> 'voided'`),
    index('licence_fee_invoices_org_month_idx').on(t.orgId, t.periodMonth),
    check('licence_fee_invoices_status_check', sql`${t.status} in ('draft', 'voided')`),
    check('licence_fee_invoices_month_check', sql`extract(day from ${t.periodMonth}) = 1`),
    check('licence_fee_invoices_gross_sales_finite_check', finite(t.grossSales)),
    check('licence_fee_invoices_rate_percent_finite_check', finite(t.ratePercent)),
    check('licence_fee_invoices_fee_amount_finite_check', finite(t.feeAmount)),
    check('licence_fee_invoices_amounts_check', sql`${t.grossSales} >= 0 and ${t.feeAmount} >= 0 and ${t.daysCounted} >= 0`),
    check(
      'licence_fee_invoices_void_check',
      sql`(${t.status} = 'voided') = (${t.voidedAt} is not null) and (${t.status} = 'voided') = (${t.voidedBy} is not null) and (${t.status} = 'voided') = (${t.voidReason} is not null)`,
    ),
    foreignKey({ columns: [t.orgId, t.agreementId], foreignColumns: [licenceAgreements.orgId, licenceAgreements.id], name: 'licence_fee_invoices_agreement_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.preparedBy], foreignColumns: [persons.orgId, persons.id], name: 'licence_fee_invoices_prepared_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.voidedBy], foreignColumns: [persons.orgId, persons.id], name: 'licence_fee_invoices_voided_by_same_org_fk' }).onDelete('restrict'),
  ],
);
