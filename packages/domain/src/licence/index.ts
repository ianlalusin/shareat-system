/**
 * T-693 - a LICENSEE company (ShareAt Davao): a separate company that uses our system and pays a percentage of its GROSS sales. C:\shareat\693-spec.md; migration 0316.
 *
 * ## What this module does
 *  - The RATE: set a percentage (2 decimals) from the first of a month; every change is a new dated row and an audit row with before and after. The rate screen is gated by
 *    `manage_licensee_agreements`.
 *  - The MONTHLY FEE: a DRAFT, `gross of the verified days of the month x the rate in force that month`, no VAT. It writes NO ledger line.
 *  - The SALES VIEW: the licensor reads the licensee's sales per store-day, through `licence_sales_daily` and nothing else (needs `view_franchise_sales`).
 *
 * ## ⛔ What it deliberately does NOT do: post the fee
 * Posting a licence fee to the ledger needs an income account and a pattern in `docs/POSTING-PATTERNS.md`; neither exists (the closest, `trade_dispatch.franchise`, credits 4300 Wholesale
 * sales and is fenced by the VAT question Q5). BOSS adds the pattern; until then a draft stays a draft. There is no approve function on purpose: nothing here may post or invent a posting.
 *
 * ## Run these inside `withActorPrincipal(orgId, personId, ...)`; the database reads `app.person_id`.
 */
import { authorize, type Actor } from '@shareat/auth';
import { auditLogRepo, licenceRepo, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { add, decimal, money, multiply, ZERO, type Money } from '@shareat/core/money';
import { refuse } from '../shared/refusal';

export type LicenceAgreementRow = licenceRepo.LicenceAgreementRow;
export type LicenceRateRow = licenceRepo.LicenceRateRow;
export type LicenceInvoiceRow = licenceRepo.LicenceInvoiceRow;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 0 to 100 with at most 2 decimals: 100, 100.0, 100.00, or 0-99 with up to 2 decimals. */
const PERCENT = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;

/** True when `value` is a real calendar date written YYYY-MM-DD. */
function isRealDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** The last day of the month that starts on `monthStart` (YYYY-MM-01). */
function lastDayOf(monthStart: string): string {
  const year = monthStart.slice(0, 4);
  const month = monthStart.slice(5, 7);
  // Day 0 of the next month is the last day of this one; only the day NUMBER is taken from the Date.
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${year}-${month}-${String(last).padStart(2, '0')}`;
}

/** Date order on YYYY-MM-DD strings, which sort as text (the sort, not a relational operator, decides: the numeric-comparison guard reads `<` on strings as a risk). */
const isBefore = (a: string, b: string): boolean => a !== b && [a, b].sort()[0] === a;
const isOnOrAfter = (a: string, b: string): boolean => !isBefore(a, b);
const isAfter = (a: string, b: string): boolean => a !== b && isBefore(b, a);

/** '3.25' -> '0.0325'. The rate has at most 2 decimals, so this is exact; the fee is then rounded ONCE by `multiply`. */
export function percentToFraction(percent: string): string {
  const [whole = '0', frac = ''] = percent.split('.');
  const hundredths = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  const digits = hundredths.toString().padStart(5, '0');
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

/** gross x percent, rounded once, half up. NO VAT line, ever (Ian, 10 Dec 2026). */
export function feeFor(gross: Money, ratePercent: string): Money {
  return multiply(gross, percentToFraction(ratePercent));
}

async function loadAgreement(tx: Tx, actor: Actor, agreementId: string) {
  const agreement = await licenceRepo.getAgreement(tx, actor.orgId, agreementId);
  if (!agreement) {
    throw refuse('licence: no such agreement in this company.', 'That licensee is not one of this company’s licensees.');
  }
  return agreement;
}

export interface LicenceOverview {
  readonly agreement: licenceRepo.LicenceAgreementRow;
  readonly rates: licenceRepo.LicenceRateRow[];
  readonly invoices: licenceRepo.LicenceInvoiceRow[];
}

/** The rate screen's data: every licensee this company has, with its rate history and its fee drafts. Needs `manage_licensee_agreements`. */
export async function loadLicenceOverview(tx: Tx, actor: Actor): Promise<LicenceOverview[]> {
  await authorize(tx, actor, 'manage_licensee_agreements');
  const agreements = await licenceRepo.listAgreements(tx, actor.orgId);
  const out: LicenceOverview[] = [];
  for (const agreement of agreements) {
    out.push({
      agreement,
      rates: await licenceRepo.listRates(tx, actor.orgId, agreement.id),
      invoices: await licenceRepo.listInvoices(tx, actor.orgId, agreement.id),
    });
  }
  return out;
}

export interface SetLicenceRateInput {
  readonly agreementId: string;
  /** YYYY-MM-01. */
  readonly effectiveFrom: string;
  /** '3' or '3.25': percent of gross sales, at most 2 decimals, 0 to 100. */
  readonly ratePercent: string;
}

/** Set the percentage from the first of a month. A new dated row and an audit row with the rate it replaces; nothing is ever edited. */
export async function setLicenceRate(tx: Tx, actor: Actor, input: SetLicenceRateInput): Promise<{ id: string }> {
  await authorize(tx, actor, 'manage_licensee_agreements');
  const agreement = await loadAgreement(tx, actor, input.agreementId);

  const percent = input.ratePercent.trim();
  if (!PERCENT.test(percent)) {
    throw refuse('setLicenceRate: the percentage is not a number from 0 to 100 with at most 2 decimals.', 'Enter the percentage as a number from 0 to 100, with at most 2 decimals (for example 3 or 3.25).');
  }
  const from = input.effectiveFrom.trim();
  if (!isRealDate(from) || !from.endsWith('-01')) {
    throw refuse('setLicenceRate: effectiveFrom is not the first of a month.', 'A new percentage starts on the first day of a month. Pick the month it starts.');
  }

  // A fee already prepared for a month on or after the start would silently disagree with the new rate: void that draft first.
  const invoices = await licenceRepo.listInvoices(tx, actor.orgId, agreement.id);
  const clash = invoices.find((i) => i.status !== 'voided' && isOnOrAfter(i.periodMonth, from));
  if (clash) {
    throw refuse(
      `setLicenceRate: a fee for ${clash.periodMonth} is already prepared.`,
      `A fee for ${clash.periodMonth.slice(0, 7)} is already prepared, so a new percentage cannot start on or before it. Void that draft first, or start the percentage on a later month.`,
    );
  }

  // A month that has begun is never re-priced: the start may be no earlier than the first day of the current month (Manila time), the first rate included.
  const thisMonth = `${toBusinessDate().slice(0, 7)}-01`;
  if (isBefore(from, thisMonth)) {
    throw refuse(
      `setLicenceRate: effectiveFrom ${from} is before the current month.`,
      `A percentage cannot start before ${thisMonth.slice(0, 7)}: that month has already begun. Pick this month or a later one.`,
    );
  }

  const before = await licenceRepo.rateForMonth(tx, actor.orgId, agreement.id, from);
  const rates = await licenceRepo.listRates(tx, actor.orgId, agreement.id);
  if (rates.some((r) => r.effectiveFrom === from)) {
    throw refuse('setLicenceRate: a rate already starts on that date.', 'A percentage already starts on that month. Pick a later month for the change; earlier entries are never rewritten.');
  }
  const { id } = await licenceRepo.insertRate(tx, { orgId: actor.orgId, agreementId: agreement.id, effectiveFrom: from, ratePercent: decimal(percent, '5,2'), setBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'licence.rate_set',
    storeId: null,
    entityId: id,
    before: before ? { ratePercent: before.ratePercent, effectiveFrom: before.effectiveFrom } : null,
    after: { agreementId: agreement.id, ratePercent: percent, effectiveFrom: from },
    source: 'web',
  });
  return { id };
}

/** The day of the month the fee falls due (1 to 28). */
export async function setLicenceBillingDay(tx: Tx, actor: Actor, input: { agreementId: string; billingDay: number }): Promise<void> {
  await authorize(tx, actor, 'manage_licensee_agreements');
  const agreement = await loadAgreement(tx, actor, input.agreementId);
  if (!Number.isInteger(input.billingDay) || input.billingDay < 1 || input.billingDay > 28) {
    throw refuse('setLicenceBillingDay: out of range.', 'The billing day is a day of the month from 1 to 28, so every month has it.');
  }
  if (agreement.billingDay === input.billingDay) return;
  await licenceRepo.setBillingDay(tx, actor.orgId, agreement.id, input.billingDay);
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'licence.billing_day_set',
    storeId: null,
    entityId: agreement.id,
    before: { billingDay: agreement.billingDay },
    after: { billingDay: input.billingDay },
    source: 'web',
  });
}

export interface PrepareFeeInput {
  readonly agreementId: string;
  /** YYYY-MM-01: the month the fee is for. It must be over. */
  readonly month: string;
}

/**
 * Prepare a month's fee as a DRAFT: rate x gross of the VERIFIED days. One live draft per month; a voided one frees the month. No ledger line, no VAT.
 * The month must be over, a rate must be in force for it, and at least one day must be verified.
 */
export async function prepareLicenceFee(tx: Tx, actor: Actor, input: PrepareFeeInput): Promise<{ id: string; feeAmount: Money; grossSales: Money; daysCounted: number; ratePercent: string }> {
  await authorize(tx, actor, 'manage_licensee_agreements');
  const agreement = await loadAgreement(tx, actor, input.agreementId);

  const month = input.month.trim();
  if (!isRealDate(month) || !month.endsWith('-01')) {
    throw refuse('prepareLicenceFee: month is not the first of a month.', 'Pick the month the fee is for.');
  }
  const monthEnd = lastDayOf(month);
  if (isOnOrAfter(monthEnd, toBusinessDate())) {
    throw refuse('prepareLicenceFee: the month is not over.', `${month.slice(0, 7)} is not over yet. A fee is prepared after the month ends, so every day of it can be counted.`);
  }
  if (await licenceRepo.liveInvoiceForMonth(tx, actor.orgId, agreement.id, month)) {
    throw refuse('prepareLicenceFee: a live draft exists for the month.', `A fee for ${month.slice(0, 7)} is already prepared. Void that draft first if it has to be redone.`);
  }
  const rate = await licenceRepo.rateForMonth(tx, actor.orgId, agreement.id, month);
  if (!rate) {
    const later = (await licenceRepo.listRates(tx, actor.orgId, agreement.id)).map((r) => r.effectiveFrom).sort()[0];
    throw refuse(
      'prepareLicenceFee: no rate is in force for the month.',
      later
        ? `The percentage starts in ${later.slice(0, 7)}, after ${month.slice(0, 7)}, so there is no percentage for that month.`
        : `No percentage has been set. Set the percentage first.`,
    );
  }

  const pending = await licenceRepo.unverifiedDayCount(tx, { licenseeOrgId: agreement.licenseeOrgId, from: month, to: monthEnd });
  if (pending > 0) {
    throw refuse(
      'prepareLicenceFee: unverified days in the month.',
      `${pending} day(s) in ${MONTHS[Number(month.slice(5, 7)) - 1]} are not verified yet. Verify them first.`,
    );
  }

  // The database returns the VERIFIED days of the licensee only, one row per store-day (gross, before discounts and refunds).
  const days = await licenceRepo.feeDays(tx, { licenseeOrgId: agreement.licenseeOrgId, from: month, to: monthEnd });
  const gross = days.reduce((sum, d) => add(sum, money(d.grossSales)), ZERO);
  const daysCounted = new Set(days.map((d) => d.businessDate)).size;
  if (daysCounted === 0) {
    throw refuse('prepareLicenceFee: no verified day in the month.', `${agreement.customerName} has no verified sales day in ${month.slice(0, 7)} yet, so there is nothing to bill.`);
  }
  const fee = feeFor(gross, rate.ratePercent);
  const { id } = await licenceRepo.insertInvoice(tx, {
    orgId: actor.orgId,
    agreementId: agreement.id,
    periodMonth: month,
    daysCounted,
    grossSales: gross,
    ratePercent: decimal(rate.ratePercent, '5,2'),
    feeAmount: fee,
    preparedBy: actor.personId,
  });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'licence.fee_prepared',
    storeId: null,
    entityId: id,
    before: null,
    after: { agreementId: agreement.id, periodMonth: month, daysCounted, grossSales: gross, ratePercent: rate.ratePercent, feeAmount: fee },
    source: 'web',
  });
  return { id, feeAmount: fee, grossSales: gross, daysCounted, ratePercent: rate.ratePercent };
}

/** Void a DRAFT (with a reason, at least 8 characters). The month is free to prepare again. */
export async function voidLicenceFeeDraft(tx: Tx, actor: Actor, input: { invoiceId: string; reason: string }): Promise<void> {
  await authorize(tx, actor, 'manage_licensee_agreements');
  const reason = input.reason.trim();
  if (reason.length < 8) throw refuse('voidLicenceFeeDraft: reason too short.', 'Say why in at least 8 characters.');
  const invoice = await licenceRepo.getInvoice(tx, actor.orgId, input.invoiceId);
  if (!invoice) throw refuse('voidLicenceFeeDraft: no such invoice.', 'That fee is not in this company’s books.');
  const done = await licenceRepo.voidDraftInvoice(tx, actor.orgId, invoice.id, actor.personId, reason);
  if (!done) throw refuse('voidLicenceFeeDraft: not a draft.', 'That fee is already voided.');
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'licence.fee_voided',
    storeId: null,
    entityId: invoice.id,
    before: { status: 'draft', feeAmount: invoice.feeAmount, periodMonth: invoice.periodMonth },
    after: { status: 'voided', reason },
    source: 'web',
  });
}

/** One store-day of a licensee. Money fields are `Money`. */
export interface LicenceSalesLine {
  readonly storeId: string;
  readonly storeName: string;
  readonly businessDate: string;
  /** open / submitted / verified. Totals on a screen count verified days only. */
  readonly dayStatus: string;
  readonly grossSales: Money;
  readonly discounts: Money;
  readonly comps: Money;
  readonly refunds: Money;
  readonly netSales: Money;
}

/** The licensees this company bills (the picker). Needs `view_franchise_sales`. */
export async function listLicensees(tx: Tx, actor: Actor): Promise<{ licenseeOrgId: string; name: string; salesVisibleFrom: string }[]> {
  await authorize(tx, actor, 'view_franchise_sales');
  const rows = await licenceRepo.listAgreements(tx, actor.orgId);
  return rows
    .filter((r) => r.endedOn === null || isAfter(r.endedOn, toBusinessDate()))
    .map((r) => ({ licenseeOrgId: r.licenseeOrgId, name: r.customerName, salesVisibleFrom: r.salesVisibleFrom }));
}

/**
 * The licensee's sales per store-day over a range. Sales ONLY: no staff, cost, stock or payment detail exists in what the database returns. One call writes one audit row on the
 * licensor's own log. Refused in words before the agreement's visible-from date, over 366 days, or without the right.
 */
export async function viewLicenseeSales(tx: Tx, actor: Actor, input: { licenseeOrgId: string; from: string; to: string }): Promise<LicenceSalesLine[]> {
  await authorize(tx, actor, 'view_franchise_sales');
  const rows = await licenceRepo.salesDaily(tx, input);
  const agreement = await licenceRepo.getAgreementByLicensee(tx, input.licenseeOrgId);
  if (agreement) {
    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'licence.sales_viewed',
      storeId: null,
      entityId: agreement.id,
      before: null,
      after: { from: input.from, to: input.to, rows: rows.length },
      source: 'web',
    });
  }
  return rows.map((r) => ({
    storeId: r.storeId,
    storeName: r.storeName,
    businessDate: r.businessDate,
    dayStatus: r.dayStatus,
    grossSales: money(r.grossSales),
    discounts: money(r.discounts),
    comps: money(r.comps),
    refunds: money(r.refunds),
    netSales: money(r.netSales),
  }));
}
