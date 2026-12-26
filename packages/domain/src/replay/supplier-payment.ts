/**
 * T-732 R1b S3 - the `supplier_payment` replay kind: a v1 supplier payment (`stores/{s}/suppliers/{sid}/payments/{pid}`, listed through `stores/{s}/paymentsIndex`, a summary, then read in full) becomes a v2 AP payment.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 3").
 *
 * ## How a payment lands
 *  1. `classifyPayment` (packages/etl/src/replay/v1-payment-fields.ts) judges every field: voided = "voided in v1" (grey); an unknown field refuses.
 *  2. The supplier, every allocated expense and the funding money account are resolved through the master links / the replayed expense links. An expense not replayed yet, or replayed but still a DRAFT
 *     (its invoice not verified), is an ordering WAIT (amber), never a failure; v2 allows only POSTED open items.
 *  3. v1's own unallocated figure (when it states one) must equal amount - allocated: v2 books that difference to 1240 (`ap_payment.overpayment`), so a disagreement is refused naming both.
 *  4. The payment lands through the LIVE `recordPayment` as the replay actor (authorize, open-item, drawer, float, period and posting rules all apply). Its `requestId` is a deterministic uuid v5 of the
 *     v1 path (plus the wipe generation: a wipe voids the payment but keeps its row, so the next run lands under a fresh id), so a double run is the domain's own replay: the first result comes back,
 *     other figures are refused ("changed in v1").
 *  5. One `replay.supplier_payment_landed` audit row keeps the v1 provenance as text.
 * A wipe voids a posted payment (`voidPayment`, a reversal), only if the replay actor made it and no person has touched the payment or any expense it settles.
 */
import { auditLogRepo, apRepo, expensesRepo, journalRepo, masterLinksRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { add, compare, moneyFromLegacyFloat, subtract, ZERO, type Money } from '@shareat/core/money';
import { toBusinessDate } from '@shareat/core/datetime';
import { RefusalError, refuse } from '../shared/refusal';
import { recordPayment, voidPayment } from '../ap';
import { normaliseBusinessDate } from '../../../etl/src/dual-run/week';
import { classifyPayment } from '../../../etl/src/replay/v1-payment-fields';
import { CHANGED_IN_V1, SUB_CENTAVO_FLAG, VOIDED_IN_V1, WAIT_CASH_REQUEST, WAIT_EXPENSE, WAIT_EXPENSE_POSTED } from './constants';
import { v1FundingAccount } from './funding-account';
import { MAX_WIPE_GENERATIONS, replayUuid } from './ids';
import { accountLinkFor } from './sales-day';
import { dateTypeProblem } from './supplier-invoice';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';

/** The v1 field the payments are listed by. */
export const PAYMENT_DATE_FIELD = 'dayKey';
export const PAYMENT_INDEX = 'paymentsIndex';

/** Generation 0 is the first id; a wipe voids that payment (the row stays), so the next run lands under generation 1, and so on. */
export function replayPaymentId(orgId: string, v1Path: string, generation = 0): string {
  return replayUuid(generation === 0 ? `${orgId}|${v1Path}` : `${orgId}|${v1Path}|g${generation}`);
}

function moneyOf(v: unknown): Money | null {
  return typeof v === 'number' && Number.isFinite(v) ? moneyFromLegacyFloat(v).value : null;
}

function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function dateOf(doc: V1Doc): string {
  const raw = doc.data[PAYMENT_DATE_FIELD];
  return normaliseBusinessDate(raw) ?? (typeof raw === 'string' ? raw.trim() : '');
}

/** The supplier id the path names (`.../suppliers/{sid}/payments/{pid}`), else the document's own field. */
function v1SupplierOf(doc: V1Doc): string | null {
  const m = /(?:^|\/)suppliers\/([^/]+)\/payments\//.exec(doc.path);
  return m?.[1] ?? text(doc.data['supplierId']);
}

interface V1Allocation {
  readonly apId: string | null;
  readonly applied: Money | null;
}

function allocationsOf(data: Readonly<Record<string, unknown>>): V1Allocation[] {
  const raw = data['allocations'];
  if (!Array.isArray(raw)) return [];
  return raw.map((a): V1Allocation => {
    const row = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    return { apId: text(row['apId']) ?? text(row['expenseId']), applied: moneyOf(row['amountApplied'] ?? row['amount']) };
  });
}

/** v1's `paymentSource` says where the money left; real payments carry no `method`. A float is cash whether v1 says so or not; a payment without a source keeps the account and method as written. */
function whereItLeft(data: Readonly<Record<string, unknown>>, fromFloat: boolean): { readonly v1Account: string | null; readonly method: string | null } | Refused {
  const v1Account = text(data['accountId']);
  const source = text(data['paymentSource']);
  // v1 marks a float payment with the account "staff": the request is the account, so only the store's staff cash account is looked up.
  if (fromFloat && source && source !== 'staff') return { refused: `v1 names a cash request on this payment but says it left the ${source}` };
  if (fromFloat) return { v1Account: v1Account === 'staff' || v1Account === 'cash__staff' ? null : v1Account, method: text(data['method']) ?? 'cash' };
  if (!source) return { v1Account, method: text(data['method']) };
  if (source !== 'cashier' && source !== 'office' && source !== 'online') return { refused: `unknown v1 paymentSource ${JSON.stringify(source)}` };
  const code = text(data['paymentMethodCode']);
  if ((code === 'cash' && source === 'online') || (code === 'e_wallet' && source !== 'online')) return { refused: `v1 says paymentSource ${source} and paymentMethodCode ${code}, which do not go together` };
  if (source === 'online') return v1Account ? { v1Account, method: 'online' } : { refused: 'an online supplier payment names no account in v1, and v2 needs the wallet it left' };
  return { v1Account: source === 'office' ? 'office' : null, method: 'cash' };
}

const idOf = (d: V1Doc): string => d.path.slice(d.path.lastIndexOf('/') + 1);

export const supplierPaymentKind: ReplayKind = {
  kind: 'supplier_payment',
  label: 'Supplier payments',
  order: 50,

  // The suppliers' own records hold the payments. The index is a summary with no allocations, and v1 can fail to write a row of it: it only proves that nothing it names was missed.
  async listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    if (!lister.listByField) throw refuse('replay: the v1 reader cannot list documents by a field', 'The old ERP reader cannot list documents by a field, which supplier payments need.');
    const listByField = lister.listByField.bind(lister);
    const read = async (path: string): Promise<V1Doc[]> => {
      const problem = await dateTypeProblem(lister, path, PAYMENT_DATE_FIELD, 'payment', 'supplier payments');
      if (problem) throw refuse(`replay: ${PAYMENT_DATE_FIELD} is not stored as text (${path})`, problem);
      return listByField(path, PAYMENT_DATE_FIELD, from, to);
    };
    const index = await read(`stores/${store.v1StoreId}/${PAYMENT_INDEX}`);
    const unnamed = index.filter((d) => !text(d.data['supplierId'])).length;
    if (unnamed > 0) throw refuse('replay: payment index rows without a supplier', `${unnamed} of the ${index.length} payments in the old payment list name no supplier, so their records cannot be found. The supplier payments were not read.`);
    const docs: V1Doc[] = [];
    const suppliers = await lister.list(`stores/${store.v1StoreId}/suppliers`, ' ', '\uf8ff');
    for (const supplierId of [...new Set([...suppliers.map((d) => idOf(d)), ...index.map((d) => text(d.data['supplierId'])!)])].sort()) docs.push(...(await read(`stores/${store.v1StoreId}/suppliers/${supplierId}/payments`)));
    const found = new Set(docs.map(idOf));
    const missing = index.filter((d) => !found.has(idOf(d))).length;
    if (missing > 0) throw refuse('replay: payment index rows without a record', `${missing} of the ${index.length} payments in the old payment list for these days have no record under their supplier, so the supplier payments were not read.`);
    return docs;
  },

  v1Amount(doc) {
    if (classifyPayment(doc.data).voided) return null;
    return moneyOf(doc.data['amount']);
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const data = doc.data;
    const verdict = classifyPayment(data);
    if (verdict.voided) return { refused: `${VOIDED_IN_V1}${verdict.voidReason ? ` (${verdict.voidReason})` : ''}: v2 keeps no live payment for it` };
    if (verdict.unknown.length > 0) return { refused: `unknown v1 field ${verdict.unknown.join(', ')}` };

    const dayKey = normaliseBusinessDate(data[PAYMENT_DATE_FIELD]);
    if (!dayKey) return { refused: 'date is not a real date' };
    const amount = moneyOf(data['amount']);
    if (amount === null || compare(amount, ZERO) <= 0) return { refused: 'amount must be greater than zero' };

    const v1Supplier = v1SupplierOf(doc);
    if (!v1Supplier) return { refused: 'supplier not linked: v1 names no supplier on this payment' };
    const supplierLink = accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'supplier'), v1Supplier, store.v1StoreId);
    if (!supplierLink) return { refused: `supplier not linked: v1 supplier ${text(data['supplierName']) ?? v1Supplier} has no v2 supplier` };

    // The expenses it settles: all replayed, all posted.
    const v1Allocations = allocationsOf(data);
    if (v1Allocations.length === 0) return { refused: 'v1 allocated this payment to no expense, and v2 will not take a payment that floats unallocated' };
    if (data['allocatedAmount'] !== undefined && data['allocatedAmount'] !== null && v1Allocations.every((a) => a.applied !== null)) {
      const stated = moneyOf(data['allocatedAmount']);
      const rowsTotal = add(...v1Allocations.map((a) => a.applied!));
      if (stated === null || compare(stated, rowsTotal) !== 0) return { refused: `v1 says ₱${stated === null ? String(data['allocatedAmount']) : String(stated)} of this payment is allocated, but its allocations add up to ₱${String(rowsTotal)}` };
    }
    const allocations: { expenseId: string; amountApplied: string }[] = [];
    let allocated: Money = ZERO;
    let notReplayed = 0;
    let notPosted = 0;
    const named = new Set<string>();
    for (const a of v1Allocations) {
      if (!a.apId || a.applied === null || compare(a.applied, ZERO) <= 0) return { refused: 'an allocation names no expense or no amount' };
      if (named.has(a.apId)) return { refused: `two allocations name the same expense (${a.apId}); v2 settles an expense once per payment` };
      named.add(a.apId);
      const link = await v1ReplayRepo.getLink(tx, actor.orgId, 'expense', `stores/${store.v1StoreId}/expenses/${a.apId}`);
      if (!link || link.state !== 'landed' || link.v2Table !== 'expenses' || !link.v2Id) {
        notReplayed += 1;
        continue;
      }
      const expense = await expensesRepo.getExpenseById(tx, actor.orgId, link.v2Id);
      if (!expense || expense.status === 'voided') return { refused: `an expense it settles (${a.apId}) is voided in v2` };
      if (expense.status !== 'posted') {
        notPosted += 1;
        continue;
      }
      allocations.push({ expenseId: expense.id, amountApplied: String(a.applied) });
      allocated = add(allocated, a.applied);
    }
    if (notReplayed > 0) return { refused: `${WAIT_EXPENSE}: ${notReplayed} of the expenses it settles must be run first` };
    if (notPosted > 0) return { refused: `${WAIT_EXPENSE_POSTED}: ${notPosted} of the expenses it settles still wait for their invoices to be verified` };

    if (compare(allocated, amount) > 0) return { refused: `allocations total ₱${String(allocated)}, more than the ₱${String(amount)} handed over` };
    const v2Unallocated = subtract(amount, allocated);
    const v1UnallocatedRaw = data['unallocated'] ?? data['unallocatedAmount'];
    if (v1UnallocatedRaw !== undefined && v1UnallocatedRaw !== null) {
      const v1Un = moneyOf(v1UnallocatedRaw);
      if (v1Un === null || compare(v1Un, v2Unallocated) !== 0) return { refused: `unallocated differs: v1 ₱${v1Un === null ? String(v1UnallocatedRaw) : String(v1Un)}, v2 ₱${String(v2Unallocated)}` };
    }

    // The funding account: a cash request means the store's staff float; otherwise a linked account, else the single till / office safe.
    const cashRequestV1 = text(data['cashRequestId']);
    let cashRequestId: string | null = null;
    if (cashRequestV1) {
      const reqLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'cash_request', `stores/${store.v1StoreId}/cashRequests/${cashRequestV1}`);
      if (!reqLink || reqLink.state !== 'landed' || !reqLink.v2Id) return { refused: `${WAIT_CASH_REQUEST}: run the cash requests first` };
      cashRequestId = reqLink.v2Id;
    }
    const left = whereItLeft(data, cashRequestId !== null);
    if ('refused' in left) return left;
    const funding = await v1FundingAccount(tx, actor, store, { ...left, fromFloat: cashRequestId !== null });
    if ('refused' in funding) return funding;
    const { moneyAccountId } = funding;

    // A v1 figure with a part of a centavo is rounded here: say so on the match (amber), never silently.
    const rows = Array.isArray(data['allocations']) ? (data['allocations'] as unknown[]) : [];
    const subCentavo = [data['amount'], data['unallocated'], data['unallocatedAmount'], ...rows.map((r) => (r && typeof r === 'object' ? ((r as Record<string, unknown>)['amountApplied'] ?? (r as Record<string, unknown>)['amount']) : undefined))].some((v) => typeof v === 'number' && Number.isFinite(v) && moneyFromLegacyFloat(v).rounded);

    // A wipe voids the payment but keeps the row, so its id is spent: step to the next generation until an id is unused or still live (a live one is the domain's own replay, never a second payment).
    let generation = 0;
    let requestId = replayPaymentId(actor.orgId, doc.path, generation);
    while ((await apRepo.getApPaymentById(tx, actor.orgId, requestId))?.status === 'voided') {
      if (++generation > MAX_WIPE_GENERATIONS) return { refused: `this payment has been wiped and re-run ${MAX_WIPE_GENERATIONS} times, which is more than the replay will step over` };
      requestId = replayPaymentId(actor.orgId, doc.path, generation);
    }
    let made: Awaited<ReturnType<typeof recordPayment>>;
    try {
      made = await recordPayment(tx, actor, {
        requestId,
        storeId: store.storeId,
        supplierId: supplierLink.v2Id,
        businessDate: dayKey,
        amount: String(amount),
        moneyAccountId,
        cashRequestId,
        referenceNo: text(data['referenceNo']) ?? text(data['reference']),
        notes: text(data['notes']) ?? text(data['note']),
        allocations,
      });
    } catch (e) {
      if (e instanceof RefusalError && /different figures/.test(e.userMessage)) return { refused: `${CHANGED_IN_V1}: v2 already holds this payment with other figures` };
      throw e;
    }

    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.supplier_payment_landed',
      storeId: store.storeId,
      entityId: made.paymentId,
      before: null,
      after: { v1Path: doc.path, businessDate: dayKey, v1Amount: String(amount), allocated: made.allocated, unallocated: made.unallocated, cashRequestId, v1Kept: verdict.kept },
      source: 'manual',
    });

    return {
      v2Table: 'ap_payments',
      v2Id: made.paymentId,
      v1Checks: { ...verdict.checks, v1Allocated: String(allocated), v1Unallocated: String(v2Unallocated), ...(made.warning ? { warning: made.warning } : {}), ...(subCentavo ? { [SUB_CENTAVO_FLAG]: true } : {}) },
    };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.apPaymentTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'ap_payments' || !link.v2Id) return { blocked: 'the link does not name a supplier payment' };
    const payment = await apRepo.getApPaymentById(tx, actor.orgId, link.v2Id);
    if (!payment) return 'wiped'; // nothing left to take back
    // A person's void must never be undone by wipe + re-run (the link goes, the next run would land a fresh payment): keep the link.
    if (payment.status === 'voided') return payment.voidedBy && payment.voidedBy !== actor.personId ? { blocked: 'a person voided this payment in v2; the replay will not re-land it' } : 'wiped';
    if (payment.createdBy !== actor.personId) return { blocked: 'that payment was not created by the replay, so it is left alone' };
    if (payment.status !== 'posted') return { blocked: `that payment is ${payment.status}, so it is left alone` };
    if (await v1ReplayRepo.paymentTouchedByOthers(tx, actor.orgId, payment.id, actor.personId)) return { blocked: 'a person acted on that payment after the replay, so it is left alone' };
    if (await v1ReplayRepo.paymentAllocationsTouchedByOthers(tx, actor.orgId, payment.id, actor.personId)) return { blocked: 'a person made or approved an expense that payment settles, so it is left alone' };
    // A payment in a month that has closed can only be reversed on a date in an open one: today's.
    const entry = payment.journalEntryId ? await journalRepo.findEntryById(tx, payment.journalEntryId) : undefined;
    const period = entry ? await journalRepo.findPeriodById(tx, entry.periodId) : undefined;
    const voidOn = period && period.status !== 'open' ? toBusinessDate() : undefined;
    try {
      await voidPayment(tx, actor, { paymentId: payment.id, reason: `Withdrawn by the v1 replay wipe (run ${runId})`, ...(voidOn ? { voidOn } : {}) });
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      throw e;
    }
    return 'wiped';
  },
};
