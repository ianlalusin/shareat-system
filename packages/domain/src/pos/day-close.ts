/**
 * T-531 - the POS v2 day close: the X reading, the Z (closeDay), the "close day by day" backlog run (closeBacklog), the ERP sales day derived from the Z
 * (deriveSalesDayFromZ, bible row 270), and the bridge to v1 (sendV1Bridge / resendV1Bridge, row 436; ends at each store's "Last day on v1", T-724). docs/tasks/531-pos-day-close.md R2-R5, R10-R11
 * and the planner's rulings of 8 Nov 2026 (which override earlier text).
 *
 * ## What a Z is
 * A Z freezes ONE terminal's receipts since its last Z into one `pos_day_closes` row (`day_close_id` on every receipt: a late receipt can never silently change a
 * closed day) and, for a live store, derives the ERP sales day for the Z's business date (source `pos_receipts`, status `submitted`). Verification and posting are
 * the existing `verifySalesDay` (a second, senior person: R10); T-531 adds NO posting code, the entry is `sale.mixed` looked up in POSTING-PATTERNS, never decided.
 * It is "cash control, not a BIR document" (row 390). Selling continues after a Z; the next window starts where the last one ended.
 *
 * ## The rules that are easy to get wrong
 *  - Business date of a Z (ruling 1): `max(lastZ.business_date + 1 day, startHourDate(windowEnd))`, the SAME formula `businessDateOf` (pos/shared.ts) gives a sale, so
 *    receipts and statutory rows carry the date their Z will have. A backlog Z is dated with its own business day.
 *  - Approval (rulings 4, R3): the manager's PIN is checked on the server (`verifyPosManagerApproval`) with the throttle charge committed in its OWN transaction
 *    (tx = null), so a wrong PIN counts although this close rolls back. The approver must be a different person from the closer, and if an Employee ID is typed it must
 *    be that approver's staff code at the store (else the same refusal, counted as a miss). The PIN is never logged or stored.
 *  - Everything for one close is ONE top-level transaction (the caller's). A refusal at any step (an existing sales day, a figure that cannot post) rolls the whole close
 *    back, so no receipt is left frozen to a Z that has no day.
 *  - The bridge runs AFTER the commit, in another transaction; its failure never undoes the close.
 */
import {
  authorize,
  AuthenticationError,
  isStoreManagerOrAbove,
  POS_APPROVAL_REFUSED,
  recordPosApprovalMiss,
  tabletEmployeeIdToStaffCode,
  verifyPosManagerApproval,
  type Actor,
} from '@shareat/auth';
import { addDays, businessDayRange, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { add, compare, fromCentavos, money, subtract, toCentavos, ZERO, type Money } from '@shareat/core/money';
import { accessRepo, advisoryLocksRepo, auditLogRepo, journalRepo, moneyAccountsRepo, posV1Repo, posV2Repo, RefusalError, salesDaysRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { buildPeriodFacts, periodRefusal } from '../business-rules';
import { postEntry, type PostEntryLine } from '../ledger/post-entry';
import { gone, internalFault, refuse } from '../shared/refusal';
import { routeSalesDay } from '../sales-days/routing';
import { isUniqueViolation } from './order';
import { audit, NOT_ON, readRules, requireContext, startHourDate, uuidInput, uuidv5, type PosDeps } from './shared';
import { convertBlockOf, kindsOf, postConversionsForZ, type ConvertBlock } from './convert';
import { tenderNetsAfterCorrections } from './tender-correction';
import { groupByPaymentOption } from './payment-options';
import { refundBlockOf, refundCentsByTender, refundServiceChargeOf, type RefundBlock } from './refund';
import { allocateDepositToTenders, depositBlockOf, postDepositsForZ, type DepositBlock } from './reservations';
import { buildV1BridgePayload, v1BridgeDateAllowed, type V1BridgeClose } from './v1-bridge-payload';
import { v1LastDaySentence } from './v1-last-day';
import { CLOSE_TOO_MANY_DAYS_CODE } from './rules-leaf';

// ---------------------------------------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------------------------------------
export const NO_SALES_TO_CLOSE = 'There are no sales to close since the last Z.';
export const CLOSE_RACE = 'Another close is in progress. Try again.';
export const MORE_THAN_TWO_DAYS = 'This close would cover more than 2 days. Call a manager.';
/** The same refusal with a machine `code` (`CLOSE_TOO_MANY_DAYS_CODE`): the Till screen keys its "Close day by day" door on the code, never on the wording. */
export class CloseTooManyDaysRefusal extends RefusalError {
  readonly code = CLOSE_TOO_MANY_DAYS_CODE;
  constructor() {
    super('pos: the close would span more than 2 business days', MORE_THAN_TWO_DAYS);
    this.name = 'CloseTooManyDaysRefusal';
  }
}
export const DIFFERENT_MANAGER = 'A different manager must approve the close.';
export const NOT_A_MANAGER = 'Only a store manager can close the days one by one.';
export const NO_EARLIER_DAYS = 'There are no earlier days to close.';

/** A named constant: the T-342 guard reads a literal `null` first argument as a null transaction. Here it is deliberate (see `approve`). */
const NO_TX = null;

// ---------------------------------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------------------------------
export interface TenderLine {
  tenderId: string;
  /** T-629: the master payment option behind the tender, so a report can group the same option across stores (`groupByPaymentOption`). */
  paymentOptionId: string;
  name: string;
  kind: 'cash' | 'wallet';
  /** The NET collected: for cash the amount tendered minus the change given; for a wallet as tendered. */
  amount: Money;
}
export interface Reading {
  storeId: string;
  terminalId: string;
  windowStart: Date;
  windowEnd: Date;
  receiptCount: number;
  /** Σ of what the receipts billed: their totals (AFTER discounts) plus their store charges (T-627). This is what `pos_day_closes.gross_total` takes, and what the tenders, short payments and refunds add up to. */
  grossTotal: Money;
  /** T-627: Σ of the receipts' store charges (leftover, an extra griller, service charge). Inside `grossTotal`, outside the VAT base. `serviceCharge + otherCharges === chargeTotal`. */
  chargeTotal: Money;
  /** DEF-1085: Σ of the receipts' charges marked "Service charge for staff" (posts to 2160 float). */
  serviceCharge: Money;
  /** DEF-1085: Σ of the receipts' other charges (leftover, packaging, custom; posts to 4500 income). */
  otherCharges: Money;
  /** DEF-1085: Σ of refunded staff service charges in the window (Dr 2160, not 4950). */
  serviceChargeRefunded: Money;
  /** Σ before discounts: the sales day's total_sales. */
  subtotal: Money;
  discountTotal: Money;
  discounts: { senior: Money; pwd: Money; other: Money };
  /** T-734: Σ of the receipts' bill-level loyalty rewards (taken off AFTER the line discounts, so NOT in `discountTotal` or `discounts`). It becomes the sales day's `loyalty_discount` (Dr 4910). */
  loyaltyDiscount: Money;
  /** T-801: Σ of the receipts' money vouchers (before the rewards; not in `discountTotal`). It becomes the sales day's `voucher_discount` (Dr 4920). */
  voucherDiscount: Money;
  seniorPwdDiners: number;
  /** Σ gross of package lines, and Σ gross of every other line: STATED from the receipt lines, never a residual. They add up to the subtotal (asserted). */
  unliSales: Money;
  alaCarteSales: Money;
  byTender: TenderLine[];
  /** T-558: Σ of the receipts' short payments (a gap above zero only; an overpayment's change never offsets one). Σ byTender + varianceTotal = grossTotal (asserted). */
  varianceTotal: Money;
  /** T-558: how many receipts have a gap above the tolerance in force on their business date (the findings). Receipts, not audit rows. */
  shortfallCount: number;
  /** Offline wallet payments still to check against the statement. */
  toCheckCount: number;
  heads: number;
  packageSessions: number;
  /** T-534 S2: Convert (GCash cash-in / cash-out) of the window: its OWN block, never mixed into sales. `net` is what moves the expected drawer cash (row 391). */
  convert: ConvertBlock;
  /**
   * T-534 S4: refunds of the window (every refund recorded in it, whichever day its receipt was sold). `byTender` is already NET of them (cash refunds come out of the drawer, row 391);
   * `cash` is the drawer's part. Σ byTender + varianceTotal + refunds.total = grossTotal (asserted).
   */
  refunds: RefundBlock;
  /**
   * T-628: reservation deposits of the window: taken / voided / refunded / kept (the cash-moving events the Z collects) and `applied` (what the window's bills took from deposits, a tender of
   * the sale). `cashNet` is the change in the drawer, so the count matches the day the cash moved. Σ byTender + applied + varianceTotal + refunds.total = grossTotal (asserted).
   */
  deposits: DepositBlock;
  /** Receipts issued before the window opened but recorded after the last Z: counted here, flagged, never lost. */
  lateCount: number;
  spansTwoDates: boolean;
}

type Receipt = posV2Repo.PosSalesReceiptRow;
type Conversion = posV2Repo.PosPaymentConversionRow;
type Refund = posV2Repo.PosRefundRow;
type DepositEvent = posV2Repo.PosReservationDepositRow;
const sumCentavos = (xs: readonly string[]): bigint => xs.reduce((a, x) => a + toCentavos(money(x)), 0n);
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** The instant a business day starts: its Manila midnight plus the start hour. */
const dayStart = (date: string, hour: number): Date => new Date(businessDayRange(parseBusinessDate(date)).start.getTime() + hour * 3_600_000);
const nowOf = (deps: PosDeps | undefined): Date => (deps?.now ? deps.now() : new Date());

// ---------------------------------------------------------------------------------------------------------------------
// R2 the reading
// ---------------------------------------------------------------------------------------------------------------------
interface OpenWindow {
  store: posV2Repo.PosStoreRow | undefined;
  open: Receipt[];
  hour: number;
  lastZ: posV2Repo.PosDayCloseRow | undefined;
  start: Date;
}

/**
 * The open window of one terminal: its unclosed receipts and where the window starts. After a Z: that Z's window_end. Before the first Z (ruling 3): the start
 * hour on the EARLIER of the store's live_from and the business date of the oldest unclosed receipt (a test-mode store has no live_from, so the oldest receipt's
 * date alone; with neither, today's).
 */
async function openWindow(tx: Tx, orgId: string, storeId: string, terminalId: string, at: Date, deps: PosDeps | undefined): Promise<OpenWindow> {
  const terminal = await posV2Repo.getTerminal(tx, orgId, storeId, terminalId);
  if (!terminal) throw gone(`pos: terminal ${terminalId} not found`, 'till');
  const store = await posV2Repo.getPosStore(tx, orgId, storeId);
  const { businessDayStartHour: hour } = await readRules(tx, orgId, toBusinessDate(at), deps);
  // A LIVE store ignores unclosed receipts of business days BEFORE live_from: they are test-mode receipts from before the switch (the T-533 runbook purges them). They stay
  // open and untouched; counting them would block every future Z with "more than 2 days", and a backlog Z for such a day would meet the 0247 guard (no sales day before live_from).
  const liveFrom = store?.mode === 'live' ? store.liveFrom : null;
  const allOpen = await posV2Repo.listOpenReceipts(tx, orgId, storeId, terminalId);
  const open = liveFrom ? allOpen.filter((r) => startHourDate(r.issuedAtDevice, hour) >= liveFrom) : allOpen;
  const lastZ = await posV2Repo.lastDayCloseOfTerminal(tx, orgId, storeId, terminalId);
  if (lastZ) return { store, open, hour, lastZ, start: lastZ.windowEnd };
  const dates = [store?.liveFrom ?? null, open[0] ? startHourDate(open[0].issuedAtDevice, hour) : null].filter((d): d is string => d !== null).sort();
  return { store, open, hour, lastZ, start: dayStart(dates[0] ?? startHourDate(at, hour), hour) };
}

/** T-534 S2: the terminal's Converts not yet in a Z (voided ones too: a Z freezes those as well, the figures skip them), oldest first; `before` (a backlog day's end) leaves out later ones. */
async function openConversions(tx: Tx, orgId: string, storeId: string, terminalId: string, before?: Date): Promise<Conversion[]> {
  return (await posV2Repo.listOpenPaymentConversions(tx, orgId, storeId)).filter((c) => c.terminalId === terminalId && (before === undefined || c.recordedAt.getTime() < before.getTime()));
}

/** T-534 S4: the store's refunds not yet in a Z that this terminal recorded, oldest first; `before` (a backlog day's end) leaves out later ones. */
async function openRefunds(tx: Tx, orgId: string, storeId: string, terminalId: string, before?: Date): Promise<Refund[]> {
  return (await posV2Repo.listOpenRefunds(tx, orgId, storeId)).filter((r) => r.terminalId === terminalId && (before === undefined || r.recordedAt.getTime() < before.getTime()));
}

/** T-628: the terminal's reservation-deposit events not yet in a Z (taken, voided, refunded, kept), oldest first; `before` (a backlog day's end) leaves out later ones (judged by the time the server recorded the event, `recorded_at`). */
async function openDeposits(tx: Tx, orgId: string, storeId: string, terminalId: string, before?: Date): Promise<DepositEvent[]> {
  return posV2Repo.listOpenDeposits(tx, orgId, storeId, terminalId, before);
}

/** T-558: the receipts paid short (amount due, total + store charges, above the sum tendered), with the gap in centavos. A receipt paid in full or over (change) is never listed: change never offsets a gap. */
async function shortPaid(tx: Tx, orgId: string, receipts: readonly Receipt[]): Promise<{ receipt: Receipt; gap: bigint }[]> {
  const paid = await posV2Repo.receiptPaidSums(tx, orgId, receipts.map((r) => r.id));
  return receipts
    .map((receipt) => ({ receipt, gap: toCentavos(money(receipt.total)) + toCentavos(money(receipt.chargeTotal)) - toCentavos(money(paid.get(receipt.id) ?? '0')) - toCentavos(money(receipt.depositApplied)) }))
    .filter((x) => x.gap > 0n);
}

/** The figures of a set of receipts in a window. Every amount is exact centavos; three identities are asserted, and a break is a bug, never a rounding. */
async function figuresOf(
  tx: Tx,
  orgId: string,
  storeId: string,
  terminalId: string,
  receipts: readonly Receipt[],
  window: { start: Date; end: Date },
  hour: number,
  deps: PosDeps | undefined,
  conversions: readonly Conversion[] = [],
  refunds: readonly Refund[] = [],
  deposits: readonly DepositEvent[] = [],
): Promise<Reading> {
  const f = await posV2Repo.receiptFigures(tx, orgId, receipts.map((r) => r.id));
  const subtotal = sumCentavos(receipts.map((r) => r.subtotal));
  const discountTotal = sumCentavos(receipts.map((r) => r.discountTotal));
  const loyaltyDiscount = sumCentavos(receipts.map((r) => r.loyaltyDiscount));
  const voucherDiscount = sumCentavos(receipts.map((r) => r.voucherDiscount));
  const chargeTotal = sumCentavos(receipts.map((r) => r.chargeTotal));
  // DEF-1085: split store charges using the snapshot flag frozen onto each receipt charge row.
  const receiptCharges = await posV2Repo.listReceiptCharges(tx, orgId, receipts.map((r) => r.id));
  const serviceChargeCents = receiptCharges.filter((c) => c.isServiceCharge).reduce((a, c) => a + toCentavos(money(c.amount)), 0n);
  if (serviceChargeCents > chargeTotal) throw internalFault(`day close: service charges ${serviceChargeCents} > charge total ${chargeTotal} centavos`);
  const otherChargesCents = chargeTotal - serviceChargeCents;
  const gross = sumCentavos(receipts.map((r) => r.total)) + chargeTotal;
  const depositApplied = sumCentavos(receipts.map((r) => r.depositApplied));
  const unli = sumCentavos([f.packageGross]);
  const ala = sumCentavos([f.otherGross]);
  if (unli + ala !== subtotal) throw internalFault(`day close: unli ${unli} + a la carte ${ala} centavos != subtotal ${subtotal}`);
  const senior = sumCentavos([f.discountByKind.senior]);
  const pwd = sumCentavos([f.discountByKind.pwd]);
  const other = sumCentavos([f.discountByKind.preset, f.discountByKind.custom]);
  if (senior + pwd + other !== discountTotal) throw internalFault(`day close: discounts by kind ${senior + pwd + other} != receipt discounts ${discountTotal} centavos`);

  const tenders = new Map((await posV1Repo.listTendersByStore(tx, orgId, storeId)).map((t) => [t.id, t]));
  // T-534 S3: what each method took AFTER the receipts' wrong-payment-method corrections (old method minus, new method plus). The receipts themselves never change.
  const nets = tenderNetsAfterCorrections(
    f.byTender.map((p) => ({ tenderId: p.tenderId, net: toCentavos(money(p.amount)) - toCentavos(money(p.change)) })),
    await posV2Repo.listTenderCorrectionsOfReceipts(tx, orgId, receipts.map((r) => r.id)),
  );
  // T-534 S4: refunds go back out of the method they were paid by: that method's net drops, and a method refunded below zero shows it (the figure is honest, the sales day refuses it).
  const refundPayments = await posV2Repo.listRefundPaymentsOfRefunds(tx, orgId, refunds.map((r) => r.id));
  for (const [tenderId, cents] of refundCentsByTender(refundPayments)) nets.set(tenderId, (nets.get(tenderId) ?? 0n) - cents);
  const refundBlock = refundBlockOf(refunds, refundPayments, kindsOf([...tenders.values()]));
  const byTender: TenderLine[] = [...nets.entries()]
    .map(([tenderId, net]) => {
      const t = tenders.get(tenderId);
      return { tenderId, paymentOptionId: t?.paymentOptionId ?? '', name: t?.name ?? 'Unknown tender', kind: (t?.kind ?? 'wallet') as 'cash' | 'wallet', amount: fromCentavos(net) };
    })
    .sort((a, b) => compare(b.amount, a.amount) || a.name.localeCompare(b.name));
  // T-558 (row 453): a short-paid receipt is the tender side's gap. Σ tenders + Σ gaps = gross, exactly.
  let variance = 0n;
  let shortfallCount = 0;
  const toleranceOn = new Map<string, bigint>();
  for (const { receipt: r, gap } of await shortPaid(tx, orgId, receipts)) {
    variance += gap;
    // shortcut: the receipt's business date is taken from its own device time; a late receipt carried into a later Z could differ, only when the rule changes between those days.
    const day = startHourDate(r.issuedAtDevice, hour);
    if (!toleranceOn.has(day)) toleranceOn.set(day, (await readRules(tx, orgId, day, deps)).saleVarianceToleranceCentavos);
    if (gap > toleranceOn.get(day)!) shortfallCount += 1;
  }
  const tendersSum = byTender.reduce((a, t) => a + toCentavos(t.amount), 0n);
  if (tendersSum + depositApplied + variance + toCentavos(refundBlock.total) !== gross) {
    throw internalFault(`day close: tenders ${tendersSum} + deposits applied ${depositApplied} + short payments ${variance} + refunds ${toCentavos(refundBlock.total)} do not add up to the receipts' total ${gross} centavos`);
  }

  const lastMs = Math.max(window.start.getTime(), window.end.getTime() - 1);
  return {
    storeId,
    terminalId,
    windowStart: window.start,
    windowEnd: window.end,
    receiptCount: receipts.length,
    grossTotal: fromCentavos(gross),
    chargeTotal: fromCentavos(chargeTotal),
    serviceCharge: fromCentavos(serviceChargeCents),
    otherCharges: fromCentavos(otherChargesCents),
    serviceChargeRefunded: refundServiceChargeOf(refunds),
    subtotal: fromCentavos(subtotal),
    discountTotal: fromCentavos(discountTotal),
    discounts: { senior: fromCentavos(senior), pwd: fromCentavos(pwd), other: fromCentavos(other) },
    loyaltyDiscount: fromCentavos(loyaltyDiscount),
    voucherDiscount: fromCentavos(voucherDiscount),
    seniorPwdDiners: f.statutoryDiners,
    unliSales: fromCentavos(unli),
    alaCarteSales: fromCentavos(ala),
    byTender,
    varianceTotal: fromCentavos(variance),
    shortfallCount,
    toCheckCount: f.byTender.reduce((a, p) => a + p.toCheck, 0),
    heads: f.heads,
    packageSessions: f.packageSessions,
    convert: convertBlockOf(conversions, kindsOf([...tenders.values()])),
    refunds: refundBlock,
    deposits: depositBlockOf(deposits, fromCentavos(depositApplied), kindsOf([...tenders.values()])),
    lateCount: receipts.filter((r) => r.issuedAtDevice.getTime() < window.start.getTime()).length,
    spansTwoDates: startHourDate(window.start, hour) !== startHourDate(new Date(lastMs), hour),
  };
}

/** The open window of one terminal as figures. Pure apart from reads; no capability check (its callers have done theirs). */
export async function readingFor(tx: Tx, actor: Actor, input: { storeId: string; terminalId: string; at: Date }, deps?: PosDeps): Promise<Reading> {
  const w = await openWindow(tx, actor.orgId, input.storeId, input.terminalId, input.at, deps);
  return figuresOf(tx, actor.orgId, input.storeId, input.terminalId, w.open, { start: w.start, end: input.at }, w.hour, deps, await openConversions(tx, actor.orgId, input.storeId, input.terminalId), await openRefunds(tx, actor.orgId, input.storeId, input.terminalId), await openDeposits(tx, actor.orgId, input.storeId, input.terminalId));
}

/** The X reading: the open window of the paired tablet's till, written nowhere. `record_sale`. */
export async function xReading(tx: Tx, actor: Actor, input: { storeId: string; terminalId?: string; pairingId?: string | null }, deps?: PosDeps): Promise<Reading> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  let terminalId = input.terminalId;
  if (input.pairingId) {
    const pairingId = await requireContext(tx, actor, input.storeId, input.pairingId, false);
    const terminal = await posV2Repo.getTerminalForPairing(tx, actor.orgId, input.storeId, pairingId!);
    if (!terminal || (terminalId !== undefined && terminal.id !== terminalId)) throw refuse('pos: terminal mismatch', 'This tablet is not set up as a till yet. Ask a manager.');
    terminalId = terminal.id;
  }
  if (!terminalId) throw refuse('pos: x reading needs a till', 'This tablet is not set up as a till yet. Ask a manager.');
  return readingFor(tx, actor, { storeId: input.storeId, terminalId: uuidInput(terminalId, 'The till'), at: nowOf(deps) }, deps);
}

/** The figures of a Z already closed, from the receipts frozen to it (the replay of a close, the history, the bridge). */
async function readingOfClose(tx: Tx, orgId: string, close: posV2Repo.PosDayCloseRow, deps: PosDeps | undefined): Promise<Reading> {
  const receipts = await posV2Repo.listReceiptsOfClose(tx, orgId, close.storeId, close.id);
  const { businessDayStartHour: hour } = await readRules(tx, orgId, close.businessDate, deps);
  const reading = await figuresOf(tx, orgId, close.storeId, close.terminalId, receipts, { start: close.windowStart, end: close.windowEnd }, hour, deps, await posV2Repo.listPaymentConversionsOfClose(tx, orgId, close.storeId, close.id), await posV2Repo.listRefundsOfClose(tx, orgId, close.storeId, close.id), await posV2Repo.listDepositsOfClose(tx, orgId, close.storeId, close.id));
  // T-734: the Z's own loyalty figure (written at the close) is what the sales day carries; it must equal what its frozen receipts say, or a receipt or the Z was changed after the close.
  if (toCentavos(money(close.loyaltyDiscount)) !== toCentavos(reading.loyaltyDiscount)) throw internalFault(`day close ${close.id}: Z loyalty ${close.loyaltyDiscount} != receipts' ${reading.loyaltyDiscount}`);
  if (toCentavos(money(close.voucherDiscount)) !== toCentavos(reading.voucherDiscount)) throw internalFault(`day close ${close.id}: Z vouchers ${close.voucherDiscount} != receipts' ${reading.voucherDiscount}`);
  return { ...reading, loyaltyDiscount: money(close.loyaltyDiscount), voucherDiscount: money(close.voucherDiscount) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Approval (R3 step 1)
// ---------------------------------------------------------------------------------------------------------------------
export interface CloseApproval {
  pin: string;
  /** What the manager typed on the keypad: the staff code (`SE-007`) or its number (`7`). The route requires it; when present it must be the PIN owner's staff code at the store. */
  employeeId?: string;
}

/**
 * The manager who approves, from their PIN. A wrong PIN is charged against the cap in its OWN committed transaction (`verifyPosManagerApproval` with no
 * transaction commits the charge before it looks, and refunds a right PIN), so it counts although this close rolls back, and exactly once. PINs are unique per
 * organisation, so the PIN names the person; a typed Employee ID that is not that person's staff code at the store is the same refusal, charged as a miss.
 */
async function approve(tx: Tx, actor: Actor, storeId: string, approval: CloseApproval): Promise<string> {
  if (typeof approval?.pin !== 'string' || approval.pin === '') throw refuse('pos: close without a PIN', 'A manager must approve the close with their PIN.');
  const { approverPersonId } = await verifyPosManagerApproval(NO_TX, { orgId: actor.orgId, erpStoreId: storeId, pin: approval.pin, cashierPersonId: actor.personId });
  if (approval.employeeId !== undefined) {
    const typed = tabletEmployeeIdToStaffCode(approval.employeeId) ?? String(approval.employeeId).trim().toUpperCase();
    const staff = (await posV2Repo.listOpenEmploymentsAtStore(tx, actor.orgId, storeId)).find((e) => e.personId === approverPersonId);
    if (!staff || staff.staffCode.toUpperCase() !== typed) {
      await withOrgPrincipal(actor.orgId, (t) => recordPosApprovalMiss(t, { orgId: actor.orgId, cashierPersonId: actor.personId }));
      throw new AuthenticationError(POS_APPROVAL_REFUSED);
    }
  }
  if (approverPersonId === actor.personId) throw refuse('pos: the closer approved their own close', DIFFERENT_MANAGER);
  return approverPersonId;
}

/** The till the pairing acts as (the close is a till act: the terminal must be this tablet's, as `completeSale` checks). */
async function tillOf(tx: Tx, actor: Actor, input: { storeId: string; pairingId?: string | null; terminalId?: string }): Promise<{ pairingId: string; terminalId: string }> {
  const pairingId = (await requireContext(tx, actor, input.storeId, input.pairingId ?? null, false))!;
  const terminal = input.terminalId
    ? await posV2Repo.getTerminal(tx, actor.orgId, input.storeId, uuidInput(input.terminalId, 'The till'))
    : await posV2Repo.getTerminalForPairing(tx, actor.orgId, input.storeId, pairingId);
  if (!terminal || terminal.pairingId !== pairingId) throw refuse('pos: terminal mismatch', 'This tablet is not set up as that till. Ask a manager.');
  return { pairingId, terminalId: terminal.id };
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing one Z (shared by closeDay and closeBacklog)
// ---------------------------------------------------------------------------------------------------------------------
interface ZPlan {
  closeId: string;
  zNo: number;
  businessDate: string;
  windowStart: Date;
  windowEnd: Date;
  receipts: readonly Receipt[];
  /** T-534 S2: every open Convert the Z takes (voided ones too); the reading's Convert block counts only the live ones. */
  conversions: readonly Conversion[];
  /** T-534 S4: every open refund the Z takes (its figures are already inside the reading's tenders and refunds block). */
  refunds: readonly Refund[];
  /** T-628: every open cash-moving deposit event the Z takes (its figures are already inside the reading's deposits block). */
  deposits: readonly DepositEvent[];
  reading: Reading;
}

async function writeZ(
  tx: Tx,
  actor: Actor,
  c: { storeId: string; terminalId: string; pairingId: string; approverId: string; at: Date },
  z: ZPlan,
): Promise<{ salesDayId: string | null }> {
  const { orgId } = actor;
  if (z.windowEnd.getTime() <= z.windowStart.getTime()) throw refuse('pos: window end not after its start', 'The server clock is behind the last close. Try again in a minute.');
  try {
    await posV2Repo.insertDayClose(tx, {
      id: z.closeId, orgId, storeId: c.storeId, terminalId: c.terminalId, zNo: z.zNo, businessDate: z.businessDate, windowStart: z.windowStart, windowEnd: z.windowEnd,
      receiptCount: z.reading.receiptCount, grossTotal: z.reading.grossTotal, loyaltyDiscount: z.reading.loyaltyDiscount, voucherDiscount: z.reading.voucherDiscount, closedBy: actor.personId, approvedBy: c.approverId,
    });
  } catch (err) {
    if (isUniqueViolation(err, 'pos_day_closes_terminal_z_no_unique') || isUniqueViolation(err, 'pos_day_closes_store_date_terminal_unique')) throw refuse('pos: close race on the Z row', CLOSE_RACE);
    throw err;
  }
  await posV2Repo.insertDayCloseTenders(tx, z.reading.byTender.map((t) => ({ orgId, dayCloseId: z.closeId, tenderId: t.tenderId, amount: t.amount })));
  // The one-time column write: only receipts still open are taken; a different count means another close got one first.
  const closed = await posV2Repo.closeReceipts(tx, orgId, c.storeId, z.closeId, z.receipts.map((r) => r.id));
  if (closed !== z.receipts.length) throw refuse(`pos: closed ${closed} of ${z.receipts.length} receipts`, CLOSE_RACE);
  // T-534 S3: the wrong-payment-method corrections of these receipts are collected into this Z, once (their figures are already inside the reading's tenders).
  await posV2Repo.closeTenderCorrectionsOfReceipts(tx, orgId, c.storeId, z.closeId, z.receipts.map((r) => r.id));
  const convertsClosed = await posV2Repo.closePaymentConversions(tx, orgId, c.storeId, z.closeId, z.conversions.map((x) => x.id));
  if (convertsClosed !== z.conversions.length) throw refuse(`pos: closed ${convertsClosed} of ${z.conversions.length} converts`, CLOSE_RACE);
  const refundsClosed = await posV2Repo.closeRefunds(tx, orgId, c.storeId, z.closeId, z.refunds.map((x) => x.id));
  if (refundsClosed !== z.refunds.length) throw refuse(`pos: closed ${refundsClosed} of ${z.refunds.length} refunds`, CLOSE_RACE);
  const depositsClosed = await posV2Repo.closeDeposits(tx, orgId, c.storeId, z.closeId, z.deposits.map((x) => x.id));
  if (depositsClosed !== z.deposits.length) throw refuse(`pos: closed ${depositsClosed} of ${z.deposits.length} deposit events`, CLOSE_RACE);
  const salesDayId = await deriveSalesDayFromZ(tx, actor, {
    storeId: c.storeId, pairingId: c.pairingId, close: { id: z.closeId, businessDate: z.businessDate }, reading: z.reading, at: c.at,
  });
  // T-534 S2: the Converts of the Z reach the books beside the sales day: a LIVE store only (test mode never books).
  const convertEntries = (await posV2Repo.getPosStore(tx, orgId, c.storeId))?.mode === 'live'
    ? await postConversionsForZ(tx, actor, { storeId: c.storeId, closeId: z.closeId, businessDate: z.businessDate, conversions: z.conversions, tenders: await posV1Repo.listTendersByStore(tx, orgId, c.storeId) })
    : [];
  // T-614 S1 (DEF-940): what a method refunded beyond what it took posts as its own entry beside the sales day (the day holds no negative method). LIVE stores only.
  const excessEntries = (await posV2Repo.getPosStore(tx, orgId, c.storeId))?.mode === 'live'
    ? await postRefundExcessForZ(tx, actor, { storeId: c.storeId, closeId: z.closeId, businessDate: z.businessDate, reading: z.reading, tenders: await posV1Repo.listTendersByStore(tx, orgId, c.storeId) })
    : [];
  // T-628: the cash-moving reservation deposits of the Z post beside the sales day (taken / voided / refunded: money place vs 2170; kept: 2170 vs 4500). LIVE stores only.
  const depositEntries = (await posV2Repo.getPosStore(tx, orgId, c.storeId))?.mode === 'live'
    ? await postDepositsForZ(tx, actor, { storeId: c.storeId, closeId: z.closeId, businessDate: z.businessDate, events: z.deposits, tenders: await posV1Repo.listTendersByStore(tx, orgId, c.storeId) })
    : [];
  await audit(tx, actor, 'pos.day_closed', {
    storeId: c.storeId, entityId: z.closeId, pairingId: c.pairingId, at: c.at, before: null,
    after: {
      zNo: z.zNo, businessDate: z.businessDate, windowStart: z.windowStart.toISOString(), windowEnd: z.windowEnd.toISOString(), receiptCount: z.reading.receiptCount,
      grossTotal: z.reading.grossTotal, byTender: z.reading.byTender.map((t) => ({ tenderId: t.tenderId, amount: t.amount })), approvedBy: c.approverId, salesDayId,
      chargeTotal: z.reading.chargeTotal, convert: { cashIn: z.reading.convert.cashIn, cashOut: z.reading.convert.cashOut, count: z.reading.convert.count, entries: convertEntries },
      refunds: { total: z.reading.refunds.total, cash: z.reading.refunds.cash, serviceCharge: z.reading.serviceChargeRefunded, count: z.reading.refunds.count, excessEntries },
      deposits: { taken: z.reading.deposits.taken, voided: z.reading.deposits.voided, refunded: z.reading.deposits.refunded, kept: z.reading.deposits.kept, applied: z.reading.deposits.applied, count: z.reading.deposits.count, entries: depositEntries },
    },
  });
  return { salesDayId };
}

// ---------------------------------------------------------------------------------------------------------------------
// R3 closeDay
// ---------------------------------------------------------------------------------------------------------------------
export interface CloseDayInput {
  storeId: string;
  /** The tablet (its cookie's pairing); the close is a till act. */
  pairingId: string | null;
  /** Optional: the till this tablet acts as (from its pairing) when absent. */
  terminalId?: string;
  /** Device-made uuid: the Z's own id, so a replay is a no-op. */
  closeId: string;
  approval: CloseApproval;
}
export interface CloseDayResult {
  wrote: boolean;
  dayCloseId: string;
  zNo: number;
  businessDate: string;
  reading: Reading;
  /** The derived ERP sales day; null for a test-mode store (test mode never books). */
  salesDayId: string | null;
  /** For the Z-slip ("printed by", "approved by"): names, never ids (row 229). */
  closedByName: string;
  approvedByName: string;
}

export async function closeDay(tx: Tx, actor: Actor, input: CloseDayInput, deps?: PosDeps): Promise<CloseDayResult> {
  const { storeId } = input;
  const orgId = actor.orgId;
  await authorize(tx, actor, 'record_sale', { storeId });
  const till = await tillOf(tx, actor, input);
  const closeId = uuidInput(input.closeId, 'The close id');
  const approverId = await approve(tx, actor, storeId, input.approval);
  // One close of a store at a time: the second reads what the first committed (the receipts, the sales day), so no receipt is in two Zs.
  await advisoryLocksRepo.lockPosDayClose(tx, storeId);

  const prior = await posV2Repo.getDayClose(tx, orgId, storeId, closeId);
  if (prior) {
    const salesDayId = (await salesDaysRepo.getIdByPosDayClose(tx, orgId, closeId)) ?? null;
    const names = await posV2Repo.listPersonNames(tx, orgId, [prior.closedBy, prior.approvedBy]);
    return {
      wrote: false, dayCloseId: prior.id, zNo: prior.zNo, businessDate: prior.businessDate, reading: await readingOfClose(tx, orgId, prior, deps), salesDayId,
      closedByName: names.get(prior.closedBy) ?? '', approvedByName: names.get(prior.approvedBy) ?? '',
    };
  }

  const at = nowOf(deps);
  const w = await openWindow(tx, orgId, storeId, till.terminalId, at, deps);
  if (!w.store || w.store.mode === 'off') throw refuse('pos: store switched off', NOT_ON);
  const conversions = await openConversions(tx, orgId, storeId, till.terminalId);
  const refunds = await openRefunds(tx, orgId, storeId, till.terminalId);
  const deposits = await openDeposits(tx, orgId, storeId, till.terminalId);
  const reading = await figuresOf(tx, orgId, storeId, till.terminalId, w.open, { start: w.start, end: at }, w.hour, deps, conversions, refunds, deposits);
  // T-613 D3 (DEF-936): a Z is also for the day's money movements: refunds and Converts count even when nothing was sold since the last Z.
  if (reading.receiptCount === 0 && reading.refunds.count === 0 && reading.convert.count === 0 && reading.deposits.count === 0) throw refuse('pos: nothing to close', NO_SALES_TO_CLOSE);
  // R11 (row 450): from the oldest unclosed receipt's business day to today's, no more than 2 business dates (a Z with no receipts has none to span).
  const today = startHourDate(at, w.hour);
  if (w.open.length > 0 && daysBetween(startHourDate(w.open[0]!.issuedAtDevice, w.hour), today) + 1 > 2) throw new CloseTooManyDaysRefusal();

  // Ruling 1: a Z is dated with the business day it closes, and after this terminal's last Z.
  const afterLast = w.lastZ ? addDays(parseBusinessDate(w.lastZ.businessDate), 1) : null;
  const businessDate = afterLast !== null && afterLast > today ? afterLast : today;
  const { salesDayId } = await writeZ(tx, actor, { storeId, terminalId: till.terminalId, pairingId: till.pairingId, approverId, at }, {
    closeId, zNo: (w.lastZ?.zNo ?? 0) + 1, businessDate, windowStart: w.start, windowEnd: at, receipts: w.open, conversions, refunds, deposits, reading,
  });
  await posV2Repo.bumpStateVersion(tx, orgId, storeId);
  const names = await posV2Repo.listPersonNames(tx, orgId, [actor.personId, approverId]);
  return {
    wrote: true, dayCloseId: closeId, zNo: (w.lastZ?.zNo ?? 0) + 1, businessDate, reading, salesDayId,
    closedByName: names.get(actor.personId) ?? '', approvedByName: names.get(approverId) ?? '',
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// R11 closeBacklog - "Close day by day"
// ---------------------------------------------------------------------------------------------------------------------
export interface CloseBacklogInput {
  storeId: string;
  pairingId: string | null;
  terminalId?: string;
  /** Device-made uuid of the run; each day's Z id is uuidv5(businessDate, closeRunId), so a replay writes nothing new. */
  closeRunId: string;
  approval: CloseApproval;
}
export interface BacklogClose {
  dayCloseId: string;
  zNo: number;
  businessDate: string;
  salesDayId: string | null;
  grossTotal?: string;
}

/**
 * Closes the unclosed backlog ONE BUSINESS DAY AT A TIME, oldest first, up to and including yesterday's business date; the current day stays open. A manager's act
 * (role manager or above, and a different manager's PIN). Each Z's window runs from the previous end to that day's end (the next day at the start hour), takes the
 * receipts whose business day it is, and derives its own sales day; a day with no receipts gets no Z; z_no keeps counting. One transaction: a day that cannot derive
 * its sales day rolls the whole run back.
 */
/** The role test `closeBacklog` applies (manager or above). The Till page reads this same function for its "Close day by day" door, so the door and the server cannot disagree. */
export async function mayCloseBacklog(tx: Tx, actor: Actor): Promise<boolean> {
  return isStoreManagerOrAbove((await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role);
}

export async function closeBacklog(tx: Tx, actor: Actor, input: CloseBacklogInput, deps?: PosDeps): Promise<{ wrote: boolean; closes: BacklogClose[] }> {
  const { storeId } = input;
  const orgId = actor.orgId;
  await authorize(tx, actor, 'record_sale', { storeId });
  const till = await tillOf(tx, actor, input);
  const runId = uuidInput(input.closeRunId, 'The run id');
  if (!(await mayCloseBacklog(tx, actor))) throw refuse('pos: backlog close by a non-manager', NOT_A_MANAGER);
  const approverId = await approve(tx, actor, storeId, input.approval);
  await advisoryLocksRepo.lockPosDayClose(tx, storeId);

  const done = await auditLogRepo.latestForEntity(tx, orgId, { entity: 'pos_day_closes', entityId: runId, action: 'pos.day_closed_backlog' });
  if (done) return { wrote: false, closes: ((done.after as { closes?: BacklogClose[] } | null)?.closes ?? []) };

  const at = nowOf(deps);
  const w = await openWindow(tx, orgId, storeId, till.terminalId, at, deps);
  if (!w.store || w.store.mode === 'off') throw refuse('pos: store switched off', NOT_ON);
  const today = startHourDate(at, w.hour);
  // The earliest day a Z of this run may take: the day the window opens on, and after this terminal's last Z (one Z per date per till). Late receipts fold into it.
  const afterLast = w.lastZ ? addDays(parseBusinessDate(w.lastZ.businessDate), 1) : null;
  const windowDay = startHourDate(w.start, w.hour);
  const earliest = afterLast !== null && afterLast > windowDay ? afterLast : windowDay;
  const groups = new Map<string, Receipt[]>();
  for (const r of w.open) {
    const own = startHourDate(r.issuedAtDevice, w.hour);
    const day = own < earliest ? earliest : own;
    if (day >= today) continue; // today (and anything dated after it) stays open
    groups.set(day, [...(groups.get(day) ?? []), r]);
  }
  const days = [...groups.keys()].sort();
  if (days.length === 0) throw refuse('pos: no earlier day to close', NO_EARLIER_DAYS);

  const ctx = { storeId, terminalId: till.terminalId, pairingId: till.pairingId, approverId, at };
  const closes: BacklogClose[] = [];
  let start = w.start;
  let zNo = w.lastZ?.zNo ?? 0;
  for (const day of days) {
    const receipts = groups.get(day)!;
    const end = dayStart(addDays(parseBusinessDate(day), 1), w.hour);
    // Converts recorded before this day's end that no earlier Z of this run took (each Z collects its own as it is written, so the next read no longer sees them).
    const conversions = await openConversions(tx, orgId, storeId, till.terminalId, end);
    const refunds = await openRefunds(tx, orgId, storeId, till.terminalId, end);
    const deposits = await openDeposits(tx, orgId, storeId, till.terminalId, end);
    const reading = await figuresOf(tx, orgId, storeId, till.terminalId, receipts, { start, end }, w.hour, deps, conversions, refunds, deposits);
    zNo += 1;
    const closeId = uuidv5(day, runId);
    const { salesDayId } = await writeZ(tx, actor, ctx, { closeId, zNo, businessDate: day, windowStart: start, windowEnd: end, receipts, conversions, refunds, deposits, reading });
    closes.push({ dayCloseId: closeId, zNo, businessDate: day, salesDayId, grossTotal: reading.grossTotal });
    start = end;
  }
  await audit(tx, actor, 'pos.day_closed_backlog', {
    storeId, entityId: runId, pairingId: till.pairingId, at, before: null,
    after: { approvedBy: approverId, days: closes.map((x) => x.businessDate), zNos: closes.map((x) => x.zNo), totals: closes.map((x) => x.grossTotal), closes },
  });
  await posV2Repo.bumpStateVersion(tx, orgId, storeId);
  return { wrote: true, closes };
}

// ---------------------------------------------------------------------------------------------------------------------
// R4 the ERP sales day from the Z
// ---------------------------------------------------------------------------------------------------------------------
type TenderRow = { id: string; name: string; kind: string; moneyAccountId: string | null };

/** What each method netted in the Z (after refunds): cash, and each wallet summed per money account. A method may be NEGATIVE here (refunded more than it took). */
function methodTotals(reading: Reading, tenders: ReadonlyMap<string, TenderRow>, storeId: string): { cash: Money; wallets: Map<string, Money> } {
  let cash: Money = ZERO;
  const wallets = new Map<string, Money>();
  for (const line of reading.byTender) {
    const t = tenders.get(line.tenderId);
    if (!t) throw internalFault(`day close: tender ${line.tenderId} is not a tender of store ${storeId}`);
    if (t.kind === 'cash') {
      cash = add(cash, line.amount);
      continue;
    }
    if (compare(line.amount, ZERO) === 0) continue; // T-534 S4: a wallet fully refunded (or moved by a correction) has nothing to book
    if (!t.moneyAccountId) {
      throw refuse(`pos: wallet tender ${t.id} has no money account`, `The tender ${t.name} has no money account. An admin fixes it under Settings › POS link, then the day can be closed.`);
    }
    wallets.set(t.moneyAccountId, add(wallets.get(t.moneyAccountId) ?? ZERO, line.amount));
  }
  return { cash, wallets };
}

/** T-614 S1: the part of each method's refunds that is more than it took (positive amounts, only for methods below zero). */
function excessOf(t: { cash: Money; wallets: ReadonlyMap<string, Money> }): { cash: Money; wallets: Map<string, Money>; total: Money } {
  const cash = compare(t.cash, ZERO) < 0 ? subtract(ZERO, t.cash) : ZERO;
  const wallets = new Map<string, Money>();
  for (const [id, v] of t.wallets) if (compare(v, ZERO) < 0) wallets.set(id, subtract(ZERO, v));
  return { cash, wallets, total: add(cash, ...wallets.values()) };
}

/**
 * DEF-1085: splits a Z's refunds (and any excess beyond takings) between 4950 (food + other charges) and 2160 (service charges held for staff).
 * The sales day absorbs the service-charge refund up to `refundTotal - excessTotal`; anything beyond moves into the excess entries.
 * Invariant: `dayRefunds + dayServiceChargeRefund + excessServiceChargeRefund + (excessTotal - excessServiceChargeRefund) === refundTotal`.
 */
export function splitServiceChargeRefund(
  refundTotal: Money,
  serviceChargeRefunded: Money,
  excessTotal: Money,
): { dayRefunds: Money; dayServiceChargeRefund: Money; excessServiceChargeRefund: Money } {
  const total = toCentavos(refundTotal);
  const sc = toCentavos(serviceChargeRefunded);
  const excess = toCentavos(excessTotal);
  const dayTotal = total - excess;
  const daySc = sc < dayTotal ? sc : dayTotal;
  return {
    dayRefunds: fromCentavos(dayTotal - daySc),
    dayServiceChargeRefund: fromCentavos(daySc),
    excessServiceChargeRefund: fromCentavos(sc - daySc),
  };
}

/**
 * T-614 S1 (DEF-940), POSTING-PATTERNS `sale.pos-refund-excess`: for each method whose refunds are more than its takings in the Z's window, the EXCESS posts as its own entry,
 * dated the Z business date: Dr 4950 sales returns and voids (this store) / Dr 2160 service charge float when refunding staff service charges (DEF-1085) / Cr the money place the refund came out of (cash = the cashier drawer 1110 at the store; a
 * wallet = 1140 with its money account as party). Key `pos_refund_excess:<closeId>:<cash|moneyAccountId>`: a replay writes nothing twice. Called for a LIVE store only, in the
 * close's transaction (a refusal rolls the close back). Like the Converts of a Z, the entry is PERMANENT: a sales day built from a Z can never be voided (T-531), so no day
 * void reverses it; a later refund or correction is the way to change it.
 */
async function postRefundExcessForZ(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; closeId: string; businessDate: string; reading: Reading; tenders: readonly TenderRow[] },
): Promise<string[]> {
  const { orgId } = actor;
  const excess = excessOf(methodTotals(input.reading, new Map(input.tenders.map((t) => [t.id, t])), input.storeId));
  if (compare(excess.total, ZERO) === 0) return [];
  const month = periodRefusal(buildPeriodFacts(await journalRepo.findPeriodForDate(tx, orgId, input.businessDate)), { override: false });
  if (month) throw refuse(`pos: the fiscal period covering ${input.businessDate} is ${month.kind}`, month.sentence);
  const parts: { key: string; name: string; amount: Money; credit: Pick<PostEntryLine, 'accountCode' | 'partyType' | 'partyId'> }[] = [];
  if (compare(excess.cash, ZERO) > 0) parts.push({ key: 'cash', name: 'Cash', amount: excess.cash, credit: { accountCode: '1110' } });
  for (const [accountId, amount] of [...excess.wallets].sort(([a], [b]) => a.localeCompare(b))) {
    const account = await moneyAccountsRepo.getById(tx, orgId, accountId);
    const name = input.tenders.find((x) => x.moneyAccountId === accountId)?.name ?? 'A wallet tender';
    if (!account || !account.isActive) {
      throw refuse(`pos: money account ${accountId} of tender "${name}" is retired or missing`, `${name}'s money account is no longer active, so ${input.businessDate} can't be closed. An admin sets ${name}'s account under Settings › POS link.`);
    }
    parts.push({ key: accountId, name, amount, credit: { accountCode: '1140', partyType: 'money_account', partyId: accountId } });
  }
  const split = splitServiceChargeRefund(input.reading.refunds.total, input.reading.serviceChargeRefunded, excess.total);
  let scLeft = toCentavos(split.excessServiceChargeRefund);
  const entries: string[] = [];
  for (const p of parts) {
    const partCents = toCentavos(p.amount);
    const scHere = scLeft < partCents ? scLeft : partCents;
    const revHere = partCents - scHere;
    scLeft -= scHere;
    const lines: PostEntryLine[] = [];
    if (scHere > 0n) lines.push({ accountCode: '2160', storeId: input.storeId, debit: String(fromCentavos(scHere)), lineMemo: 'service charge refunded (POS)' });
    if (revHere > 0n) lines.push({ accountCode: '4950', storeId: input.storeId, debit: String(fromCentavos(revHere)) });
    lines.push({ ...p.credit, storeId: input.storeId, credit: String(p.amount) });
    const posted = await postEntry(tx, {
      orgId,
      entryDate: input.businessDate,
      sourceType: 'pos_refund_excess',
      sourceId: uuidv5(p.key, input.closeId),
      idempotencyKey: `pos_refund_excess:${input.closeId}:${p.key}`,
      memo: `Refund of ${p.name} beyond what it took - ${input.businessDate}`,
      postedBy: actor.personId,
      lines,
    });
    entries.push(posted.entryId);
  }
  return entries;
}

const dateText = (d: string): string => d; // ISO YYYY-MM-DD in every sentence (ruling 5)

/**
 * Derives the ERP sales day for a Z, inside the close's transaction: `source = 'pos_receipts'`, `submitted` with the closing cashier as submitter. A refusal rolls the
 * whole close back: a live sales day already on the date (a second terminal, a v1 feed day), a tender with no money account, or figures that cannot post (the
 * `sale.mixed` identities, checked with the real router BEFORE anything is written). A store in test mode closes with NO sales day (returns null). T-531 adds no
 * posting code: a different, senior person verifies it through the existing `verifySalesDay` (R10).
 */
export async function deriveSalesDayFromZ(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; pairingId: string | null; close: { id: string; businessDate: string }; reading: Reading; at: Date },
): Promise<string | null> {
  const { orgId } = actor;
  const { storeId, close, reading } = input;
  const store = await posV2Repo.getPosStore(tx, orgId, storeId);
  if (!store || store.mode !== 'live') return null;
  // T-613 D3: a Z of nothing sold and nothing refunded (Converts only) has no sales to book; the Converts post beside it (`postConversionsForZ`).
  if (reading.receiptCount === 0 && reading.refunds.count === 0) return null;
  const date = dateText(close.businessDate);

  // Where the money went, as the v1-feed import resolves it: cash is the till's; each wallet tender lands in its own money account (summed per account).
  const tenders = new Map((await posV1Repo.listTendersByStore(tx, orgId, storeId)).map((t) => [t.id, t]));
  const raw = methodTotals(reading, tenders, storeId);
  // T-614 S1 (DEF-940): refunds paid out of a method come off what it took; a method refunded below zero is floored at 0 here and its EXCESS posts as its own entry at the Z
  // (`postRefundExcessForZ`), so the day's `refunds` figure drops by the same excess and nothing is counted twice.
  const excess = excessOf(raw);
  const cash = compare(raw.cash, ZERO) < 0 ? ZERO : raw.cash;
  const wallets = new Map([...raw.wallets].filter(([, v]) => compare(v, ZERO) >= 0));
  const refundSplit = splitServiceChargeRefund(reading.refunds.total, reading.serviceChargeRefunded, excess.total);
  const dayRefunds = refundSplit.dayRefunds;
  const dayServiceChargeRefund = refundSplit.dayServiceChargeRefund;
  // A Z whose only movement is refunds of earlier days, all of them excess, has no sales to book: the excess entry is the whole of it.
  if (reading.receiptCount === 0 && compare(dayRefunds, ZERO) === 0 && compare(dayServiceChargeRefund, ZERO) === 0) return null;
  const existing = await salesDaysRepo.findByBusinessDate(tx, orgId, storeId, close.businessDate);
  if (existing) throw refuse(`pos: a ${existing.source} sales day already holds ${date}`, `A sales day for ${date} already exists (${existing.source}). Ask an accountant.`);

  for (const accountId of wallets.keys()) {
    const account = await moneyAccountsRepo.getById(tx, orgId, accountId);
    if (!account || !account.isActive) {
      const name = [...tenders.values()].find((x) => x.moneyAccountId === accountId)?.name ?? 'A wallet tender';
      throw refuse(`pos: money account ${accountId} of tender "${name}" is retired or missing`, `${name}'s money account is no longer active, so ${date} can't be closed. An admin sets ${name}'s account under Settings › POS link.`);
    }
  }
  const online = wallets.size === 0 ? ZERO : add(...wallets.values());

  // Both balance identities of sale.mixed (POSTING-PATTERNS "Sale"), through the router verify will use: nothing is written if the day could never post.
  const routed = routeSalesDay({
    totalSales: reading.subtotal, unliSales: reading.unliSales, alaCarteSales: reading.alaCarteSales,
    seniorDiscount: reading.discounts.senior, pwdDiscount: reading.discounts.pwd, otherDiscount: reading.discounts.other, loyaltyDiscount: reading.loyaltyDiscount, voucherDiscount: reading.voucherDiscount,
    comps: ZERO, serviceCharge: reading.serviceCharge, otherCharges: reading.otherCharges, cashCollected: cash, onlineCollected: online, creditSales: ZERO, refunds: dayRefunds, serviceChargeRefunded: dayServiceChargeRefund, depositsApplied: reading.deposits.applied,
    allowShortPayment: true, channels: [], tenders: [...wallets.entries()].map(([moneyAccountId, amount]) => ({ moneyAccountId, amount })),
  });
  if (!routed.ok) throw refuse(`pos: the day ${date} cannot post: ${routed.reason}`, `The day ${date} cannot be booked as it stands: ${routed.reason}. Nothing was closed.`);

  const salesDayId = await salesDaysRepo.withSalesDayDerivation(tx, async () => {
    const { id } = await salesDaysRepo.insertPosReceiptsDay(tx, {
      orgId, storeId, businessDate: close.businessDate, posDayCloseId: close.id, createdBy: actor.personId, posSourcedAt: input.at,
      totalSales: reading.subtotal, unliSales: reading.unliSales, alaCarteSales: reading.alaCarteSales,
      seniorDiscount: reading.discounts.senior, pwdDiscount: reading.discounts.pwd, otherDiscount: reading.discounts.other, loyaltyDiscount: reading.loyaltyDiscount, voucherDiscount: reading.voucherDiscount,
      cashCollected: cash, onlineCollected: online, refunds: dayRefunds, serviceChargeRefunded: dayServiceChargeRefund, serviceCharge: reading.serviceCharge, otherCharges: reading.otherCharges, depositsApplied: reading.deposits.applied,
    });
    await salesDaysRepo.replaceTenders(tx, id, [...wallets.entries()].map(([moneyAccountId, amount]) => ({ moneyAccountId, amount })));
    return id;
  });
  // As `submitSalesDay` would: submitted by the closing cashier. (Not through it: its channel-completeness and `submit_sales_day` rules are for typed days.)
  await salesDaysRepo.markSubmitted(tx, orgId, salesDayId, actor.personId);
  await audit(tx, actor, 'sales_day.derived_from_z', {
    storeId, entityId: salesDayId, pairingId: input.pairingId, at: input.at, before: null,
    after: { businessDate: close.businessDate, posDayCloseId: close.id, totalSales: reading.subtotal, serviceCharge: reading.serviceCharge, otherCharges: reading.otherCharges, serviceChargeRefunded: dayServiceChargeRefund, depositsApplied: reading.deposits.applied, loyaltyDiscount: reading.loyaltyDiscount, voucherDiscount: reading.voucherDiscount, cashCollected: cash, onlineCollected: online, refunds: dayRefunds },
  });
  await audit(tx, actor, 'sales_day.submitted', { storeId, entityId: salesDayId, pairingId: input.pairingId, at: input.at, before: { status: 'open' }, after: { status: 'submitted' } });
  return salesDayId;
}

// ---------------------------------------------------------------------------------------------------------------------
// R5 the bridge to v1 (ends at the store's "Last day on v1", T-724)
// ---------------------------------------------------------------------------------------------------------------------
/** What the bridge writes through: the real one is apps/erp/src/lib/v1-bridge.ts (firebase-admin); a test injects a fake. */
export interface V1BridgeWriter {
  set(path: string, data: Record<string, unknown>, opts: { merge: boolean }): Promise<void>;
}
export type V1BridgeStatus = 'sent' | 'failed' | 'skipped';

/** The document for a store and date, rebuilt from the DATABASE (the Z rows and the receipts frozen to them), or null when the store has no v1 link or the date has no Z. */
/** T-628: for the receipts of a Z that used a deposit, the original method(s) of what they used (`allocateDepositToTenders`), one row per method. */
async function depositPaymentsOf(tx: Tx, orgId: string, storeId: string, receipts: readonly Receipt[]): Promise<{ tenderId: string; amount: Money }[]> {
  const byTender = new Map<string, bigint>();
  for (const r of receipts) {
    if (toCentavos(money(r.depositApplied)) <= 0n) continue;
    const applied = await posV2Repo.getAppliedDepositOfReceipt(tx, orgId, storeId, r.id);
    if (!applied) continue;
    const events = await posV2Repo.listDepositsOfReservation(tx, orgId, storeId, applied.reservationId);
    for (const a of allocateDepositToTenders(events, money(r.depositApplied))) byTender.set(a.tenderId, (byTender.get(a.tenderId) ?? 0n) + toCentavos(a.amount));
  }
  return [...byTender.entries()].map(([tenderId, cents]) => ({ tenderId, amount: fromCentavos(cents) }));
}

async function bridgePayloadFor(tx: Tx, orgId: string, storeId: string, businessDate: string) {
  const link = await posV1Repo.getLinkByStore(tx, orgId, storeId);
  if (!link) return null;
  // Test mode never books, so it never writes into v1 either.
  if ((await posV2Repo.getPosStore(tx, orgId, storeId))?.mode !== 'live') return null;
  const days = await posV2Repo.listDayClosesOfDate(tx, orgId, storeId, businessDate);
  if (days.length === 0) return null;
  const tenders = new Map((await posV1Repo.listTendersByStore(tx, orgId, storeId)).map((t) => [t.id, t]));
  const closes: V1BridgeClose[] = [];
  for (const d of days) {
    const receipts = await posV2Repo.listReceiptsOfClose(tx, orgId, storeId, d.close.id);
    const f = await posV2Repo.receiptFigures(tx, orgId, receipts.map((r) => r.id));
    // T-534 S4: the Z's tender rows are NET of its refunds, and v1 checks its methods against its total, so v1's total is the gross less the refunds the Z collected.
    const refundsOfZ = (await posV2Repo.listRefundsOfClose(tx, orgId, storeId, d.close.id)).reduce((a, r) => a + toCentavos(money(r.total)), 0n);
    closes.push({
      receiptCount: d.close.receiptCount,
      grossTotal: fromCentavos(toCentavos(money(d.close.grossTotal)) - refundsOfZ),
      chargesTotal: fromCentavos(sumCentavos(receipts.map((r) => r.chargeTotal))),
      varianceTotal: fromCentavos((await shortPaid(tx, orgId, receipts)).reduce((a, x) => a + x.gap, 0n)),
      // audit LOW: v1's discounts figure is every peso taken off the bill, and a loyalty reward or voucher is one (it is not in `discountTotal`, which is the line discounts)
      discountTotal: fromCentavos(sumCentavos(receipts.map((r) => r.discountTotal)) + sumCentavos(receipts.map((r) => r.loyaltyDiscount)) + sumCentavos(receipts.map((r) => r.voucherDiscount))),
      unliSales: fromCentavos(sumCentavos([f.packageGross])),
      heads: f.heads,
      packageSessions: f.packageSessions,
      tenders: [
        ...d.tenders.map((t) => {
          const row = tenders.get(t.tenderId);
          return { name: row?.name ?? 'Unknown tender', kind: row?.kind ?? 'wallet', v1Alias: row?.posV1Alias ?? null, amount: t.amount };
        }),
        // T-628 (BOSS ruling, as v1's prepaidLines): the full gross stays, and a deposit a bill used is a payment under the deposit's ORIGINAL method on the bill's day.
        ...(await depositPaymentsOf(tx, orgId, storeId, receipts)).map((p) => {
          const row = tenders.get(p.tenderId);
          return { name: row?.name ?? 'Unknown tender', kind: row?.kind ?? 'wallet', v1Alias: row?.posV1Alias ?? null, amount: p.amount };
        }),
      ],
    });
  }
  return buildV1BridgePayload({ posStoreId: link.posStoreId, businessDate, v1LastDay: link.v1LastDay, closes });
}

/**
 * After a close commits: writes each business date's document to v1, in date order, in the CALLER'S (new) transaction. It NEVER throws on a failed write: a failure is
 * logged and recorded as `pos.v1_bridge_failed` (the Till tab then says "Not yet sent to v1. Tap Resend."), a success as `pos.v1_bridge_sent`. A store with no v1 link,
 * a date with no Z, and a date after the store's "Last day on v1" (T-724) are `skipped` and write nothing.
 */
export async function sendV1Bridge(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; businessDates: readonly string[] },
  deps: { writer: V1BridgeWriter },
): Promise<{ results: { businessDate: string; status: V1BridgeStatus; reason?: string }[] }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const results: { businessDate: string; status: V1BridgeStatus; reason?: string }[] = [];
  const at = new Date();
  // T-724: the store's own end date (null = none, or no link, which `bridgePayloadFor` skips below).
  const v1LastDay = (await posV1Repo.getLinkByStore(tx, actor.orgId, input.storeId))?.v1LastDay ?? null;
  for (const businessDate of [...new Set(input.businessDates)].sort()) {
    if (v1LastDay !== null && !v1BridgeDateAllowed(businessDate, v1LastDay)) {
      results.push({ businessDate, status: 'skipped', reason: v1LastDaySentence(v1LastDay) });
      continue;
    }
    try {
      const payload = await bridgePayloadFor(tx, actor.orgId, input.storeId, businessDate);
      if (!payload) {
        results.push({ businessDate, status: 'skipped', reason: 'Nothing to send to v1 for this day.' });
        continue;
      }
      await deps.writer.set(payload.path, payload.data as unknown as Record<string, unknown>, { merge: payload.merge });
      await audit(tx, actor, 'pos.v1_bridge_sent', { storeId: input.storeId, entityId: input.storeId, pairingId: null, at, after: { businessDate, path: payload.path } });
      results.push({ businessDate, status: 'sent' });
    } catch (err) {
      const reason = err instanceof RefusalError ? err.userMessage : 'v1 could not be reached.';
      logger.warn({ storeId: input.storeId, businessDate, refusal: err instanceof RefusalError }, 'pos v1 bridge: the write failed, the close stays committed');
      await audit(tx, actor, 'pos.v1_bridge_failed', { storeId: input.storeId, entityId: input.storeId, pairingId: null, at, after: { businessDate, reason } });
      results.push({ businessDate, status: 'failed', reason });
    }
  }
  return { results };
}

/** A manager sends a day to v1 again: rebuilt from the database and rewritten (idempotent: a full overwrite). `approve_pos_correction`. A refusal (no mapping, no key, a date after the store's last day on v1) is the answer. */
export async function resendV1Bridge(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; businessDate: string },
  deps: { writer: V1BridgeWriter },
): Promise<{ sent: true }> {
  await authorize(tx, actor, 'approve_pos_correction', { storeId: input.storeId });
  parseBusinessDate(input.businessDate);
  const v1LastDay = (await posV1Repo.getLinkByStore(tx, actor.orgId, input.storeId))?.v1LastDay ?? null;
  if (v1LastDay !== null && !v1BridgeDateAllowed(input.businessDate, v1LastDay)) {
    throw refuse(`v1 bridge: ${input.businessDate} is after ${v1LastDay}, the store's last day on v1`, v1LastDaySentence(v1LastDay));
  }
  const payload = await bridgePayloadFor(tx, actor.orgId, input.storeId, input.businessDate);
  if (!payload) throw refuse('v1 bridge: nothing to send', 'There is nothing to send to v1 for this day. The store may not be linked to v1, or the day was not closed.');
  try {
    await deps.writer.set(payload.path, payload.data as unknown as Record<string, unknown>, { merge: payload.merge });
  } catch (err) {
    if (err instanceof RefusalError) throw err;
    logger.warn({ storeId: input.storeId, businessDate: input.businessDate }, 'pos v1 bridge: the resend failed');
    throw refuse('v1 bridge: the write failed', 'v1 could not be reached. Try again in a moment.');
  }
  await audit(tx, actor, 'pos.v1_bridge_sent', { storeId: input.storeId, entityId: input.storeId, pairingId: null, at: new Date(), after: { businessDate: input.businessDate, path: payload.path, resent: true } });
  return { sent: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// The history (R6): today's and recent Zs
// ---------------------------------------------------------------------------------------------------------------------
export type V1HistoryStatus = 'sent' | 'failed' | 'pending' | 'not_applicable';
export interface DayCloseListItem {
  id: string;
  zNo: number;
  businessDate: string;
  grossTotal: string;
  byTender: { tenderId: string; paymentOptionId: string; name: string; amount: Money }[];
  /** T-629: the same lines summed per payment OPTION (the company-wide grouping hook; one figure per option at this store). */
  byPaymentOption: { paymentOptionId: string; amount: Money }[];
  v1Status: V1HistoryStatus;
  closedByName: string;
  approvedByName: string;
  windowStart: Date;
  windowEnd: Date;
  /** The full figures (what Reprint prints). */
  reading: Reading;
}

/** The store's recent Zs (newest first), each with its tenders, its v1 bridge status and its figures. `record_sale`. */
export async function listDayCloses(tx: Tx, actor: Actor, input: { storeId: string; limit?: number }, deps?: PosDeps): Promise<{ closes: DayCloseListItem[] }> {
  await authorize(tx, actor, 'record_sale', { storeId: input.storeId });
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 7), 1), 31);
  const rows = await posV2Repo.listDayCloses(tx, actor.orgId, input.storeId, limit);
  const link = await posV1Repo.getLinkByStore(tx, actor.orgId, input.storeId);
  // T-602 S6-1: the marks only matter to a store with a v1 link and a date the bridge covers (the status line below ignores them otherwise).
  const marks = link && rows.some((r) => v1BridgeDateAllowed(r.close.businessDate, link.v1LastDay)) ? await auditLogRepo.listForStoreActions(tx, actor.orgId, input.storeId, ['pos.v1_bridge_sent', 'pos.v1_bridge_failed']) : [];
  const names = await posV2Repo.listPersonNames(tx, actor.orgId, rows.flatMap((r) => [r.close.closedBy, r.close.approvedBy]));
  const tenders = new Map((await posV1Repo.listTendersByStore(tx, actor.orgId, input.storeId)).map((t) => [t.id, t]));
  const closes: DayCloseListItem[] = [];
  for (const { close, tenders: tl } of rows) {
    const mark = marks.find((m) => (m.after as { businessDate?: string } | null)?.businessDate === close.businessDate);
    const v1Status: V1HistoryStatus = !link || !v1BridgeDateAllowed(close.businessDate, link.v1LastDay) ? 'not_applicable' : mark ? (mark.action === 'pos.v1_bridge_sent' ? 'sent' : 'failed') : 'pending';
    const byTender = tl.map((t) => ({ tenderId: t.tenderId, paymentOptionId: tenders.get(t.tenderId)?.paymentOptionId ?? '', name: tenders.get(t.tenderId)?.name ?? 'Unknown tender', amount: money(t.amount) }));
    closes.push({
      id: close.id,
      zNo: close.zNo,
      businessDate: close.businessDate,
      grossTotal: close.grossTotal,
      byTender,
      byPaymentOption: groupByPaymentOption(byTender),
      v1Status,
      closedByName: names.get(close.closedBy) ?? '',
      approvedByName: names.get(close.approvedBy) ?? '',
      windowStart: close.windowStart,
      windowEnd: close.windowEnd,
      reading: await readingOfClose(tx, actor.orgId, close, deps),
    });
  }
  return { closes };
}
