/**
 * T-732 R1b S2 - the `expense` replay kind: a v1 ERP `stores/{id}/expenses/{id}` document becomes a v2 expense.
 * docs/tasks/732-replay-r1b-expenses-and-supplier-money.md ("Kind 2") + "Ian's rulings, 16 Dec 2026".
 *
 * ## How an expense lands
 *  1. `classifyExpense` (packages/etl/src/replay/v1-expense-fields.ts) judges every field: voided = "voided in v1" (grey); an unknown field refuses; a retired payment method refuses with its
 *     row-277 reason (`other` written by v1's depreciation / amortization / disposal job = "re-made by a v2 job", grey; any other `other` = red AND listed on the Gaps tab; `ar_collection` =
 *     "belongs to the channel settlement" when the expense is channel-settlement linked, red otherwise).
 *  2. A v2 expense MUST name a supplier invoice (Ian, Q3): no `receiptId` = refused "no supplier invoice" and listed on the Gaps tab with its amount. No invented bills.
 *  3. The invoice must have been replayed (`supplier_invoice` kind landed): otherwise it WAITS ("its invoice is not replayed yet", amber). The expense's supplier must equal its invoice's, and v1's
 *     dayKey must equal the invoice date (v2 takes the date from the invoice: a different one is refused, never silently moved).
 *  4. `createExpense` lands a DRAFT through the same function the Expenses screen uses (`requireItemised: false`: v1 receipts have no item lines). When the invoice is `verified`, `approveExpense`
 *     posts it in the SAME transaction and a refusal from it is the record's refusal (rolled back). When the invoice is only pending the draft stays a draft and that is `landed`.
 *  5. One `replay.expense_landed` audit row keeps the v1 provenance as text.
 * A wipe voids a posted expense (`voidExpense`) or deletes a draft (`deleteExpenseDraft`), only if the replay actor created it.
 */
import { auditLogRepo, apRepo, expensesRepo, masterLinksRepo, moneyAccountsRepo, v1ReplayRepo, type Tx } from '@shareat/db';
import type { V1ReplayLinkRow } from '@shareat/db/schema';
import type { Actor } from '@shareat/auth';
import { add, compare, moneyFromLegacyFloat, ZERO, type Money } from '@shareat/core/money';
import { RefusalError } from '../shared/refusal';
import { approveExpense, createExpense, deleteExpenseDraft, voidExpense, type CreateExpensePaymentInput } from '../expenses';
import { normaliseBusinessDate } from '../../../etl/src/dual-run/week';
import { classifyExpense, LIVE_METHODS, systemOtherKind } from '../../../etl/src/replay/v1-expense-fields';
import { SUB_CENTAVO_FLAG, VOIDED_IN_V1, WAIT_INVOICE, WAIT_CASH_REQUEST } from './constants';
import { v1FundingAccount } from './funding-account';
import { accountLinkFor } from './sales-day';
import { dateTypeProblem } from './supplier-invoice';
import type { Landed, Refused, ReplayContext, ReplayKind, ReplayStore, V1Doc, V1Lister } from './types';
import { refuse } from '../shared/refusal';

/** The v1 field the expenses are listed by (scripts/lib/v1-expense-export.ts). */
export const EXPENSE_DATE_FIELD = 'dayKey';

function moneyOf(v: unknown): Money | null {
  return typeof v === 'number' && Number.isFinite(v) ? moneyFromLegacyFloat(v).value : null;
}

function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function dateOf(doc: V1Doc): string {
  const raw = doc.data[EXPENSE_DATE_FIELD];
  return normaliseBusinessDate(raw) ?? (typeof raw === 'string' ? raw.trim() : '');
}

interface V1Payment {
  readonly method: string;
  readonly amount: Money | null;
  readonly accountId: string | null;
  readonly cashRequestIds: string[];
  readonly otherType: unknown;
  readonly staffId: string | null;
  readonly staffName: string | null;
  readonly reference: string | null;
  readonly note: string | null;
  readonly accountName: string | null;
  /** True when the v1 amount had a fraction of a centavo. */
  readonly subCentavo: boolean;
  /** The document names a cash request no payment names while 2+ payments exist: which payment used it is unknown. */
  readonly ambiguousDocCashRequest: boolean;
}

function requestIdsOf(v: Readonly<Record<string, unknown>>): string[] {
  return [...(Array.isArray(v['cashRequestIds']) ? (v['cashRequestIds'] as unknown[]) : []), v['cashRequestId']].map(text).filter((x): x is string => x !== null);
}

function paymentsOf(data: Readonly<Record<string, unknown>>): V1Payment[] | null {
  const raw = data['payments'];
  if (!Array.isArray(raw) || raw.length === 0) return null;
  // v1 names a request on the document as well as on the payment, often twice.
  const docLevel = [...new Set(requestIdsOf(data))];
  const rows = raw.map((p) => (p && typeof p === 'object' ? p : {}) as Record<string, unknown>);
  const named = new Set(rows.flatMap(requestIdsOf));
  const ambiguous = rows.length > 1 && docLevel.some((id) => !named.has(id));
  return rows.map((row): V1Payment => {
    const ids = requestIdsOf(row);
    return { method: typeof row['method'] === 'string' ? row['method'].trim() : '', amount: moneyOf(row['amount']), accountId: text(row['accountId']), cashRequestIds: ids.length > 0 ? ids : raw.length === 1 ? docLevel : [], otherType: row['otherType'], staffId: text(row['staffId']), staffName: text(row['staffName']), reference: text(row['referenceNo']) ?? text(row['reference']), note: text(row['note']), accountName: text(row['accountName']) ?? text(row['account']), subCentavo: typeof row['amount'] === 'number' && Number.isFinite(row['amount']) ? moneyFromLegacyFloat(row['amount']).rounded : false, ambiguousDocCashRequest: ambiguous };
  });
}

const NO_PARTICULARS = 'No particulars (old system)';
const GAP_RECEIPT = 'gap.receiptId (no supplier invoice)';

export const expenseKind: ReplayKind = {
  kind: 'expense',
  label: 'Expenses',
  order: 40,

  listV1(lister: V1Lister, store: ReplayStore, from: string, to: string): Promise<V1Doc[]> {
    if (!lister.listByField) throw refuse('replay: the v1 reader cannot list documents by a field', 'The old ERP reader cannot list documents by a field, which expenses need.');
    const listByField = lister.listByField.bind(lister);
    const path = `stores/${store.v1StoreId}/expenses`;
    return dateTypeProblem(lister, path, EXPENSE_DATE_FIELD, 'expense', 'expenses').then((problem) => {
      if (problem) throw refuse(`replay: ${EXPENSE_DATE_FIELD} is not stored as text (${path})`, problem);
      return listByField(path, EXPENSE_DATE_FIELD, from, to);
    });
  },

  v1Amount(doc) {
    if (classifyExpense(doc.data).voided) return null;
    return moneyOf(doc.data['totalAmount']);
  },

  v1BusinessDate: dateOf,

  async land(tx: Tx, actor: Actor, store: ReplayStore, doc: V1Doc, _ctx: ReplayContext): Promise<Landed | Refused> {
    void _ctx;
    const data = doc.data;
    const verdict = classifyExpense(data);
    if (verdict.voided) return { refused: `${VOIDED_IN_V1}${verdict.voidReason ? ` (${verdict.voidReason})` : ''}: v2 keeps no live expense for it` };
    if (verdict.unknown.length > 0) return { refused: `unknown v1 field ${verdict.unknown.join(', ')}` };
    if (verdict.status && !['posted', 'approved', 'pending'].includes(verdict.status)) return { refused: `unknown v1 status ${JSON.stringify(verdict.status)}` };

    const dayKey = normaliseBusinessDate(data[EXPENSE_DATE_FIELD]);
    if (!dayKey) return { refused: 'date is not a real date' };
    const total = moneyOf(data['totalAmount']);
    if (total === null || compare(total, ZERO) <= 0) return { refused: 'total must be greater than zero' };
    const pesos = String(total);

    const payments = paymentsOf(data);
    if (!payments) return { refused: 'v1 recorded no payment on this expense' };
    for (const p of payments) {
      if (p.method === 'other') {
        const sys = systemOtherKind(p.otherType);
        if (sys) return { refused: `re-made by a v2 job: v1 wrote this ${sys} entry itself and v2's own ${sys} job makes it` };
        return { refused: "'Other' is no longer a payment method. Choose how the money actually left: cash, online, credit or reimbursable.", v1Checks: { 'gap.other payment (not a v1 system entry)': pesos } };
      }
      if (p.method === 'ar_collection') {
        const customers = await masterLinksRepo.linksFor(tx, actor.orgId, 'customer');
        const v1Supplier = text(data['supplierId']);
        const settled = data['channelSettlementId'] || data['settlementId'] || (v1Supplier && accountLinkFor(customers, v1Supplier, store.v1StoreId));
        return settled
          ? { refused: 'belongs to the channel settlement: the platform fee is recorded there, not as an expense' }
          : { refused: 'That payment method is no longer used. A platform fee is recorded on the channel settlement.', v1Checks: { 'gap.ar_collection payment (no settlement)': pesos } };
      }
      if (!LIVE_METHODS.includes(p.method)) return { refused: `unknown v1 payment method ${JSON.stringify(p.method)}` };
      if (p.amount === null || compare(p.amount, ZERO) <= 0) return { refused: 'a payment amount must be greater than zero' };
    }
    if (payments.some((p) => p.ambiguousDocCashRequest)) return { refused: 'v1 names a cash request on this expense but not which payment used it' };
    const paid = add(...payments.map((p) => p.amount!));
    if (compare(paid, total) !== 0) return { refused: `payments (₱${String(paid)}) do not add up to the total (₱${pesos})` };

    // The invoice (Q3): no receipt, no expense.
    const receiptId = text(data['receiptId']);
    if (!receiptId) return { refused: 'no supplier invoice: v1 recorded this spend without one', v1Checks: { [GAP_RECEIPT]: pesos } };
    const invoiceLink = await v1ReplayRepo.getLink(tx, actor.orgId, 'supplier_invoice', `stores/${store.v1StoreId}/receipts/${receiptId}`);
    if (!invoiceLink || invoiceLink.state !== 'landed' || !invoiceLink.v2Id) return { refused: `${WAIT_INVOICE}: run the supplier invoices first` };
    const invoice = await apRepo.getSupplierInvoiceById(tx, actor.orgId, invoiceLink.v2Id);
    if (!invoice || invoice.status === 'voided') return { refused: 'its invoice is voided in v2' };
    if (invoice.invoiceDate !== dayKey) return { refused: `v1 dated this ${dayKey} but its invoice is dated ${invoice.invoiceDate}` };

    const v1Supplier = text(data['supplierId']);
    if (v1Supplier) {
      const supplierLink = accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'supplier'), v1Supplier, store.v1StoreId);
      if (supplierLink && supplierLink.v2Id !== invoice.supplierId) return { refused: "supplier differs from its invoice's supplier" };
      if (!supplierLink) {
        const customer = accountLinkFor(await masterLinksRepo.linksFor(tx, actor.orgId, 'customer'), v1Supplier, store.v1StoreId);
        if (customer) return { refused: 'belongs to the channel settlement: channel-settlement expense (its supplier id is an AR customer)' };
        return { refused: `supplier ${text(data['supplierName']) ?? v1Supplier} is not linked to a v2 supplier` };
      }
    }

    // Category: the group is v1's snapshot, the category the exact name.
    const group = text(data['expenseEntryGroup']);
    const categoryName = text(data['category']);
    if (!group || !categoryName) return { refused: 'v1 names no category or group for this expense', v1Checks: { 'gap.category (not in v2)': pesos } };
    const category = group === 'OTHERS' ? undefined : await v1ReplayRepo.expenseCategoryByName(tx, actor.orgId, categoryName);
    if (!category || category.group !== group) return { refused: `category ${group}/${categoryName} is not in v2`, v1Checks: { 'gap.category (not in v2)': pesos } };
    const particulars = text(data['particulars']) ?? NO_PARTICULARS;

    // Where the money came from.
    const accounts = await moneyAccountsRepo.listMoneyAccounts(tx, actor.orgId, { storeId: store.storeId });
    const oneAccount = (custodian: 'cashier' | 'office', label: string): { id: string } | string => {
      const found = accounts.filter((a) => a.instrument === 'cash' && a.custodian === custodian);
      if (found.length === 1) return found[0]!;
      return `${store.name} has ${found.length} ${label} cash accounts in v2, so the replay cannot tell which one the cash left from`;
    };
    const moneyLinks = await masterLinksRepo.linksFor(tx, actor.orgId, 'money_account');
    const personLinks = await masterLinksRepo.linksFor(tx, actor.orgId, 'person');
    const mapped: CreateExpensePaymentInput[] = [];
    for (const p of payments) {
      const amount = String(p.amount!);
      if (p.method === 'cash') {
        if (p.cashRequestIds.length > 1) return { refused: 'one payment draws on several cash requests, which v2 takes one at a time' };
        if (p.cashRequestIds.length === 1) {
          const request = await v1ReplayRepo.getLink(tx, actor.orgId, 'cash_request', `stores/${store.v1StoreId}/cashRequests/${p.cashRequestIds[0]}`);
          if (!request || request.state !== 'landed' || !request.v2Id) return { refused: `${WAIT_CASH_REQUEST}: run the cash requests first` };
          const float = await v1FundingAccount(tx, actor, store, { v1Account: null, method: 'cash', fromFloat: true });
          if ('refused' in float) return float;
          mapped.push({ method: 'cash', amount, moneyAccountId: float.moneyAccountId, cashRequestId: request.v2Id });
          continue;
        }
        if (p.accountId === 'staff') return { refused: 'paid from a cash request float but names no request' };
        const linked = p.accountId && p.accountId !== 'office' ? accountLinkFor(moneyLinks, p.accountId, store.v1StoreId) : undefined;
        if (linked) {
          mapped.push({ method: 'cash', amount, moneyAccountId: linked.v2Id });
        } else if (p.accountId && !['cashier', 'cash__cashier', 'office', 'cash__office'].includes(p.accountId)) {
          return { refused: `money account not linked: v1 account ${p.accountId} has no v2 money account` };
        } else {
          const acct = oneAccount(p.accountId?.endsWith('office') ? 'office' : 'cashier', p.accountId?.endsWith('office') ? 'office' : 'cashier');
          if (typeof acct === 'string') return { refused: acct };
          mapped.push({ method: 'cash', amount, moneyAccountId: acct.id });
        }
      } else if (p.method === 'online') {
        if (!p.accountId) return { refused: 'an online payment names no account in v1, and v2 needs the wallet it left' };
        const link = accountLinkFor(moneyLinks, p.accountId, store.v1StoreId);
        if (!link) return { refused: `v1 account ${p.accountId} is not linked to a v2 money account` };
        mapped.push({ method: 'online', amount, moneyAccountId: link.v2Id });
      } else if (p.method === 'credit') {
        mapped.push({ method: 'credit', amount });
      } else {
        if (!p.staffId) return { refused: 'a reimbursable payment names no person in v1' };
        const person = personLinks.find((l) => l.v1Id === p.staffId);
        if (!person) return { refused: `v1 staff ${p.staffName ?? p.staffId} is not linked to a v2 person` };
        mapped.push({ method: 'reimbursable', amount, staffId: person.v2Id });
      }
    }

    const subCentavo = moneyFromLegacyFloat(data['totalAmount'] as number).rounded || payments.some((p) => p.subCentavo);
    const paymentNotes = payments.map((p, i) => ({ i, ...(p.reference ? { reference: p.reference } : {}), ...(p.note ? { note: p.note } : {}), ...(p.accountName ? { accountName: p.accountName } : {}) })).filter((x) => Object.keys(x).length > 1);

    const made = await createExpense(tx, actor, {
      storeId: store.storeId,
      businessDate: invoice.invoiceDate,
      categoryId: category.id,
      supplierId: invoice.supplierId,
      supplierInvoiceId: invoice.id,
      ownerId: null,
      particulars,
      payments: mapped,
      requireItemised: false,
      // T-808: copied from v1, so it already happened; a cap never refuses it.
      budgetBlock: false,
    });

    // Post in the same transaction when the invoice is verified. PERSONAL spending names no owner in v1: it stays a draft until a person picks one (Ian, Q5).
    const needsOwner = group === 'PERSONAL';
    let status: 'posted' | 'draft' = 'draft';
    if (invoice.status === 'verified' && !needsOwner) {
      try {
        await approveExpense(tx, actor, made.id, { budgetBlock: false });
        status = 'posted';
      } catch (e) {
        // The domain's own sentence is the refusal (closed month, overdraft, unmapped category ...); the whole record rolls back.
        if (e instanceof RefusalError) return { refused: e.userMessage };
        const message = e instanceof Error ? (e as { userMessage?: unknown }).userMessage : undefined;
        if (typeof message === 'string' && message.trim() !== '') return { refused: message };
        throw e;
      }
    }

    await auditLogRepo.append(tx, actor.orgId, {
      actorPersonId: actor.personId,
      action: 'replay.expense_landed',
      storeId: store.storeId,
      entityId: made.id,
      before: null,
      after: { v1Path: doc.path, businessDate: dayKey, v1Total: pesos, status, ...(paymentNotes.length ? { v1PaymentNotes: paymentNotes } : {}), invoiceId: invoice.id, ownerNeeded: needsOwner, v1Kept: verdict.kept },
      source: 'manual',
    });

    return {
      v2Table: 'expenses',
      v2Id: made.id,
      v1Checks: { ...verdict.checks, receiptId, v1Group: group, v1Category: categoryName, v2Status: status, ...(needsOwner ? { ownerNeeded: true } : {}), ...(paymentNotes.length ? { v1PaymentNotes: paymentNotes } : {}), ...(subCentavo ? { [SUB_CENTAVO_FLAG]: true } : {}) },
    };
  },

  v2Totals(tx, orgId, input) {
    return v1ReplayRepo.expenseTotalsOfLinks(tx, orgId, input);
  },

  async wipe(tx: Tx, actor: Actor, link: V1ReplayLinkRow, runId: string) {
    if (link.v2Table !== 'expenses' || !link.v2Id) return { blocked: 'the link does not name an expense' };
    const expense = await expensesRepo.getExpenseById(tx, actor.orgId, link.v2Id);
    if (!expense || expense.status === 'voided') return 'wiped'; // nothing left to take back
    if (expense.createdBy !== actor.personId) return { blocked: 'that expense was not created by the replay, so it is left alone' };
    // A person who approved the draft has acted on it: it is theirs now.
    if (expense.approvedBy !== null && expense.approvedBy !== actor.personId) return { blocked: 'a person approved that expense after the replay, so it is left alone' };
    if (expense.status !== 'draft' && expense.status !== 'posted') return { blocked: `that expense is ${expense.status}, so it is left alone` };
    try {
      if (expense.status === 'draft') await deleteExpenseDraft(tx, actor, expense.id);
      else await voidExpense(tx, actor, expense.id, `Withdrawn by the v1 replay wipe (run ${runId})`);
    } catch (e) {
      if (e instanceof RefusalError) return { blocked: e.userMessage };
      throw e;
    }
    return 'wiped';
  },
};
