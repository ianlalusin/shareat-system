import { listActiveCategoriesGrouped } from '../lib';
import { loadMoneyLines } from '@/lib/money-lines/load';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { listOpenInvoicesForPicker, peso } from '../../ap/lib';
import { storePageScope } from '../../../lib/store-scope';
import { createExpenseAction } from '../actions';
import Link from 'next/link';
import { toBusinessDate } from '@shareat/core/datetime';
import { NewDeliveryForm } from '../../inventory/deliveries/NewDeliveryForm';
import { createDeliveryAction } from '../../inventory/deliveries/actions';
import { billFormData, deliveryFormData } from '../../inventory/deliveries/lib';
import { actionsAllowed } from '@/lib/action-access';
import { FILTER_CHIP, FILTER_CHIP_ON } from '@/components/action-link';
import { budgetHintCaps, periodKeyOf, periodLabel } from '@shareat/domain';
import { withOrgPrincipal } from '../lib';
import { BudgetHint } from './BudgetHint';
import { InvoicePartsPicker } from '@/components/expenses/InvoicePartsPicker';
import { invoicePartsView } from '../parts-view';
import { CheckedForm, FieldCheck, RuleCheck } from '@/components/forms';
import { buildNewExpenseFacts } from '@shareat/domain/business-rules';
import { EXPENSE_CREATE_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Page } from '@/components/shell/Page';
import { PageTitle } from '@/components/shell/PageTitle';
import { withFlash } from '@/lib/flash';
import { typedFor } from '@/lib/keep-typing';
import type { MoneyLine } from '@shareat/domain/money-lines';
import { EXPENSE_NEW } from '../typed-forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Banner, FlashBanner, FormGrid, Select } from '@/components/ui';

export const metadata = { title: 'New expense — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  store?: string;
  error?: string;
  /** `goods` or `other`; neither opens the two choices. */
  tab?: string;
}


export default async function NewExpensePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);

  // T-603: only the stores where the viewer records or approves expenses; a foreign ?store= is the one sentence (invoices, budget caps and accounts follow the store).
  const scope = await storePageScope('/expenses/new', sp.store);
  if ('refusal' in scope) return scope.refusal;
  const { actor, stores: storeRows, storeId } = scope;
  const orgId = actor.orgId;

  // T-785: two doors. A refused Other-expense save comes back with no `tab`, so an error opens that form.
  const door = sp.tab === 'goods' ? 'goods' : sp.tab === 'other' || sp.error ? 'other' : null;
  const doors = (
    <nav aria-label="Kind of expense" className="flex gap-2">
      {(['goods', 'other'] as const).map((d) => (
        <Link key={d} href={`/expenses/new?store=${storeId}&tab=${d}`} aria-current={door === d ? 'page' : undefined} className={door === d ? FILTER_CHIP_ON : FILTER_CHIP}>
          {d === 'goods' ? 'Goods' : 'Other expense'}
        </Link>
      ))}
    </nav>
  );
  if (door !== 'other') {
    return (
      <Page density="table">
        <div>
          <PageTitle note={<>
            <strong>Goods</strong> are stocked items: they go into Receiving with their bill and payment.{' '}
            <strong>Other expense</strong> is everything else.
          </>}>
            New expense
          </PageTitle>
        </div>
        <FlashBanner flash={sp} fieldLabels={{ store: 'Store' }} />
        {doors}
        {door === 'goods' && storeId ? <GoodsDoor actor={actor} storeId={storeId} /> : null}
      </Page>
    );
  }

  const categories = await listActiveCategoriesGrouped(orgId);
  // T-414 (ruling 2): the invoice list follows the store, as the action already requires (it refuses another store's invoice).
  const invoices = await listOpenInvoicesForPicker(orgId, storeId || undefined);
  // T-475 E1-E3 (R8): the facts the live lines read come from the same builder the domain uses; C2: the picked invoice's supplier feeds Credit.
  const invoiceFacts = buildNewExpenseFacts(invoices);
  const invoiceSuppliers = Object.fromEntries(
    invoices.map((inv) => [inv.id, { supplierId: inv.supplierId, supplierName: inv.supplierName, creditTermsDays: inv.creditTermsDays }]),
  );

  // ⭐ T-266 — accounts with their LEDGER balances plus every open float at this store, flattened
  // into one list. Scoped to the store (DEF-291); the picker used to offer every account in the
  // org to everyone.
  const moneyLines = await loadMoneyLines(orgId, storeId, actor);

  // T-215 §5 — the caps for THIS store and THIS period, so the person spending sees what is left
  // before they commit. ⚠️ Read only: `manage_expense_budgets` is needed to SET a cap and must not
  // be needed to SEE one, or the number is hidden from the only person it is for.
  const periodKey = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 7).replace('-', '');
  // T-808: the month judged is the picked invoice's own, so the caps of every pickable month are loaded.
  const invoicePeriods = Object.fromEntries(invoices.map((inv) => [inv.id, periodKeyOf(inv.invoiceDate)]));
  const periods = storeId
    ? await withOrgPrincipal(orgId, async (tx) => {
        const out: Record<string, { label: string; caps: Awaited<ReturnType<typeof budgetHintCaps>> }> = {};
        for (const key of new Set([periodKey, ...Object.values(invoicePeriods)])) {
          out[key] = { label: periodLabel(key), caps: await budgetHintCaps(tx, orgId, storeId, key) };
        }
        return out;
      })
    : {};

  // T-502 section 12: each pickable invoice's parts (its lines grouped by category, plus Uncategorised and Fees), with what is left.
  const partsByInvoice = Object.fromEntries(
    await Promise.all(invoices.map(async (inv) => [inv.id, await invoicePartsView(orgId, inv.id, categories)] as const)),
  );

  // T-808: what was typed on a refused save, put back.
  const typed = typedFor(sp, EXPENSE_NEW, '', actor.personId);
  const kept = typed?.kind === 'typed' ? typed.fields : null;
  const one = (name: string): string => {
    const v = kept?.[name];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const keptLines: MoneyLine[] = Array.from({ length: Math.min(Number(one('lineCount')) || 0, 50) }, (_, i) => ({
    method: (one(`lineMethod_${i}`) || 'cash') as MoneyLine['method'],
    amount: one(`lineAmount_${i}`),
    moneyAccountId: one(`lineAccount_${i}`) || null,
    cashRequestId: one(`lineRequest_${i}`) || null,
    staffId: one(`lineStaff_${i}`) || null,
    referenceNo: one(`lineRef_${i}`) || null,
  }));

  return (
    <Page density="table">
      <div>
        <PageTitle note={<>
          Pick the store, then the supplier invoice. This saves as a <strong>draft</strong>; it posts when the invoice
          is verified, or when you approve it. No invoice yet?{' '}
          <a href="/ap" className="inline-flex min-h-6 items-center underline">Log one first</a>. Changing the store starts the form over.
        </>}>
          New expense
        </PageTitle>
      </div>

      <FlashBanner flash={sp} fieldLabels={{ store: 'Store' }} />
      {doors}

      {!storeId ? (
        <Banner tone="warning">
          This org needs at least one store before an expense can be created. Go back to the{' '}
          <a className="text-sm underline" href="/expenses">expenses list</a>.
        </Banner>
      ) : (
        <>
        {/* T-711: the store is the top bar's (the only store switcher). The expense form below carries it as a hidden input, so the page, the action and the lists all read one store. */}
        <CheckedForm key={kept ? JSON.stringify(kept) : 'blank'} rules={EXPENSE_CREATE_RULES} action={createExpenseAction} className="space-y-4">
          <input type="hidden" name="storeId" value={storeId} />
          {/* ⭐ T-215. The cap matters at the moment of spending — a report at month end is a
              post-mortem. Renders nothing until a capped category is picked. */}
          {Object.values(periods).some((p) => p.caps.length > 0) && (
            <BudgetHint defaultPeriod={periodKey} periods={periods} invoicePeriods={invoicePeriods} />
          )}
          {/* ⭐ No orgId, no "acting as" — the session supplies both (T-138). */}
          <FormGrid>
            <Field
              label={
                <>
                  Supplier invoice <span className="italic">(sets the date and the supplier)</span>
                </>
              }
              rule={EXPENSE_CREATE_RULES.supplierInvoiceId}
            >
              <Select {...nativeAttrs(EXPENSE_CREATE_RULES.supplierInvoiceId)} defaultValue={one('supplierInvoiceId')}>
                <option value="" disabled>
                  {invoices.length === 0 ? 'No open invoices yet' : 'Select…'}
                </option>
                {invoices.map((inv) => (
                  <option key={inv.id} value={inv.id}>
                    {/* One string (not several text nodes), so the mark reads as one label everywhere. F5: an inactive supplier's invoice is listed but marked. */}
                    {`${inv.supplierName} — ${inv.invoiceNo ?? inv.id.slice(0, 8)} (${formatBusinessDayLong(inv.invoiceDate)}) — ${peso(inv.remaining)} left${inv.status === 'pending' ? ' — pending' : ' — verified'}${inv.supplierStatus === 'active' ? '' : ' — supplier inactive'}`}
                  </option>
                ))}
              </Select>
            </Field>

          </FormGrid>

          {/* ⭐ T-502 section 12: the expense follows the bill's items. "Which part of this bill?" replaces the free Category select;
              it pre-fills Particulars and the first payment, and a bill with no lines gets a panel (Save stays off). */}
          <InvoicePartsPicker
            views={partsByInvoice}
            categories={categories}
            particularsRule={EXPENSE_CREATE_RULES.particulars}
            {...(kept ? { initialPartKey: one('partKey'), initialPickedCategoryId: one('pickedCategoryId'), initialParticulars: one('particulars') } : {})}
            payments={{
              ...(keptLines.length > 0 ? { kept: { invoiceId: one('supplierInvoiceId'), lines: keptLines } } : {}),
              moneyLines: {
                sources: moneyLines.sources,
                otherStoreSources: moneyLines.otherStoreSources,
                storeNames: moneyLines.storeNames,
                staff: moneyLines.staff,
              },
              invoices: invoiceSuppliers,
            }}
          />

          {/* T-475 E1-E3: the business rules, live. Each prints its own sentence (the same one the server refuses with) and turns Save off. */}
          <RuleCheck id="expense.new.amountWithinRemaining" facts={invoiceFacts} />
          <RuleCheck id="expense.new.creditNeedsTerms" facts={invoiceFacts} />
          <RuleCheck id="expense.new.supplierActive" facts={invoiceFacts} />

          <SubmitButton pendingLabel="Saving…">Save draft</SubmitButton>
        </CheckedForm>
        </>
      )}
    </Page>
  );
}

async function GoodsDoor({ actor, storeId }: { actor: Parameters<typeof billFormData>[0]; storeId: string }) {
  const may = await actionsAllowed(actor, ['inventory/deliveries/actions.ts:createDeliveryAction'], storeId);
  if (!may['inventory/deliveries/actions.ts:createDeliveryAction']) {
    return <Banner tone="warning">Your role can&apos;t receive deliveries at this store. Ask an admin if you need to.</Banner>;
  }
  const [formData, billChoices] = await Promise.all([deliveryFormData(actor.orgId, storeId), billFormData(actor, storeId)]);
  return (
    <NewDeliveryForm
      action={createDeliveryAction}
      from="expense"
      storeId={storeId}
      suppliers={formData.suppliers}
      items={formData.items}
      usual={formData.usual}
      hasReceivingRoom={formData.hasReceivingRoom}
      billChoices={billChoices}
      requestId={crypto.randomUUID()}
      today={toBusinessDate()}
    />
  );
}

function Field({ label, rule, className, children }: { label: React.ReactNode; rule: FieldRule; className?: string; children: React.ReactNode }) {
  // T-440: the label keeps its look; the live helper line sits OUTSIDE it (never part of the accessible name).
  return (
    <div className={className}>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</span>
        {children}
      </label>
      <FieldCheck rule={rule} />
    </div>
  );
}
