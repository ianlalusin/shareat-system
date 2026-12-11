/**
 * T-693 (migration 0316) - a licensee company: the agreement, the dated rate, the monthly fee draft, and the two SECURITY DEFINER readers. The only place this SQL is written.
 *
 * The licensor (Ian's company) reads the licensee's sales ONLY through `licence_sales_daily` and `licence_fee_days`: they check who is asking and the agreement, and return a fixed, narrow
 * set of columns (no cost, staff, stock or payment detail). Run them in a transaction that carries `app.org_id` AND `app.person_id` (`withActorPrincipal`).
 *
 * Money is a decimal string straight from `numeric`, never `Number`.
 */
import { and, asc, desc, eq, lte, sql } from 'drizzle-orm';
import type { Decimal, Money } from '@shareat/core/money';
import type { Tx } from '../client';
import { customers } from '../../schema/customers';
import { licenceAgreements, licenceFeeInvoices, licenceRates } from '../../schema/licence';

export interface LicenceAgreementRow {
  readonly id: string;
  readonly orgId: string;
  readonly licenseeOrgId: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly billingDay: number;
  /** YYYY-MM-DD. */
  readonly salesVisibleFrom: string;
  readonly endedOn: string | null;
}

export interface LicenceRateRow {
  readonly id: string;
  readonly agreementId: string;
  /** YYYY-MM-DD, always the first of a month. */
  readonly effectiveFrom: string;
  readonly ratePercent: string;
  readonly setBy: string;
  readonly setAt: Date;
}

export interface LicenceInvoiceRow {
  readonly id: string;
  readonly agreementId: string;
  /** YYYY-MM-DD, the first of the month. */
  readonly periodMonth: string;
  readonly daysCounted: number;
  readonly grossSales: string;
  readonly ratePercent: string;
  readonly feeAmount: string;
  readonly status: 'draft' | 'voided';
  readonly preparedBy: string;
  readonly preparedAt: Date;
  readonly voidedAt: Date | null;
  readonly voidReason: string | null;
}

const AGREEMENT_COLUMNS = {
  id: licenceAgreements.id,
  orgId: licenceAgreements.orgId,
  licenseeOrgId: licenceAgreements.licenseeOrgId,
  customerId: licenceAgreements.customerId,
  customerName: customers.name,
  billingDay: licenceAgreements.billingDay,
  salesVisibleFrom: licenceAgreements.salesVisibleFrom,
  endedOn: licenceAgreements.endedOn,
};

/** Every agreement this organisation holds as the LICENSOR, oldest first. */
export async function listAgreements(tx: Tx, orgId: string): Promise<LicenceAgreementRow[]> {
  return tx
    .select(AGREEMENT_COLUMNS)
    .from(licenceAgreements)
    .innerJoin(customers, and(eq(customers.orgId, licenceAgreements.orgId), eq(customers.id, licenceAgreements.customerId)))
    .where(eq(licenceAgreements.orgId, orgId))
    .orderBy(asc(licenceAgreements.createdAt), asc(licenceAgreements.id));
}

export async function getAgreement(tx: Tx, orgId: string, agreementId: string): Promise<LicenceAgreementRow | undefined> {
  const [row] = await tx
    .select(AGREEMENT_COLUMNS)
    .from(licenceAgreements)
    .innerJoin(customers, and(eq(customers.orgId, licenceAgreements.orgId), eq(customers.id, licenceAgreements.customerId)))
    .where(and(eq(licenceAgreements.orgId, orgId), eq(licenceAgreements.id, agreementId)))
    .limit(1);
  return row;
}

/** The agreement whose licensee is `licenseeOrgId`, seen from EITHER side (the policy admits both). Used by setup to recognise an existing company. */
export async function getAgreementByLicensee(tx: Tx, licenseeOrgId: string): Promise<{ id: string; orgId: string; licenseeOrgId: string } | undefined> {
  const [row] = await tx
    .select({ id: licenceAgreements.id, orgId: licenceAgreements.orgId, licenseeOrgId: licenceAgreements.licenseeOrgId })
    .from(licenceAgreements)
    .where(eq(licenceAgreements.licenseeOrgId, licenseeOrgId))
    .limit(1);
  return row;
}

/** OWNER PATH ONLY (the setup run): the app role has no INSERT on this table. */
export async function insertAgreement(
  tx: Tx,
  input: { orgId: string; licenseeOrgId: string; customerId: string; billingDay: number; salesVisibleFrom: string },
): Promise<{ id: string }> {
  const [row] = await tx.insert(licenceAgreements).values(input).returning({ id: licenceAgreements.id });
  // An INSERT ... RETURNING of one row always returns it (a failure throws first), so this is never undefined.
  return row!;
}

export async function setBillingDay(tx: Tx, orgId: string, agreementId: string, billingDay: number): Promise<void> {
  await tx.update(licenceAgreements).set({ billingDay }).where(and(eq(licenceAgreements.orgId, orgId), eq(licenceAgreements.id, agreementId)));
}

/** Every rate of an agreement, newest start first. */
export async function listRates(tx: Tx, orgId: string, agreementId: string): Promise<LicenceRateRow[]> {
  return tx
    .select({
      id: licenceRates.id,
      agreementId: licenceRates.agreementId,
      effectiveFrom: licenceRates.effectiveFrom,
      ratePercent: licenceRates.ratePercent,
      setBy: licenceRates.setBy,
      setAt: licenceRates.setAt,
    })
    .from(licenceRates)
    .where(and(eq(licenceRates.orgId, orgId), eq(licenceRates.agreementId, agreementId)))
    .orderBy(desc(licenceRates.effectiveFrom));
}

/** The rate in force for a month (the latest row starting on or before its first day), or undefined when none has started. */
export async function rateForMonth(tx: Tx, orgId: string, agreementId: string, monthStart: string): Promise<LicenceRateRow | undefined> {
  const [row] = await tx
    .select({
      id: licenceRates.id,
      agreementId: licenceRates.agreementId,
      effectiveFrom: licenceRates.effectiveFrom,
      ratePercent: licenceRates.ratePercent,
      setBy: licenceRates.setBy,
      setAt: licenceRates.setAt,
    })
    .from(licenceRates)
    .where(and(eq(licenceRates.orgId, orgId), eq(licenceRates.agreementId, agreementId), lte(licenceRates.effectiveFrom, monthStart)))
    .orderBy(desc(licenceRates.effectiveFrom))
    .limit(1);
  return row;
}

export async function insertRate(
  tx: Tx,
  input: { orgId: string; agreementId: string; effectiveFrom: string; ratePercent: Decimal<'5,2'>; setBy: string },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(licenceRates)
    .values({ orgId: input.orgId, agreementId: input.agreementId, effectiveFrom: input.effectiveFrom, ratePercent: input.ratePercent, setBy: input.setBy })
    .returning({ id: licenceRates.id });
  // An INSERT ... RETURNING of one row always returns it (a failure throws first), so this is never undefined.
  return row!;
}

const INVOICE_COLUMNS = {
  id: licenceFeeInvoices.id,
  agreementId: licenceFeeInvoices.agreementId,
  periodMonth: licenceFeeInvoices.periodMonth,
  daysCounted: licenceFeeInvoices.daysCounted,
  grossSales: licenceFeeInvoices.grossSales,
  ratePercent: licenceFeeInvoices.ratePercent,
  feeAmount: licenceFeeInvoices.feeAmount,
  status: licenceFeeInvoices.status,
  preparedBy: licenceFeeInvoices.preparedBy,
  preparedAt: licenceFeeInvoices.preparedAt,
  voidedAt: licenceFeeInvoices.voidedAt,
  voidReason: licenceFeeInvoices.voidReason,
};

export async function listInvoices(tx: Tx, orgId: string, agreementId: string): Promise<LicenceInvoiceRow[]> {
  return tx
    .select(INVOICE_COLUMNS)
    .from(licenceFeeInvoices)
    .where(and(eq(licenceFeeInvoices.orgId, orgId), eq(licenceFeeInvoices.agreementId, agreementId)))
    .orderBy(desc(licenceFeeInvoices.periodMonth), desc(licenceFeeInvoices.preparedAt));
}

export async function getInvoice(tx: Tx, orgId: string, invoiceId: string): Promise<LicenceInvoiceRow | undefined> {
  const [row] = await tx
    .select(INVOICE_COLUMNS)
    .from(licenceFeeInvoices)
    .where(and(eq(licenceFeeInvoices.orgId, orgId), eq(licenceFeeInvoices.id, invoiceId)))
    .limit(1);
  return row;
}

/** The live (not voided) invoice of a month, if any. */
export async function liveInvoiceForMonth(tx: Tx, orgId: string, agreementId: string, monthStart: string): Promise<LicenceInvoiceRow | undefined> {
  const [row] = await tx
    .select(INVOICE_COLUMNS)
    .from(licenceFeeInvoices)
    .where(
      and(
        eq(licenceFeeInvoices.orgId, orgId),
        eq(licenceFeeInvoices.agreementId, agreementId),
        eq(licenceFeeInvoices.periodMonth, monthStart),
        sql`${licenceFeeInvoices.status} <> 'voided'`,
      ),
    )
    .limit(1);
  return row;
}

export async function insertInvoice(
  tx: Tx,
  input: { orgId: string; agreementId: string; periodMonth: string; daysCounted: number; grossSales: Money; ratePercent: Decimal<'5,2'>; feeAmount: Money; preparedBy: string },
): Promise<{ id: string }> {
  const [row] = await tx
    .insert(licenceFeeInvoices)
    .values({
      orgId: input.orgId,
      agreementId: input.agreementId,
      periodMonth: input.periodMonth,
      daysCounted: input.daysCounted,
      grossSales: input.grossSales,
      ratePercent: input.ratePercent,
      feeAmount: input.feeAmount,
      preparedBy: input.preparedBy,
    })
    .returning({ id: licenceFeeInvoices.id });
  // An INSERT ... RETURNING of one row always returns it (a failure throws first), so this is never undefined.
  return row!;
}

/** Void a DRAFT. Returns false when the row is not a draft of this organisation (nothing changed). */
export async function voidDraftInvoice(tx: Tx, orgId: string, invoiceId: string, by: string, reason: string): Promise<boolean> {
  const rows = await tx
    .update(licenceFeeInvoices)
    .set({ status: 'voided', voidedBy: by, voidedAt: sql`now()`, voidReason: reason })
    .where(and(eq(licenceFeeInvoices.orgId, orgId), eq(licenceFeeInvoices.id, invoiceId), eq(licenceFeeInvoices.status, 'draft')))
    .returning({ id: licenceFeeInvoices.id });
  return rows.length === 1;
}

/** One store-day of the licensee, as `licence_sales_daily` returns it. */
export interface LicenceSalesRow {
  readonly storeId: string;
  readonly storeName: string;
  /** YYYY-MM-DD. */
  readonly businessDate: string;
  /** open / submitted / verified. Never voided. */
  readonly dayStatus: string;
  readonly grossSales: string;
  readonly discounts: string;
  readonly comps: string;
  readonly refunds: string;
  readonly netSales: string;
}

/** LICENSOR: `licence_sales_daily`. Refused in words (42501 / 22023) before the agreement's visible-from date, over 366 days, or without the right. */
export async function salesDaily(tx: Tx, input: { licenseeOrgId: string; from: string; to: string }): Promise<LicenceSalesRow[]> {
  const rows = (await tx.execute(sql`
    select store_id, store_name, business_date::text as business_date, day_status,
           gross_sales::text as gross_sales, discounts::text as discounts, comps::text as comps, refunds::text as refunds, net_sales::text as net_sales
    from licence_sales_daily(${input.licenseeOrgId}::uuid, ${input.from}::date, ${input.to}::date)
  `)) as unknown as {
    store_id: string; store_name: string; business_date: string; day_status: string;
    gross_sales: string; discounts: string; comps: string; refunds: string; net_sales: string;
  }[];
  return rows.map((r) => ({
    storeId: r.store_id, storeName: r.store_name, businessDate: r.business_date, dayStatus: r.day_status,
    grossSales: r.gross_sales, discounts: r.discounts, comps: r.comps, refunds: r.refunds, netSales: r.net_sales,
  }));
}

/** LICENSOR: `licence_unverified_days` - how many non-voided store-days of a range are not verified yet (a number, no money). */
export async function unverifiedDayCount(tx: Tx, input: { licenseeOrgId: string; from: string; to: string }): Promise<number> {
  const rows = (await tx.execute(sql`
    select licence_unverified_days(${input.licenseeOrgId}::uuid, ${input.from}::date, ${input.to}::date) as n
  `)) as unknown as { n: number }[];
  return Number(rows[0]?.n ?? 0);
}

/** LICENSOR: `licence_fee_days` - the VERIFIED days of a range, one row per store-day, with gross only. */
export async function feeDays(tx: Tx, input: { licenseeOrgId: string; from: string; to: string }): Promise<{ storeId: string; businessDate: string; grossSales: string }[]> {
  const rows = (await tx.execute(sql`
    select store_id, business_date::text as business_date, gross_sales::text as gross_sales
    from licence_fee_days(${input.licenseeOrgId}::uuid, ${input.from}::date, ${input.to}::date)
  `)) as unknown as { store_id: string; business_date: string; gross_sales: string }[];
  return rows.map((r) => ({ storeId: r.store_id, businessDate: r.business_date, grossSales: r.gross_sales }));
}
