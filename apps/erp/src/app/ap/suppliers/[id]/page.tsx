// busiest-first: exempt (field grid inside one card, not a split of cards). (T-683)
import { notFound } from 'next/navigation';
import { formatBusinessDayLong, toBusinessDate } from '@shareat/core/datetime';
import { FilterRow } from '@/components/FilterRow';
import { ListPager } from '@/components/ListPager';
import { ListRangeFields } from '@/components/ListRangeFields';
import { listHref, lookupRange, monthRange, readListParams } from '@/lib/list-params';
import { peso } from '../../../../lib/format';
import { requirePageAccess } from '@/lib/page-access';
import { editSupplierAction, recordPaymentAction, autoAllocatePaymentAction } from '../../actions';
import { apStoreIds, getSupplier, getPosition, getPositionInScope, listOpenItems, supplierInvoicesPage, moneyAccountsFor, storesWithOpenItems, today } from '../../lib';
import { SUPPLIER_CLASSIFICATIONS, SUPPLIER_STATUSES, SUPPLIER_VAT_STATUSES } from '@shareat/db';
import { CLASSIFICATION_LABEL, VAT_STATUS_LABEL, maskAccountNumber } from '../../lib';
import { Page } from '@/components/shell/Page';
import { EditableRecord, FieldCheck } from '@/components/forms';
import { SUPPLIER_ADD_RULES, nativeAttrs, type FieldRule } from '@shareat/domain/field-rules';
import { Badge, FlashBanner, FormGrid, Input, LinkRow, RowLink, Select, FormModal, SwitchField } from '@/components/ui';
import { AutoAllocatePaymentForm } from './AutoAllocatePaymentForm';
import { withFlash } from '@/lib/flash';
import { payableFloatsForStore } from '@/lib/money-lines/load';
import { typedFor } from '@/lib/keep-typing';
import { SUPPLIER_EDIT } from '../../typed-forms';
import { NAV_LINK } from '@/components/action-link';

export const metadata = { title: 'Supplier — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  /** Which store's payables are being settled. AP is store-scoped (Ian, 2026-08-28). */
  store?: string;
  /** T-432: a bill id - pre-fills only that bill's open items (ignored unless it matches one). */
  bill?: string;
  /** T-737 S4: the invoices list - date range, invoice-number lookup, page. */
  q?: string;
  from?: string;
  to?: string;
  page?: string;
}

export default async function SupplierDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess(`/ap/suppliers/${id}`);
  if (refusal) return refusal;
  const orgId = actor.orgId;

  const supplier = await getSupplier(orgId, id);
  if (!supplier) notFound();

  // T-577 (DEF-834): the supplier is org-level; its balance, invoices and open items are the viewer's stores' only (undefined = every store).
  const storeIds = await apStoreIds(actor);
  // T-737 S4: the invoices open on this month, 50 a page; an invoice number typed is found in any month.
  const month = monthRange(toBusinessDate());
  const lp = readListParams(sp, [], month);
  const range = lookupRange(lp, month);
  const [balance, found, storeOptions] = await Promise.all([
    getPositionInScope(orgId, id, storeIds),
    supplierInvoicesPage(orgId, { supplierId: id, q: lp.q, page: lp.page, ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}), ...(storeIds ? { storeIds } : {}) }),
    storesWithOpenItems(orgId, id, storeIds),
  ]);
  // T-389: the typing (or the "too long to keep" notice) for THIS supplier's edit record, from the signed flash.
  const typed = typedFor(sp, SUPPLIER_EDIT, supplier.id, actor.personId);
  // Ian 2026-10-14 (T-404): newest first — the manager reads a supplier's invoices here (the database sorts them).
  const invoicesNewestFirst = found.rows;

  // ⭐ AP is store-scoped. The store is CHOSEN, never inferred from whichever open item happened
  // to sort first — that older behaviour silently booked every leg of a payment at one store even
  // when the supplier was owed money at two, so one store's 2110 went negative and the other's
  // never cleared.
  const storeId = sp.store && storeOptions.some((s) => s.storeId === sp.store)
    ? sp.store
    : (storeOptions[0]?.storeId ?? '');
  const openItems = storeId ? await listOpenItems(orgId, id, storeId) : [];
  const storeBalance = storeId ? await getPosition(orgId, id, storeId) : '0.00';
  const wallets = storeId ? await moneyAccountsFor(orgId, storeId) : [];
  // T-432 ruling 4: floats only for someone who holds record_ap_payment at THIS store (else []), and only those
  // with a staff cash account to pay from; the rest is a note.
  const { floats, unrouted: unroutedFloat } = storeId
    ? await payableFloatsForStore(orgId, storeId, actor)
    : { floats: [], unrouted: false };
  // T-432 ruling 7: a `bill` that is none of THIS supplier's open items here is ignored.
  const prefillBill = sp.bill && openItems.some((i) => i.supplierInvoiceId === sp.bill) ? sp.bill : null;

  return (
    <Page view="detail" sectioned density="table">
      <div className="flex items-start justify-between gap-4">
        <div>
          <a data-screen-return href="/ap/suppliers" className={`${NAV_LINK} text-neutral-500 dark:text-neutral-400`}>
            Suppliers
          </a>
          <h1 className="mt-1 text-2xl font-semibold">{supplier.name}</h1>
        </div>
        <div className="text-right">
          <p className="text-xs text-neutral-500 dark:text-neutral-400">Owed to this supplier</p>
          <p className="text-2xl font-semibold tabular-nums">{peso(balance)}</p>
        </div>
      </div>

      <FlashBanner flash={sp} />

      {/* Ian 2026-10-14 (T-404): "the supplier details not shown". Every field lived only inside the
          collapsed edit form below, so a supplier with nothing open read as a blank page. This is the
          read-only view; editing stays in the disclosure. The bank number is masked, as on the register. */}
      <section data-fullwidth className="rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-medium">Supplier details</h2>
          {/* ---------------------------------------------------------------- T-188: the record itself.
              ⛔ Until 2026-08-30 a supplier could be CREATED and never EDITED — `updateSupplier`
              existed in the repo with no caller — so a typo in a name was permanent.
              T-571: the pencil stands beside the facts it edits. It used to sit alone inside a collapsed
              "Edit this supplier" card, so expanding that card revealed nothing but the button. */}
          <EditableRecord rules={SUPPLIER_ADD_RULES} action={editSupplierAction} label={supplier.name} hidden={{ supplierId: supplier.id }} typed={typed}>
            <div className="space-y-4">

            <FormGrid>
              <TextField label="Name" name="name" defaultValue={supplier.name} required />
              <TextField label="Representative" name="representativeName" defaultValue={supplier.representativeName} />
              <TextField label="Contact no." name="contactNo" defaultValue={supplier.contactNo} />
              <TextField label="Email" name="email" type="email" defaultValue={supplier.email} />
              <TextField label="Address" name="address" defaultValue={supplier.address} />
              <TextField label="TIN" name="tin" defaultValue={supplier.tin} />
            </FormGrid>

            <FormGrid>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">VAT status</span>
                <Select name="vatStatus" defaultValue={supplier.vatStatus ?? ''} className="w-full">
                  <option value="">Not stated</option>
                  {SUPPLIER_VAT_STATUSES.map((v) => (
                    <option key={v} value={v}>{VAT_STATUS_LABEL[v] ?? v}</option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                {/* ⚠️ A LABEL, not a rule — nothing branches on it. See T-188 §4.2. */}
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Classification</span>
                <Select name="classification" defaultValue={supplier.classification ?? ''} className="w-full">
                  <option value="">Not stated</option>
                  {SUPPLIER_CLASSIFICATIONS.map((c) => (
                    <option key={c} value={c}>{CLASSIFICATION_LABEL[c]}</option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Status</span>
                <Select name="status" defaultValue={supplier.status} className="w-full">
                  {SUPPLIER_STATUSES.map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </Select>
              </label>
            </FormGrid>

            {/* ⭐ The one ported field that actually does work: it DEFAULTS the document type on a
                new invoice. The invoice owns its own copy thereafter and may disagree. */}
            <input type="hidden" name="issuesOfficialReceiptPresent" value="1" />
            <SwitchField
              name="issuesOfficialReceipt"
              defaultOn={supplier.issuesOfficialReceipt}
              label="Issues an Official Receipt (BIR)"
              text={
                <span>
                  Issues an <strong>Official Receipt</strong> (BIR)
                  <span className="block text-xs text-neutral-500">
                    Sets the document type when an invoice is logged for this supplier.
                    Changing it does not alter invoices already recorded.
                  </span>
                </span>
              }
            />

            <fieldset className="grid gap-4 rounded border border-neutral-200 p-4 sm:grid-cols-2 dark:border-neutral-800">
              <legend className="px-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">
                Payment terms
              </legend>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">Terms</span>
                <Select
                  name="termsMode"
                  defaultValue={supplier.creditTermsDays === null ? 'cod' : 'credit'}
                  className="w-full"
                >
                  <option value="cod">Cash on delivery (no credit)</option>
                  <option value="credit">On credit (AP)</option>
                </Select>
              </label>
              <Field
                label="Days to pay"
                hint="Cash on delivery means Credit (AP) cannot be used. On credit means Credit is allowed, and is pre-selected when a bill is recorded against a verified invoice."
                rule={SUPPLIER_ADD_RULES.creditTermsDays}
              >
                <Input {...nativeAttrs(SUPPLIER_ADD_RULES.creditTermsDays)} defaultValue={supplier.creditTermsDays ?? ''} className="w-full" />
              </Field>
            </fieldset>

            <fieldset className="grid gap-4 rounded border border-neutral-200 p-4 sm:grid-cols-3 dark:border-neutral-800">
              <legend className="px-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">
                Where payment goes
              </legend>
              <TextField label="Bank or e-wallet" name="bankName" defaultValue={supplier.bankName} />
              <TextField label="Account name" name="bankAccountName" defaultValue={supplier.bankAccountName} />
              <TextField label="Account number" name="bankAccountNumber" defaultValue={supplier.bankAccountNumber} />
            </fieldset>

            <TextField label="Notes" name="notes" defaultValue={supplier.notes} />

            </div>
          </EditableRecord>
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-x-8 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Detail label="Status"><Badge status={supplier.status} /></Detail>
          <Detail label="VAT status">{supplier.vatStatus ? (VAT_STATUS_LABEL[supplier.vatStatus] ?? supplier.vatStatus) : null}</Detail>
          <Detail label="Receipt type">{supplier.issuesOfficialReceipt ? 'Official Receipt (BIR)' : 'Not an Official Receipt'}</Detail>
          <Detail label="TIN">{supplier.tin}</Detail>
          <Detail label="Terms">
            {supplier.creditTermsDays === null ? 'Cash on delivery' : `On credit · ${supplier.creditTermsDays} days`}
          </Detail>
          <Detail label="Classification">
            {supplier.classification ? CLASSIFICATION_LABEL[supplier.classification] : null}
          </Detail>
          <Detail label="Representative">{supplier.representativeName}</Detail>
          <Detail label="Contact no.">{supplier.contactNo}</Detail>
          <Detail label="Email">{supplier.email}</Detail>
          <Detail label="Address">{supplier.address}</Detail>
          <Detail label="Pays to">
            {supplier.bankName || supplier.bankAccountNumber
              ? [supplier.bankName, supplier.bankAccountName, maskAccountNumber(supplier.bankAccountNumber)]
                  .filter(Boolean)
                  .join(' · ')
              : null}
          </Detail>
          <Detail label="Notes">{supplier.notes}</Detail>
        </dl>
      </section>

      {storeOptions.length > 1 && (
        <section className="space-y-2 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="font-medium">Which store&rsquo;s payables?</h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            This supplier is owed money by more than one store. A payment settles ONE store&rsquo;s
            open items and is funded from that store&rsquo;s own account &mdash; paying across
            stores would clear a liability the paying store never carried.
          </p>
          <div className="flex flex-wrap gap-2">
            {storeOptions.map((s) => (
              <a
                key={s.storeId}
                href={`/ap/suppliers/${id}?store=${s.storeId}`}
                className={
                  s.storeId === storeId
                    ? 'rounded-lg border border-neutral-900 bg-neutral-900 px-4 py-2 text-sm text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900'
                    : 'rounded-lg border border-neutral-300 px-4 py-2 text-sm hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-900'
                }
              >
                {s.storeName} &mdash; {peso(s.outstanding)}{' '}
                <span className="opacity-60">({s.count})</span>
              </a>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-medium">
          Open items
          {storeId && (
            <span className="ml-2 text-sm font-normal text-neutral-500 dark:text-neutral-400">
              {storeOptions.find((s) => s.storeId === storeId)?.storeName} &middot; {peso(storeBalance)} owed by this store
            </span>
          )}
        </h2>
        {openItems.length > 0 ? (
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table aria-label="Open items" className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Expense</th>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 text-right font-medium">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {openItems.map((i) => (
                  <LinkRow key={i.expenseId} className="border-b border-neutral-100 last:border-0 dark:border-neutral-900">
                    <td className="px-4 py-2">
                      <RowLink href={`/expenses/${i.expenseId}`}>{i.particulars}</RowLink>
                    </td>
                    <td className="px-4 py-2">{formatBusinessDayLong(i.businessDate)}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{peso(i.outstanding)}</td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">Nothing open — fully paid.</p>
        )}
      </section>

      {openItems.length > 0 && (
        <div className="flex justify-end">
          <FormModal
            trigger="Record payment"
            title="Record a payment"
            size="lg"
            defaultOpen={Boolean(prefillBill)}
            description="Tick the open items this payment covers and enter how much goes to each. Or press “Auto-allocate” to fill the empty boxes, most overdue first, and edit from there. Anything paid beyond the items is kept as an advance to the supplier."
          >
          <AutoAllocatePaymentForm
            postAction={recordPaymentAction}
            previewAction={autoAllocatePaymentAction}
            supplierId={id}
            storeId={storeId}
            requestId={crypto.randomUUID()}
            items={openItems}
            wallets={wallets}
            floats={floats}
            hasUnroutedFloat={unroutedFloat}
            prefillBill={prefillBill}
            today={today()}
          />
          </FormModal>
        </div>
      )}
      {/* Ian 2026-10-14 (T-404): "manager can see invoices by supplier on supplier page". The list was
          already loaded here and never rendered. The whole row opens the invoice (T-258 technique). */}
      <section className="space-y-2">
        <h2 className="font-medium">Invoices</h2>
        <FilterRow>
          {sp.store ? <input type="hidden" name="store" value={sp.store} /> : null}
          <ListRangeFields from={range.from} to={range.to} q={lp.q} lookupLabel="Invoice number" />
        </FilterRow>
        {invoicesNewestFirst.length > 0 ? (
          <div className="relative overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-800">
            <table aria-label="Invoices" className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-200 bg-neutral-50 text-left dark:border-neutral-800 dark:bg-neutral-900">
                  <th className="px-4 py-2 font-medium">Invoice no.</th>
                  <th className="px-4 py-2 font-medium">Date</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-4 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {invoicesNewestFirst.map((inv) => (
                  <LinkRow
                    key={inv.id}
                    className="border-b border-neutral-100 last:border-0 hover:bg-neutral-50 dark:border-neutral-900 dark:hover:bg-neutral-900"
                  >
                    <td className="px-4 py-2">
                      <RowLink
                        href={`/ap/invoices/${inv.id}`}
                        aria-label={`Open invoice ${inv.invoiceNo ?? 'with no number'} of ${formatBusinessDayLong(inv.invoiceDate)}`}
                        className="inline-flex min-h-6 items-center"
                      >
                        {inv.invoiceNo ?? 'No number'}
                      </RowLink>
                    </td>
                    <td className="px-4 py-2">{formatBusinessDayLong(inv.invoiceDate)}</td>
                    <td className="px-4 py-2">
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {inv.status === 'pending' ? <Badge tone="warning" label="Not verified" /> : <Badge status={inv.status} />}
                        {inv.selfVerified && <Badge tone="warning" label="Verified by its own creator" />}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{peso(inv.totalAmount)}</td>
                  </LinkRow>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">No invoices of this supplier in this range. Widen the dates, or clear them to see every month.</p>
        )}
        <ListPager label="Invoices" page={found.page} pageSize={found.pageSize} total={found.total} hrefFor={(p) => listHref(`/ap/suppliers/${id}`, { store: sp.store, q: lp.q, from: lp.from ?? '', to: lp.to ?? '' }, p, ['from', 'to'])} />
      </section>
    </Page>
  );
}

/** One read-only fact. An empty value says so in words, never a blank cell. */
function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  const empty = children === null || children === undefined || children === '';
  return (
    <div>
      <dt className="text-xs text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className={empty ? 'text-neutral-500 dark:text-neutral-500 dark:dark:text-neutral-400' : ''}>{empty ? 'Not recorded' : children}</dd>
    </div>
  );
}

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

/** A plain labelled input for the T-188 edit form. */
function TextField({
  label,
  name,
  defaultValue,
  type = 'text',
  required,
}: {
  label: string;
  name: string;
  defaultValue?: string | null;
  type?: string;
  required?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      <Input name={name} type={type} required={required} defaultValue={defaultValue ?? ''} className="w-full" />
    </label>
  );
}
