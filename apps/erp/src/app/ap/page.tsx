import { SubmitButton } from '@/components/feedback/SubmitButton';
import { PhotoUpload } from '@/components/upload/PhotoUpload';
import Link from 'next/link';
import { formatBusinessDayLong } from '@shareat/core/datetime';
import { requirePageAccess } from '@/lib/page-access';
import { actionsAllowed } from '@/lib/action-access';
import { ActionGate } from '@/components/ActionGate';
import { viewingStoreFor } from '@/lib/viewing-store-page';
import { recordInvoiceAction } from './actions';
import { apStoreIds, countPendingInvoices, listSuppliersWithPosition, listInvoicesWithStanding, standingPills, listStores, peso, today } from './lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Badge, Field, FieldGroup, FlashBanner, FormGrid, FormModal, FormSection, Input, LinkRow, NumTd, RowLink, Select, Table, Td, Th, DialogActions, EmptyState } from '@/components/ui';
import { CheckedForm, RuleCheck } from '@/components/forms';
import { buildSupplierFacts } from '@shareat/domain/business-rules';
import { InvoiceNumberCheck } from './InvoiceNumberCheck';
import { SUPPLIER_INVOICE_LOG_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { FILTER_CHIP, NAV_LINK } from '@/components/action-link';
import { FilterRow } from '@/components/FilterRow';
import { KeepParams, NoMatches, SearchBox } from '@/components/SearchBox';
import { listHref, monthRange, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';

export const metadata = { title: 'Accounts payable — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  error?: string;
  ok?: string;
  warning?: string;
  /** T-475 S3: `1` lists only invoices verified by the person who logged them. A flag; nothing typed in the URL. */
  selfVerified?: string;
  /** T-520: `pending` lists only invoices not verified yet. A flag; nothing typed in the URL. */
  status?: string;
  /** T-737 S2: the invoice-number lookup (starts with). */
  q?: string;
  /** T-737 S2: one supplier. */
  supplier?: string;
  /** T-737 S2: the invoice date range (YYYY-MM-DD); neither given = this month, both blank = all time. */
  from?: string;
  to?: string;
  page?: string;
}

export default async function ApPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/ap');
  if (refusal) return refusal;

  const onlySelfVerified = sp.selfVerified === '1';
  // T-737 S2: the database filters and pages. Open on this month; the lookup box finds an invoice by the start of its number.
  const { q, page, from, to, rangeDefaulted, filters } = readListParams(sp, ['supplier'], monthRange(today()));
  const status = sp.status === 'pending' || sp.status === 'verified' || sp.status === 'voided' ? sp.status : undefined;
  // T-577 (DEF-834): only the viewer's stores' invoices and balances (undefined = every store, e.g. an admin).
  const storeIds = await apStoreIds(actor);
  const [suppliers, invoicesPage, allStores, pendingCount] = await Promise.all([
    listSuppliersWithPosition(actor.orgId, storeIds),
    listInvoicesWithStanding(actor.orgId, {
      ...(storeIds ? { storeIds } : {}),
      ...(filters.supplier ? { supplierId: filters.supplier } : {}),
      ...(status ? { status } : {}),
      ...(onlySelfVerified ? { selfVerified: true as const } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      q,
      page,
    }),
    listStores(actor.orgId),
    countPendingInvoices(actor.orgId, storeIds),
  ]);
  const invoices = invoicesPage.rows;
  const stores = allStores.filter((s) => !storeIds || storeIds.includes(s.id));
  // T-771 S4: the form's store is the top bar's, never a pick inside the form.
  const vs = await viewingStoreFor(actor, undefined, stores);
  if ('refusal' in vs) return vs.refusal;
  const { storeId } = vs;
  const may = await actionsAllowed(actor, ['ap/actions.ts:recordInvoiceAction'], storeId);
  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));
  // T-475: the facts the live business-rule lines read (each supplier's status and vatStatus), built by the SAME function the domain uses; no status or VAT rule is derived here.
  const supplierFacts = buildSupplierFacts(suppliers);
  const supplierNames = Object.fromEntries(supplierName);
  const otherFilters = Boolean(q || filters.supplier || from || to);

  return (
    <Page density="table">
      <PageHeader title="Accounts payable" description={<>
            An expense, paid in cash or on credit, can only be recorded once its supplier invoice is
            verified here. Verifying <strong>is</strong> the approval.
          </>} actions={
        <div className="flex items-center gap-2">
          <Link href="/ap/suppliers" className={NAV_LINK}>Suppliers</Link>
          <ActionGate allowed={may['ap/actions.ts:recordInvoiceAction']}>
          {/* T-448: invoices are logged daily, so the form opens from the header instead of sitting under the list. */}
          <FormModal
            trigger="+ Log invoice"
            title="Log a supplier invoice"
            description="Pending until verified. No expense can be recorded against it before then."
            size="lg"
          >
            <CheckedForm rules={SUPPLIER_INVOICE_LOG_RULES} action={recordInvoiceAction} className="space-y-4">
              {/* T-691: one FormGrid, four sections on shared column lines. Busiest first: who, the number, the dates; amounts; tax; the photo last. */}
              <FormGrid>
                <FormSection title="Invoice document">
                  <Field rule={SUPPLIER_INVOICE_LOG_RULES.supplierId} label="Supplier" size="M">
                    <Select {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.supplierId)} defaultValue="">
                      <option value="" disabled>Choose…</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </Select>
                  </Field>
                  <input type="hidden" name="storeId" value={storeId} />
                  <Field size="S" label="Invoice no." hint="Optional.">
                    <Input name="invoiceNo" />
                  </Field>
                  <FieldGroup>
                    <Field rule={SUPPLIER_INVOICE_LOG_RULES.invoiceDate} size="S" label="Invoice date">
                      <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.invoiceDate)} type="date" defaultValue={today()} />
                    </Field>
                    <Field rule={SUPPLIER_INVOICE_LOG_RULES.dueDate} size="S" label="Due date" hint="Leave blank to use the supplier's terms.">
                      <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.dueDate)} type="date" />
                    </Field>
                  </FieldGroup>
                  <RuleCheck id="ap.invoice.supplierActive" facts={supplierFacts} />
                  <InvoiceNumberCheck supplierNames={supplierNames}>
                    <RuleCheck id="ap.invoice.duplicateNumber" />
                  </InvoiceNumberCheck>
                  <RuleCheck id="ap.invoice.dueNotBeforeInvoice" />
                </FormSection>
                <FormSection title="Amounts">
                  <Field rule={SUPPLIER_INVOICE_LOG_RULES.totalAmount} size="S" label="Total amount">
                    <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.totalAmount)} placeholder="0.00" />
                  </Field>
                  <FieldGroup>
                    <Field rule={SUPPLIER_INVOICE_LOG_RULES.deliveryFee} size="S" label="Delivery fee" hint="Optional. Part of the total above, added to the items' cost; not a line.">
                      <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.deliveryFee)} placeholder="0.00" />
                    </Field>
                    <Field rule={SUPPLIER_INVOICE_LOG_RULES.otherFees} size="S" label="Other fees" hint="Optional. Part of the total above, added to the items' cost; not a line.">
                      <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.otherFees)} placeholder="0.00" />
                    </Field>
                  </FieldGroup>
                  <RuleCheck id="ap.invoice.feesNotOverTotal" />
                </FormSection>
                <FormSection title="Tax details">
                  <FieldGroup>
                    <Field size="S" label="Official receipt?">
                      <Select name="isOfficialReceipt" defaultValue="">
                        <option value="">Supplier&apos;s usual</option>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </Select>
                    </Field>
                    <Field size="S" label="VAT type">
                      <Select name="vatType" defaultValue="supplier_default">
                        <option value="supplier_default">Supplier&apos;s usual</option>
                        <option value="vatable">Vatable</option>
                        <option value="zero_rated">Zero-rated</option>
                        <option value="exempt">Exempt</option>
                        <option value="non_vat">Non-VAT</option>
                      </Select>
                    </Field>
                  </FieldGroup>
                  <Field rule={SUPPLIER_INVOICE_LOG_RULES.vatAmount} size="S" label="VAT amount (as printed)" hint="Type the VAT shown on the paper. Only for a vatable bill.">
                    <Input {...nativeAttrs(SUPPLIER_INVOICE_LOG_RULES.vatAmount)} placeholder="0.00" />
                  </Field>
                  <RuleCheck id="ap.invoice.vat" facts={supplierFacts} />
                </FormSection>
                <FormSection title="Receipt evidence">
                  <Field
                    size="L"
                    label="Photo of the receipt"
                    hint="Required before it can be verified. Upload the actual photo — a link or a typed reference is not evidence."
                  >
                    {/* T-441: one upload control. The photo is shrunk (T-296), sent on pick with real progress, and claimed when the invoice is saved. */}
                    <div className="erp-photo-strip">
                      <PhotoUpload name="receiptPhoto" purpose="receipt_photo" label="Receipt photo" storeField="storeId" />
                    </div>
                  </Field>
                </FormSection>
              </FormGrid>
              <p className="mt-2 text-sm text-muted">For: <strong>{stores.find((s) => s.id === storeId)?.name}</strong></p>
              <DialogActions>
                <SubmitButton variant="primary">Log invoice</SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
          </ActionGate>
        </div>
      } />

      <FlashBanner flash={sp} />

      <p className="text-sm">
        <Link href="/ap/vat" className={NAV_LINK}>Monthly list by VAT type and official receipt</Link>
      </p>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Invoices</h2>
          {/* Plain GET links: each filter is a flag, so no typing is read from the URL. A blank from/to means every date, so these look back past this month. */}
          <span className="flex flex-wrap items-center gap-2">
            {onlySelfVerified || status === 'pending' ? (
              <Link href="/ap" className={FILTER_CHIP}>Show this month</Link>
            ) : (
              <>
                {pendingCount > 0 && <Link href="/ap?status=pending&from=&to=" className={FILTER_CHIP}>Not verified ({pendingCount})</Link>}
                <Link href="/ap?selfVerified=1&from=&to=" className={FILTER_CHIP}>Self-verified only</Link>
              </>
            )}
          </span>
        </div>
        {/* T-645 / T-737: the lookup is the start of an invoice number; supplier, status and the date range narrow it. The self-verified chip rides along as a hidden field. */}
        <FilterRow submitLabel="Search">
          <SearchBox q={q} label="Invoice no." placeholder="Starts with…" />
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-sm text-neutral-600 dark:text-neutral-400">Supplier</span>
            <Select name="supplier" defaultValue={filters.supplier ?? ''} aria-label="Supplier">
              <option value="">All suppliers</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-sm text-neutral-600 dark:text-neutral-400">Status</span>
            <Select name="status" defaultValue={status ?? ''} aria-label="Status">
              <option value="">All</option>
              <option value="pending">Not verified</option>
              <option value="verified">Verified</option>
              <option value="voided">Voided</option>
            </Select>
          </label>
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-sm text-neutral-600 dark:text-neutral-400">From</span>
            <Input type="date" name="from" defaultValue={from ?? ''} aria-label="From date" />
          </label>
          <label className="flex min-w-0 flex-col gap-2">
            <span className="text-sm text-neutral-600 dark:text-neutral-400">To</span>
            <Input type="date" name="to" defaultValue={to ?? ''} aria-label="To date" />
          </label>
          <KeepParams params={{ selfVerified: sp.selfVerified }} />
        </FilterRow>
        <p className="text-xs text-muted" data-list-scope>
          {invoicesPage.total} {invoicesPage.total === 1 ? 'invoice' : 'invoices'}
          {rangeDefaulted ? ' this month. Clear the dates and press Search to see every month.' : from || to ? ` from ${from ?? 'the start'} to ${to ?? 'today'}.` : ', every month.'}
        </p>
        {q && invoicesPage.total === 0 ? (
          <NoMatches q={q} clearHref={listHref('/ap', { status, selfVerified: sp.selfVerified, supplier: filters.supplier, from: from ?? '', to: to ?? '' }, 1, ['from', 'to'])} />
        ) : invoices.length > 0 ? (
          <Table dense card={{ title: 'Supplier', subtitle: 'Date', keys: ['Verified'] }}>
            <caption className="sr-only">Supplier invoices</caption>
            <thead>
              <tr>
                <Th>Date</Th>
                <Th>Supplier</Th>
                <Th>Invoice no.</Th>
                <Th>Verified</Th>
                <Th>Recorded</Th>
                <Th>Paid</Th>
                <Th numeric>Total</Th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((inv) => {
                const { recorded, paid } = standingPills(inv);
                const dash = <span className="text-muted" aria-label="Not applicable">—</span>;
                const pill = 'whitespace-nowrap';
                // Phone card (T-520): the one next state beside the verification pill: what is owed, else Recorded, unless fully recorded and paid.
                const next = paid && (paid.tone === 'warning' || recorded?.label === 'Fully recorded') ? paid : recorded;
                const selfVerified = inv.selfVerified && inv.status !== 'voided';
                return (
                  <LinkRow key={inv.id}>
                    <Td className="whitespace-nowrap tabular-nums">
                      {formatBusinessDayLong(inv.invoiceDate)}
                      <span className="md:hidden"> · {peso(inv.totalAmount)}</span>
                    </Td>
                    <Td className="min-w-0 break-words max-md:[&[data-card-slot][data-card-label]]:!whitespace-normal">
                      <RowLink
                        href={`/ap/invoices/${inv.id}`}
                        aria-label={`Open invoice ${inv.invoiceNo ?? 'with no number'} of ${formatBusinessDayLong(inv.invoiceDate)}`}
                      >
                        {supplierName.get(inv.supplierId) ?? inv.supplierId}
                      </RowLink>
                    </Td>
                    <Td className="break-words">
                      {inv.invoiceNo ?? 'No number'}
                      {selfVerified && <span className="mt-1 block md:hidden"><Badge tone="warning" label="Self-verified" className={pill} /></span>}
                    </Td>
                    <Td className="max-md:![grid-column:2] max-md:![grid-row:3] max-md:!mt-2 max-md:!max-w-none max-md:!text-left">
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {inv.status === 'voided' ? (
                          <Badge tone="closed" label="Voided" className={pill} />
                        ) : inv.status === 'pending' ? (
                          <Badge tone="warning" label="Not verified" className={pill} />
                        ) : (
                          <Badge tone="success" label="Verified" className={pill} />
                        )}
                        {selfVerified && <Badge tone="warning" label="Self-verified" className={`${pill} max-md:hidden`} />}
                        {next && <Badge tone={next.tone} label={next.label} className={`${pill} md:hidden`} />}
                      </span>
                    </Td>
                    <Td>{recorded ? <Badge tone={recorded.tone} label={recorded.label} className={pill} /> : dash}</Td>
                    <Td>{paid ? <Badge tone={paid.tone} label={paid.label} className={pill} /> : dash}</Td>
                    <NumTd>{peso(inv.totalAmount)}</NumTd>
                  </LinkRow>
                );
              })}
            </tbody>
          </Table>
        ) : (
          <EmptyState size="sm" illustration={onlySelfVerified || otherFilters || status ? 'magnifier' : 'truck'} title={onlySelfVerified ? 'No invoice has been self-verified.' : status === 'pending' && !otherFilters ? 'Every invoice has been verified.' : otherFilters || status ? 'No invoices match.' : 'No invoices logged yet.'} body={!onlySelfVerified && !(status === 'pending' && !otherFilters) && (otherFilters || status) ? 'Widen the dates or clear a filter.' : undefined} />
        )}
        <ListPager
          label="Invoices"
          page={invoicesPage.page}
          pageSize={invoicesPage.pageSize}
          total={invoicesPage.total}
          hrefFor={(p) => listHref('/ap', { q, supplier: filters.supplier, status, selfVerified: sp.selfVerified, from: from ?? '', to: to ?? '' }, p, ['from', 'to'])}
        />
      </section>
    </Page>
  );
}
