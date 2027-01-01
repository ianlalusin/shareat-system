// busiest-first: exempt (the busy cards, Lines to Payments, are single column; the header pair is setup). (T-683)
import { accountLabel } from '@/lib/account-label';
import { notFound } from 'next/navigation';
import { authorize, heldCapabilities, can } from '@shareat/auth';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { compare, money, subtract, ZERO } from '@shareat/core/money';
import { expensesRepo, apRepo, filesRepo } from '@shareat/db';
import { errorFields, logger } from '@shareat/core/logger';
import { previewInvoiceDrafts } from '@shareat/domain';
import { buildDraftsFacts, buildReceiptFacts, buildVerifySupplierFacts } from '@shareat/domain/business-rules';
import { canViewPhoto, photoKinds } from '../../../../lib/photo-link';
import { peso } from '../../../../lib/format';
import { requirePageAccess } from '@/lib/page-access';
import { canAct } from '@/lib/action-access';
import { ActionGate } from '@/components/ActionGate';
import { canReadAtStore } from '@/lib/can-read-at-store';
import { verifyInvoiceAction, voidInvoiceAction, setInvoiceLinesAction, voidPaymentAction, recordInvoiceExpenseAction } from '../../actions';
import { AP_STORE_CAPABILITIES, getInvoice, getSupplier, listCategoriesGrouped, itemPickerFor, invoiceLines, INVOICE_LINE_ROWS } from '../../lib';
import { withOrgPrincipal } from '../../../expenses/lib';
import { canOverrideClosedMonth } from '../../../expenses/reimbursements/lib';
import { closedMonthOf, closedMonths } from '../../../../lib/period-override';
import { ClosedMonthOverride } from '@/components/ClosedMonthOverride';
import { loadMoneyLines } from '@/lib/money-lines/load';
import { hasLeft } from '@/components/expenses/parts-types';
import { InvoicePartsPicker } from '@/components/expenses/InvoicePartsPicker';
import { InvoiceBatchRecord } from '@/components/expenses/InvoiceBatchRecord';
import { invoicePartsView } from '../../../expenses/parts-view';
import { recordInvoiceExpensesBatchAction } from '../../../expenses/actions';
import { Page } from '@/components/shell/Page';
import { CheckedForm, EditableRecord, FieldCheck, RuleCheck } from '@/components/forms';
import {
  INVOICE_EXPENSE_RULES,
  INVOICE_VERIFY_RULES,
  INVOICE_VOID_RULES,
  PAYMENT_VOID_RULES,
  nativeAttrs,
  type FieldRule,
} from '@shareat/domain/field-rules';
import { ACTION_LINK, NAV_LINK } from '@/components/action-link';
import { PhotoThumb } from '@/components/upload/PhotoThumb';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Badge, ConfirmDestructive, FlashBanner, Input, LinkRow, NumTd, RowLink, Select, SignalTip, Table, Td, Th, FormModal, DialogActions } from '@/components/ui';
import { PageDescription } from '@/components/shell/PageDescription';
import { withFlash } from '@/lib/flash';
import { typedFor, type TypedView } from '@/lib/keep-typing';
import { INVOICE_LINES, VERIFY_INVOICE } from '../../typed-forms';

export const metadata = { title: 'Supplier invoice — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  warning?: string;
}

export default async function InvoiceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/ap/invoices/${id}`);
  if (refusal) return refusal;
  const orgId = actor.orgId;

  const invoice = await getInvoice(orgId, id);
  // T-577 (DEF-834): an invoice outside the viewer's stores is the same not-found as a forged id.
  if (!invoice || !(await withOrgPrincipal(orgId, (tx) => canReadAtStore(tx, actor, invoice.storeId, AP_STORE_CAPABILITIES)))) notFound();
  const supplier = await getSupplier(orgId, invoice.supplierId);

  const [capacity, linkedExpenses, categories, moneyLines] = await Promise.all([
    withOrgPrincipal(orgId, (tx) => apRepo.capacityOf(tx, orgId, id)),
    // T-737 S2: this invoice's expenses, found in the database (it used to read the newest 500 of the whole org and filter, so an older bill lost its expenses).
    withOrgPrincipal(orgId, (tx) => expensesRepo.listExpenses(tx, { orgId, supplierInvoiceId: id, limit: 500 })),
    listCategoriesGrouped(orgId),
    loadMoneyLines(orgId, invoice.storeId, actor),
  ]);

  // ⚠️ `remaining >= 1` is load-bearing for C1 below, not just a display gate: a fully paid
  // invoice (remaining 0.00) would seed a Credit initialLine of 0.00, and T-353 marks an initial
  // line touched immediately, so "An amount has to be above zero." would paint on first render —
  // DEF-484's shape, reintroduced by this form's own default.
  // T-502 section 12: the bill's parts (its lines grouped by category, plus Uncategorised and Fees) and what is left under each. They feed
  // the "Record expenses" batch below and the part select in "+ Record expense".
  const partsView = await invoicePartsView(orgId, id, categories);
  const hasRoom = partsView.itemised && !partsView.linesExceedTotal && partsView.parts.some((p) => hasLeft(p.left));
  const canBatch =
    invoice.status !== 'voided' &&
    hasRoom &&
    (await withOrgPrincipal(orgId, async (tx) => {
      if (!(await can(tx, actor, 'create_expense', { storeId: invoice.storeId }))) return false;
      return invoice.status !== 'verified' || (await can(tx, actor, 'approve_expense', { storeId: invoice.storeId }));
    }));
  const may = await withOrgPrincipal(orgId, async (tx) => ({
    editLines: await canAct(tx, actor, 'ap/actions.ts:setInvoiceLinesAction', invoice.storeId),
    verify: await canAct(tx, actor, 'ap/actions.ts:verifyInvoiceAction', invoice.storeId),
    recordExpense: await canAct(tx, actor, 'ap/actions.ts:recordInvoiceExpenseAction', invoice.storeId),
    voidInvoice: await canAct(tx, actor, 'ap/actions.ts:voidInvoiceAction', invoice.storeId),
  }));
  const canRecord = invoice.status === 'verified' && Number(capacity?.remaining ?? 0) >= 1 && may.recordExpense;
  // C1 (Ian, bible row 247): a supplier WITH terms defaults the payment to Credit - the part picker does that (creditFirst) now that
  // the amount follows the part chosen (T-502 section 12).

  // ⭐ T-196 §6 — what verifying is about to POST. Oldest first, matching verifyInvoice's own
  // posting order (apRepo.liveExpensesForInvoice) exactly, so the running total on screen is the
  // running total the cascade will actually produce.
  const draftExpenses = linkedExpenses
    .filter((e) => e.status === 'draft')
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  // T-475 S1 (V3-V5): the facts the verify form's live lines read, for a PENDING invoice only. V5 is the shared approval evaluator
  // (`previewInvoiceDrafts` = `gatherApprovalFacts` + `approvalVerdict` per draft, draws summed across drafts, oldest first): it
  // reads without locking and asks `can()`, never `authorize()`, so a page view writes no denial row.
  const verifyFacts =
    invoice.status === 'pending'
      ? await withOrgPrincipal(orgId, async (tx) => {
        // Blocker sentences can name drawer balances and cash-request holders: only someone who may verify here sees them (can(), no denial row).
        if (!(await can(tx, actor, 'verify_supplier_invoice', { storeId: invoice.storeId }))) return null;
        return {
          supplier: supplier ? buildVerifySupplierFacts(supplier) : undefined,
          receipt: buildReceiptFacts({
            counterpartyStoreId: supplier?.counterpartyStoreId ?? null,
            receiptFileId: invoice.receiptFileId ?? null,
            invoiceStoreId: invoice.storeId,
            file: invoice.receiptFileId ? await filesRepo.getById(tx, orgId, invoice.receiptFileId) : null,
          }),
          // A preview that cannot be read gives NO verdict (the server re-checks every verify); it never takes the page down.
          drafts: buildDraftsFacts(draftExpenses.length > 0 ? await previewInvoiceDrafts(tx, actor, id).catch((err: unknown) => {
            logger.error({ ...errorFields(err), invoiceId: id }, 'ap invoice: the draft preview failed');
            return null;
          }) : []),
        };
      })
      : null;
  const typedVerify = typedFor(sp, VERIFY_INVOICE, invoice.id, actor.personId);
  const typedField = (name: string): string | undefined => {
    const v = typedVerify?.kind === 'typed' ? typedVerify.fields[name] : undefined;
    return Array.isArray(v) ? v[0] : v;
  };

  // T-376 S1 (DEF-581), R6 - the closed-month override, for a holder only, and only where it would be used: the
  // verify form (pending, with at least one draft to post) and the record form (canRecord). One lookup.
  const needsOverride = (invoice.status === 'pending' && draftExpenses.length > 0) || canRecord;
  const closedMonth =
    needsOverride && (await canOverrideClosedMonth(actor))
      ? closedMonthOf(await closedMonths(orgId), invoice.invoiceDate)
      : undefined;

  // T-369 S0 (DEF-550) - the payments that paid this bill, and where the viewer may void them. The
  // domain re-checks everything on submit; this only decides what is OFFERED (bible row 262: a
  // money control renders only where it can be used). `heldCapabilities` is store-blind, so each
  // store is probed with the real `authorize()`: `record_ap_payment` at the payment's store, and
  // `transfer_funds` at the money account's store when that is a different one.
  const payments = await withOrgPrincipal(orgId, (tx) => apRepo.paymentsForInvoice(tx, orgId, id));
  const postedPayments = payments.filter((p) => p.status === 'posted');
  const canVoid = await withOrgPrincipal(orgId, async (tx) => {
    const ok = new Set<string>();
    if (postedPayments.length === 0) return ok;
    const held = await heldCapabilities(tx, actor);
    if (!held.has('record_ap_payment')) return ok;
    const probe = (capability: 'record_ap_payment' | 'transfer_funds', storeId: string) => can(tx, actor, capability, { storeId });
    for (const p of postedPayments) {
      if (!(await probe('record_ap_payment', p.storeId))) continue;
      if (p.moneyAccountStoreId !== p.storeId && !(await probe('transfer_funds', p.moneyAccountStoreId))) continue;
      ok.add(p.paymentId);
    }
    return ok;
  });
  // The photo link is drawn only for someone who can actually open it (the same check the route makes).
  const canViewReceipt = await canViewPhoto(actor, invoice.receiptFileId);
  const receiptKind = canViewReceipt && invoice.receiptFileId ? ((await photoKinds(actor, [invoice.receiptFileId])).get(invoice.receiptFileId) ?? 'image') : 'image';
  // T-432 ruling 7 - "Pay this bill": only a booked bill with open items, and only for someone who may pay at its store.
  const canPayBill =
    invoice.status === 'verified' &&
    (await withOrgPrincipal(orgId, async (tx) => {
      const open = await apRepo.openItems(tx, orgId, invoice.supplierId, invoice.storeId);
      if (!open.some((i) => i.supplierInvoiceId === invoice.id && compare(money(i.outstanding), ZERO) > 0)) return false;
      return can(tx, actor, 'record_ap_payment', { storeId: invoice.storeId });
    }));
  const today = toBusinessDate();
  const billName = (b: { invoiceId: string; invoiceNo: string | null }) => b.invoiceNo ?? b.invoiceId.slice(0, 8);

  
  // ⭐ T-147: what this supplier has billed before comes first in the picker.
  const picker = await itemPickerFor(orgId, invoice.supplierId);
  const existingLines = await invoiceLines(orgId, invoice.id);
  // T-379 S3b (DEF-569) - the lines are checked against the GOODS: the total less both fees, in exact money.
  const deliveryFee = money(invoice.deliveryFee ?? '0');
  const otherFees = money(invoice.otherFees ?? '0');
  const goodsTotal = subtract(subtract(money(invoice.totalAmount), deliveryFee), otherFees);

return (
    <Page view="detail" sectioned density="table">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
        <div>
          <a data-screen-return href="/ap" className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}>
            Accounts payable
          </a>
          <h1 className="mt-1 text-2xl font-semibold">
            {supplier?.name ?? invoice.supplierId} — {invoice.invoiceNo ?? id.slice(0, 8)}
          </h1>
          <PageDescription>
            {formatBusinessDayLong(invoice.invoiceDate)}
            {invoice.dueDate ? ` · due ${formatBusinessDayLong(invoice.dueDate)}` : ''}
          </PageDescription>
        </div>
        <div className="w-full sm:w-auto sm:text-right">
          <span className="inline-flex flex-wrap items-center gap-2 sm:justify-end">
            <Badge status={invoice.status} />
            {invoice.selfVerified && <Badge tone="warning" label="Verified by its own creator" />}
          </span>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{peso(invoice.totalAmount)}</p>
          {(compare(deliveryFee, ZERO) !== 0 || compare(otherFees, ZERO) !== 0) && (
            <dl className="mt-1 space-y-0.5 text-sm text-neutral-500 dark:text-neutral-400">
              {compare(deliveryFee, ZERO) !== 0 && <Row label="Delivery fee" value={peso(deliveryFee)} />}
              {compare(otherFees, ZERO) !== 0 && <Row label="Other fees" value={peso(otherFees)} />}
            </dl>
          )}
          {/* T-408 R5 - what was stored, read-only. A figure is shown only when one was typed: nothing is computed here. */}
          <dl className="mt-1 space-y-0.5 text-sm text-neutral-500 dark:text-neutral-400">
            <Row label="VAT type" value={invoice.vatType ? VAT_TYPE_LABEL[invoice.vatType] : 'Not recorded'} />
            {invoice.vatAmount != null && <Row label="VAT amount" value={peso(invoice.vatAmount)} />}
            <Row label="Official receipt" value={invoice.isOfficialReceipt ? 'Yes' : 'No'} />
          </dl>
        </div>
      </div>

      <FlashBanner flash={sp} />

      {(canPayBill || canRecord) && (
        <div className="flex flex-wrap items-center gap-2">
          {canPayBill && (
            <a href={`/ap/suppliers/${invoice.supplierId}?store=${invoice.storeId}&bill=${invoice.id}`} className={ACTION_LINK}>
              Pay this bill
            </a>
          )}
          {canRecord && (
            <FormModal
              trigger="+ Record expense"
              title="Record an expense against this invoice"
              size="lg"
              description="Posts straight away. Verifying the invoice was the approval."
            >
              <CheckedForm rules={INVOICE_EXPENSE_RULES} action={recordInvoiceExpenseAction} className="space-y-4">
                <input type="hidden" name="returnTo" value={`/ap/invoices/${invoice.id}`} />
                <input type="hidden" name="supplierInvoiceId" value={invoice.id} />
                <input type="hidden" name="storeId" value={invoice.storeId} />
                {/* T-502 section 12: pick WHICH PART of the bill; it pre-fills the particulars and the first payment. */}
                <InvoicePartsPicker
                  views={{ [invoice.id]: partsView }}
                  categories={categories}
                  fixedInvoiceId={invoice.id}
                  particularsRule={INVOICE_EXPENSE_RULES.particulars}
                  payments={{
                    moneyLines: {
                      sources: moneyLines.sources,
                      otherStoreSources: moneyLines.otherStoreSources,
                      storeNames: moneyLines.storeNames,
                      staff: moneyLines.staff,
                    },
                    invoices: {
                      [invoice.id]: { supplierId: invoice.supplierId, supplierName: supplier?.name ?? '', creditTermsDays: supplier?.creditTermsDays ?? null },
                    },
                    creditFirst: true,
                  }}
                />
                {closedMonth && (
                  <>
                    <input type="hidden" name="invoiceDate" value={invoice.invoiceDate} />
                    <ClosedMonthOverride closedMonths={[closedMonth]} dateFieldName="invoiceDate" initialDate={invoice.invoiceDate} />
                  </>
                )}
                <DialogActions>
                  <SubmitButton variant="primary" pendingLabel="Saving…">
                    Record expense
                  </SubmitButton>
                </DialogActions>
              </CheckedForm>
            </FormModal>
          )}
        </div>
      )}

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <h2 className="mb-4 font-medium">Recording capacity</h2>
          <dl className="space-y-2">
            <Row label="Total" value={peso(capacity?.totalAmount ?? invoice.totalAmount)} />
            <Row label="Recorded" value={peso(capacity?.recorded ?? '0.00')} />
            <Row label="Remaining" value={peso(capacity?.remaining ?? invoice.totalAmount)} />
          </dl>
        </div>
        <div className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
          <h2 className="mb-4 font-medium">Evidence</h2>
          {invoice.receiptFileId ? (
            <div className="text-success">
              Photo attached{' '}
              {canViewReceipt && (
                <PhotoThumb purpose="receipt_photo" label="Receipt photo" existing={{ fileId: invoice.receiptFileId, kind: receiptKind }} size="sm" />
              )}
            </div>
          ) : (
            <span className="text-warning-ink">No photo yet. One is needed to verify.</span>
          )}
        </div>
      </section>


      {invoice.status === 'pending' && may.editLines && (
        <section className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">
            What was on this bill
            <SignalTip kind="note" label="What was on this bill">
              <span className="block">Quantity and unit price are in the unit the supplier billed.</span>
              <span className="block">If they sell by the case, enter cases &mdash; then set &ldquo;per unit&rdquo; to how many of the item&rsquo;s own unit are in one, so ₱/kg stays comparable across suppliers.</span>
            </SignalTip>
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            List the items before verifying. Ticking &ldquo;right items, right price&rdquo; only
            means something if the items are on record. Lines must add up to{' '}
            <strong>{peso(goodsTotal)}</strong>
            {compare(deliveryFee, ZERO) !== 0 || compare(otherFees, ZERO) !== 0
              ? ' (the total less the delivery and other fees, which are not lines)'
              : ''}
            . Leave them blank for a bill with no
            itemised detail (a utility bill), and the invoice still works.
          </p>
          <LinesShell
            saved={existingLines.length > 0}
            invoiceId={invoice.id}
            typed={typedFor(sp, INVOICE_LINES, invoice.id, actor.personId)}
          >
            <div className="space-y-2">
            {Array.from({ length: INVOICE_LINE_ROWS }, (_, n) => n + 1).map((i) => {
              const prior = existingLines[i - 1];
              return (
                <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                  <Select
                    name={`line${i}_itemId`}
                    defaultValue={prior?.itemId ?? ''}
                    className="w-full col-span-2"
                  >
                    <option value="">&mdash;</option>
                    {picker.known.length > 0 && (
                      <optgroup label="Billed by this supplier before">
                        {picker.known.map((k) => (
                          <option key={k.itemId} value={k.itemId}>
                            {k.itemName} ({k.baseUnit})
                            {k.source === 'observed' ? ` · ${k.timesBilled}×` : ' · declared'}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Everything else">
                      {picker.others.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} ({o.baseUnit})
                        </option>
                      ))}
                    </optgroup>
                  </Select>
                  <input
                    name={`line${i}_quantity`}
                    inputMode="decimal"
                    placeholder="qty"
                    defaultValue={prior?.quantity ?? ''}
                    className={FIELD}
                  />
                  <Select name={`line${i}_purchaseUnit`} defaultValue={prior?.purchaseUnit ?? 'pcs'} className="w-full">
                    {['pcs', 'kg', 'g', 'ltr', 'ml', 'roll', 'box', 'pack', 'case', 'sack', 'tray', 'dozen'].map((u) => (
                      <option key={u} value={u}>{u}</option>
                    ))}
                  </Select>
                  <input
                    name={`line${i}_conversionFactor`}
                    inputMode="decimal"
                    placeholder="per unit"
                    defaultValue={prior?.conversionFactor ?? '1'}
                    className={FIELD}
                  />
                  <input
                    name={`line${i}_unitPrice`}
                    inputMode="decimal"
                    placeholder="₱ each"
                    defaultValue={prior?.unitPrice ?? ''}
                    className={FIELD}
                  />
                </div>
              );
            })}
            </div>
          </LinesShell>
        </section>
      )}

      {existingLines.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Lines</h2>
          <Table label="Invoice lines" className="min-w-[560px]">
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Billed</Th>
                <Th numeric>Per base unit</Th>
                <Th numeric>Total</Th>
              </tr>
            </thead>
            <tbody>
              {existingLines.map((l) => (
                <LinkRow key={l.id}>
                  <Td>
                    <RowLink href={`/items/${l.itemId}`}>{l.itemName}</RowLink>
                  </Td>
                  <Td className="text-neutral-500 dark:text-neutral-400">
                    {l.quantity} {l.purchaseUnit} @ {peso(l.unitPrice)}
                  </Td>
                  <NumTd className="font-mono">
                    {peso(Number(l.basePrice).toFixed(2))}/{l.baseUnit}
                  </NumTd>
                  <NumTd className="font-mono">{peso(l.lineTotal)}</NumTd>
                </LinkRow>
              ))}
            </tbody>
          </Table>
        </section>
      )}

      {invoice.status === 'pending' && draftExpenses.length > 0 && (
        <section className="space-y-2 rounded-lg border border-warning p-4">
          <h2 className="font-medium">
            What verifying will post
            <SignalTip kind="note" label="What verifying will post">
              <span className="block">Verifying also confirms the paper is genuine.</span>
              <span className="block">Check each category too: food, supplies and owner&rsquo;s drawings are taxed differently.</span>
            </SignalTip>
          </h2>
          <p className="text-xs text-neutral-600 dark:text-neutral-400">Verifying posts these draft expenses straight away.</p>
          {/* The kit Table names the phone card (title, subtitle, two figures); a raw table collapsed to one-letter columns at 390. */}
          <Table label="What verifying will post" card={{ title: 'Category', subtitle: 'Particulars', keys: ['Amount', 'Running total'] }}>
              <thead>
                <tr>
                  <Th>Category</Th>
                  <Th>Account</Th>
                  <Th>Particulars</Th>
                  <Th numeric>Amount</Th>
                  <Th numeric>Running total</Th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  let running = 0;
                  return draftExpenses.map((e) => {
                    const cat = categoryById.get(e.categoryId);
                    running += Number(e.totalAmount);
                    return (
                      <LinkRow key={e.id} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                        <Td>
                          <RowLink href={`/expenses/${e.id}`}>{cat?.category ?? e.categoryId}</RowLink>
                        </Td>
                        <Td className="text-xs text-muted">
                          {cat?.accountCode ? accountLabel(cat.accountCode) : <span className="text-danger">No account set. Verifying will be blocked.</span>}
                        </Td>
                        <Td>
                          {e.particulars}
                        </Td>
                        <NumTd>{peso(e.totalAmount)}</NumTd>
                        <NumTd>{peso(running.toFixed(2))}</NumTd>
                      </LinkRow>
                    );
                  });
                })()}
              </tbody>
          </Table>
        </section>
      )}

      <ActionGate allowed={invoice.status === 'pending' && may.verify}>
        <CheckedForm
          rules={INVOICE_VERIFY_RULES}
          action={verifyInvoiceAction}
          pointerSummary
          className="space-y-4 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"
        >
          <input type="hidden" name="invoiceId" value={invoice.id} />
          <h2 className="font-medium">
            Verify this invoice
            <SignalTip kind="note" label="Verify this invoice">
              <span className="block">Check the paper against what was entered, and confirm each part.</span>
              <span className="block">Verifying is the approval &mdash; expenses can be recorded against it the moment you do.</span>
            </SignalTip>
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            <strong>You cannot verify an invoice you logged yourself.</strong>
          </p>
          <div className="space-y-2 text-sm">
            {[
              ['attestSupplier', 'The bill is from the supplier it names'],
              ['attestInvoice', 'Invoice number, date and total match the paper'],
              ['attestItems', 'The items listed are the items received'],
              ['attestPrice', 'The prices charged are the prices agreed'],
            ].map(([name, label]) => (
              <AttestTick key={name} name={name!} label={label!} ticked={typedField(name!) === 'on'} />
            ))}
          </div>
          {closedMonth && draftExpenses.length > 0 && (
            <>
              <input type="hidden" name="invoiceDate" value={invoice.invoiceDate} />
              <ClosedMonthOverride
                closedMonths={[closedMonth]}
                dateFieldName="invoiceDate"
                initialDate={invoice.invoiceDate}
                count={draftExpenses.length}
                defaults={{ confirm: typedField('periodOverrideConfirm') === 'on', reason: typedField('periodOverrideReason'), note: typedField('periodOverrideNote') }}
              />
            </>
          )}
          {/* T-475 S1: the business rules, live. Each prints its own sentence (the same one the server refuses with) and turns Save off. */}
          <RuleCheck id="ap.verify.selfVerify" facts={{ createdByViewer: invoice.createdBy === actor.personId }} />
          <RuleCheck id="ap.verify.attestation" />
          <RuleCheck id="ap.verify.supplierActive" facts={verifyFacts?.supplier} />
          <RuleCheck id="ap.verify.receiptPhoto" facts={verifyFacts?.receipt} />
          <RuleCheck id="ap.verify.draftsWouldPost" facts={verifyFacts?.drafts} />
          <SubmitButton title="Verify: all four checks must be done" aria-label="Verify: all four checks must be done" variant="primary">
            Verify
          </SubmitButton>
        </CheckedForm>
      </ActionGate>

      {linkedExpenses.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Expenses recorded against this invoice</h2>
          <ul className="divide-y divide-neutral-100 rounded-lg border border-neutral-200 text-sm dark:divide-neutral-900 dark:border-neutral-800">
            {linkedExpenses.map((e) => (
              <li key={e.id} className="flex items-center justify-between px-4 py-2">
                <a href={`/expenses/${e.id}`} className="underline hover:no-underline">
                  {e.particulars}
                </a>
                <span className="font-mono tabular-nums">{peso(e.totalAmount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {payments.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">Payments against this bill</h2>
          <Table label="Payments against this bill">
            <thead>
              <tr>
                <Th>Date</Th>
                <Th numeric>Payment</Th>
                <Th numeric>Applied to this bill</Th>
                <Th>From</Th>
                <Th>Reference</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            {payments.map((p) => (
              <tbody key={p.paymentId}>
                <tr>
                  <Td className="font-medium">{formatBusinessDayLong(p.businessDate)}</Td>
                  <NumTd className="font-mono">{peso(p.amount)}</NumTd>
                  <NumTd className="font-mono">{peso(p.appliedHere)}</NumTd>
                  <Td>{p.moneyAccountName}</Td>
                  <Td>{p.referenceNo ?? ''}</Td>
                  <Td className="text-xs text-muted">
                    {p.status === 'voided'
                      ? `Voided — ${p.voidReason ?? 'no reason recorded'}`
                      : p.status === 'posted'
                        ? 'Posted'
                        : p.status}
                  </Td>
                </tr>
                {(p.otherBills.length > 0 || (p.status === 'posted' && canVoid.has(p.paymentId))) && (
                  <tr>
                    <Td colSpan={6} className="!border-t-0 !pt-0">
                      <AlsoPays bills={p.otherBills} billName={billName} />
                      {p.status === 'posted' && canVoid.has(p.paymentId) && (
                        <details>
                          <summary className="inline-flex min-h-[44px] cursor-pointer items-center px-1 text-sm font-medium">
                            Void this payment
                          </summary>
                          <CheckedForm rules={PAYMENT_VOID_RULES} action={voidPaymentAction} quietSummary className="mt-2 space-y-4">
                            <input type="hidden" name="paymentId" value={p.paymentId} />
                            <input type="hidden" name="supplierId" value={p.supplierId} />
                            <input type="hidden" name="invoiceId" value={invoice.id} />
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              The payment is reversed, not deleted, and the bills it paid are owed again.
                              {p.otherBills.length > 0 && ` This also re-opens ${p.otherBills.map(billName).join(', ')}.`}
                            </p>
                            {!p.periodOpen && (
                              <Field
                                label="Reversal date"
                                hint="This payment is in a closed month. The reversal is dated in an open month."
                                rule={PAYMENT_VOID_RULES.voidOn}
                              >
                                {/* Only a closed-month payment shows this box, and then it is required: the rule is optional because a form without the box must still pass. */}
                                <Input type="date" required {...nativeAttrs(PAYMENT_VOID_RULES.voidOn)} defaultValue={today} className="w-full" />
                              </Field>
                            )}
                            <ConfirmDestructive
                              tier="admin-pin"
                              label="Void payment"
                              reason={{ rule: PAYMENT_VOID_RULES.reason }}
                              consequence="Reverses this payment, and the bills it paid are owed again. An administrator must approve with their own PIN."
                            />
                          </CheckedForm>
                        </details>
                      )}
                    </Td>
                  </tr>
                )}
              </tbody>
            ))}
          </Table>
        </section>
      )}

      {canBatch && invoice.status !== 'voided' && (
        <InvoiceBatchRecord
          action={recordInvoiceExpensesBatchAction}
          invoiceId={invoice.id}
          storeId={invoice.storeId}
          supplierId={invoice.supplierId}
          supplierName={supplier?.name ?? null}
          supplierCreditTermsDays={supplier?.creditTermsDays ?? null}
          invoiceStatus={invoice.status as 'pending' | 'verified'}
          view={partsView}
          categories={categories}
          moneyLines={{
            sources: moneyLines.sources,
            otherStoreSources: moneyLines.otherStoreSources,
            storeNames: moneyLines.storeNames,
            staff: moneyLines.staff,
          }}
          returnTo={`/ap/invoices/${invoice.id}`}
        />
      )}

      {invoice.status !== 'voided' && may.voidInvoice && (
        <CheckedForm rules={INVOICE_VOID_RULES} action={voidInvoiceAction} quietSummary className="flex flex-wrap items-end gap-4 rounded-lg border border-danger p-4 text-sm gap-y-2">
          <input type="hidden" name="invoiceId" value={invoice.id} />
          <ConfirmDestructive
            tier="admin-pin"
            label="Void invoice"
            reason={{ rule: INVOICE_VOID_RULES.reason, label: 'Void reason' }}
            consequence="Voids this invoice and reverses every linked expense. An administrator must approve with their own PIN."
          />
        </CheckedForm>
      )}
    </Page>
  );
}

// The three number boxes stay raw <input>s: t343-s5-5t-number-boxes reads their source text. Kit field tokens.
const FIELD = 'w-full rounded-[10px] border border-field-border bg-field px-4 py-2 min-h-11 text-sm text-ink';

function Field({ label, hint, rule, children }: { label: string; hint?: string; rule?: FieldRule; children: React.ReactNode }) {
  const body = (
    <>
      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && <span className="text-xs text-neutral-500 dark:text-neutral-500">{hint}</span>}
    </>
  );
  // T-440: a ruled field puts its live helper line OUTSIDE the label, so the line never joins the accessible name.
  if (!rule) return <label className="flex flex-col gap-1">{body}</label>;
  return (
    <div>
      <label className="flex flex-col gap-1">{body}</label>
      <FieldCheck rule={rule} />
    </div>
  );
}

const VAT_TYPE_LABEL = { vatable: 'Vatable', zero_rated: 'Zero-rated', exempt: 'Exempt', non_vat: 'Non-VAT' } as const;

/** Where the other bills this payment also covers can be opened. A helper, so the table row holds no link of its own. */
function AlsoPays({ bills, billName }: { bills: { invoiceId: string; invoiceNo: string | null }[]; billName: (b: { invoiceId: string; invoiceNo: string | null }) => string }) {
  if (bills.length === 0) return null;
  return (
    <p className="text-xs text-muted">
      Also pays{' '}
      {bills.map((b, i) => (
        <span key={b.invoiceId}>
          {i > 0 && ', '}
          <a href={`/ap/invoices/${b.invoiceId}`} className={ACTION_LINK}>{billName(b)}</a>
        </span>
      ))}
    </p>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="text-right font-mono tabular-nums">{value}</dd>
    </div>
  );
}

/** A2/A6: lines already saved show locked (Edit); an invoice with no lines yet is an add, open, with Save. */
function LinesShell({ saved, invoiceId, typed, children }: { saved: boolean; invoiceId: string; typed: TypedView | null; children: React.ReactNode }) {
  if (saved) {
    return (
      <EditableRecord action={setInvoiceLinesAction} label="invoice lines" hidden={{ invoiceId }} typed={typed}>
        {children}
      </EditableRecord>
    );
  }
  return (
    <form action={setInvoiceLinesAction} className="space-y-2">
      <input type="hidden" name="invoiceId" value={invoiceId} />
      {children}
      <SubmitButton variant="secondary">
        Save
      </SubmitButton>
    </form>
  );
}

/** One attestation tick. T-475 R14: a refused verify reopens with what was ticked still ticked. */
function AttestTick({ name, label, ticked }: { name: string; label: string; ticked: boolean }) {
  return (
    <label className="flex items-start gap-2">
      <input type="checkbox" name={name} defaultChecked={ticked} className="mt-0.5" />
      <span>{label}</span>
    </label>
  );
}
