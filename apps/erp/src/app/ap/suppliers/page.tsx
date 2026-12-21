import Link from 'next/link';
import { requirePageAccess } from '@/lib/page-access';
import { actionsAllowed } from '@/lib/action-access';
import { ActionGate } from '@/components/ActionGate';
import {
  CLASSIFICATION_LABEL,
  apStoreIds,
  listSuppliersPage,
  maskAccountNumber,
  peso,
  VAT_STATUS_LABEL,
} from '../lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Badge, Button, Field, FlashBanner, FormGrid, FormModal, FormSection, Input, LinkRow, RowLink, Select, DialogActions, SwitchField, EmptyState } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { SUPPLIER_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { NAV_LINK } from '@/components/action-link';
import { listHref, readListParams } from '@/lib/list-params';
import { ListPager } from '@/components/ListPager';
import { createSupplierAction } from '../actions';

export const metadata = { title: 'Suppliers — Shareat System' };
export const dynamic = 'force-dynamic';

interface SearchParams {
  q?: string;
  page?: string;
  show?: string;
  ok?: string;
  error?: string;
}

/**
 * The supplier register. T-188 §6.
 *
 * ⛔ **This route did not exist until 2026-08-30**, while the main nav linked to it — two entries
 * pointing at 404s (DEF-107). Only `[id]` detail pages had ever been built.
 */
export default async function SuppliersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/ap/suppliers');
  if (refusal) return refusal;

  // T-645 / T-737 S2: the database searches (name, contact no., TIN typed whole) and pages (50 a page); the balance is read for the rows shown.
  const { q, page } = readListParams(sp);
  const includeInactive = sp.show === 'all';
  const suppliersPage = await listSuppliersPage(actor.orgId, await apStoreIds(actor), { q, includeInactive, page }); // T-577: balances at the viewer's stores only
  const rows = suppliersPage.rows;
  const inactiveCount = suppliersPage.inactiveCount;
  const may = await actionsAllowed(actor, ['ap/actions.ts:createSupplierAction']);

  return (
    <Page density="table">
      <PageHeader title="Suppliers" description={<>
            Every supplier, across all stores. Each supplier appears once, so one change, one
            reconciliation and one payment cover every store it supplies.
          </>} actions={
        <div className="flex items-center gap-2">
          <Link data-screen-return href="/ap" className={NAV_LINK}>Payables</Link>
          <ActionGate allowed={may['ap/actions.ts:createSupplierAction']}>
          {/* T-448: suppliers change rarely, so adding one is a header action, not a form on the invoices page. */}
          <FormModal trigger="+ Add supplier" title="Add a supplier" size="md">
            <CheckedForm rules={SUPPLIER_ADD_RULES} action={createSupplierAction} className="space-y-4">
              <FormGrid>
                <FormSection title="Supplier details">
                  <Field size="M" label="Name" rule={SUPPLIER_ADD_RULES.name}>
                    <Input {...nativeAttrs(SUPPLIER_ADD_RULES.name)} placeholder="ABC Meat Supply" className="w-full" />
                  </Field>
                  <Field size="S" label="Contact no." hint="Optional.">
                    <Input name="contactNo" className="w-full" />
                  </Field>
                  <Field size="L" label="Address" hint="Optional.">
                    <Input name="address" className="w-full" />
                  </Field>
                </FormSection>
                <FormSection title="Payment terms">
                  <Field size="M" label="Payment terms">
                    <Select name="termsMode" defaultValue="cod" className="w-full">
                      <option value="cod">Cash on delivery (no credit)</option>
                      <option value="credit">On credit (AP)</option>
                    </Select>
                  </Field>
                  <Field size="S" label="Days to pay" hint="Only for On credit. 0 to 365." rule={SUPPLIER_ADD_RULES.creditTermsDays}>
                    <Input {...nativeAttrs(SUPPLIER_ADD_RULES.creditTermsDays)} className="w-full" />
                  </Field>
                </FormSection>
              </FormGrid>
              <DialogActions>
                <SubmitButton variant="primary">Save</SubmitButton>
              </DialogActions>
            </CheckedForm>
          </FormModal>
          </ActionGate>
        </div>
      } />

      <FlashBanner flash={sp} />

      <form className="flex flex-wrap items-end gap-4">
        <label className="flex min-w-0 flex-col gap-1 erp-field-long">
          <span className={LABEL}>Search</span>
          <Input name="q" defaultValue={q} placeholder="Name, contact no. or TIN" className="w-full" />
        </label>
        <span className="pb-2">
          <SwitchField name="show" value="all" defaultOn={includeInactive} label={`Include inactive (${inactiveCount})`} />
        </span>
        <Button type="submit" variant="primary">
          Search
        </Button>
      </form>

      <p className="text-xs text-neutral-500">
        {suppliersPage.total} {suppliersPage.total === 1 ? 'supplier' : 'suppliers'}
      </p>

      {rows.length === 0 ? (
        <EmptyState size="sm" illustration={q ? 'magnifier' : 'truck'} title={q ? `Nothing matches “${q}”.` : 'No suppliers yet.'} />
      ) : (
        <div className="relative overflow-x-auto">
          <table aria-label="Suppliers" className="w-full min-w-[58rem] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-neutral-500">
                <th className="py-2 pr-2 font-medium">Supplier</th>
                <th className="py-2 pr-2 font-medium">TIN</th>
                <th className="py-2 pr-2 font-medium">VAT</th>
                <th className="py-2 pr-2 font-medium">Official receipt</th>
                <th className="py-2 pr-2 font-medium">Terms</th>
                <th className="py-2 pr-2 font-medium">Bank</th>
                <th className="py-2 pr-2 text-right font-medium">Payable</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <LinkRow key={s.id} className="border-t border-neutral-200 dark:border-neutral-800">
                  <td className="py-2 pr-2">
                    <RowLink href={`/ap/suppliers/${s.id}`} className="font-medium">
                      {s.name}
                    </RowLink>
                    <div className="text-xs text-neutral-500">
                      {s.classification && (
                        <span className="mr-2">{CLASSIFICATION_LABEL[s.classification]}</span>
                      )}
                      {s.representativeName && <span className="mr-2">{s.representativeName}</span>}
                      {s.status !== 'active' && (
                        <Badge status={s.status} />
                      )}
                    </div>
                  </td>
                  <td className="py-2 pr-2 font-mono text-xs">{s.tin ?? '—'}</td>
                  <td className="py-2 pr-2 text-xs">
                    {s.vatStatus ? (VAT_STATUS_LABEL[s.vatStatus] ?? s.vatStatus) : '—'}
                  </td>
                  <td className="py-2 pr-2 text-xs">
                    {/* ⭐ The one ported field that does work: it defaults the document type. */}
                    {s.issuesOfficialReceipt ? 'Official receipt' : 'No OR'}
                  </td>
                  <td className="py-2 pr-2 text-xs">
                    {/* T-362 / DEF-495 — === null, never truthiness: 0 days is credit (R1). */}
                    {s.creditTermsDays === null ? 'Cash on delivery' : `${s.creditTermsDays} days`}
                  </td>
                  <td className="py-2 pr-2 font-mono text-xs">
                    {/* ⚠️ Masked on a list, whole on the detail page. */}
                    {s.bankAccountNumber
                      ? `${s.bankName ?? ''} ${maskAccountNumber(s.bankAccountNumber)}`.trim()
                      : '—'}
                  </td>
                  <td className="py-2 pr-2 text-right font-mono tabular-nums">
                    {peso(s.controlBalance)}
                  </td>
                </LinkRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ListPager
        label="Suppliers"
        page={suppliersPage.page}
        pageSize={suppliersPage.pageSize}
        total={suppliersPage.total}
        hrefFor={(p) => listHref('/ap/suppliers', { q, show: includeInactive ? 'all' : undefined }, p)}
      />
    </Page>
  );
}

const LABEL = 'text-xs font-medium text-neutral-600 dark:text-neutral-400';
