import { requirePageAccess, StoreNotAvailable } from '@/lib/page-access';
import { heldStoresFor } from '@/lib/held-stores';
import { withOrgPrincipal } from '../../../expenses/lib';
import { Page, PageHeader } from '@/components/shell/Page';
import { withFlash } from '@/lib/flash';
import { Field, FlashBanner, FormGrid, FormSection, Input } from '@/components/ui';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { SUPPLIER_ADD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { createSupplierAction } from '../../actions';

export const metadata = { title: 'Add a supplier — Shareat System' };
export const dynamic = 'force-dynamic';

/**
 * Ian, 22 Dec 2026: a cashier may ADD a supplier and nothing more. This is the only supplier screen they open: name, contact and address.
 * TIN, bank details and payment terms are a manager's (the domain refuses them too), and the supplier list and pages stay with `approve_supplier` etc.
 * The new supplier is active at once; a manager reviews it on /daily-review/vendors.
 */
export default async function AddSupplierPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await withFlash(searchParams);
  const { actor, refusal } = await requirePageAccess('/ap/suppliers/new');
  if (refusal) return refusal;
  const stores = await withOrgPrincipal(actor.orgId, (tx) => heldStoresFor(tx, actor, ['create_supplier', 'approve_supplier']));
  if (stores.length === 0) return <StoreNotAvailable />;
  return (
    <Page density="narrow">
      <PageHeader title="Add a supplier" description="The supplier is active right away and a manager looks it over. Bank details and payment terms are added by a manager." />
      <FlashBanner flash={sp} />
      <CheckedForm rules={SUPPLIER_ADD_RULES} action={createSupplierAction} className="space-y-4">
        <input type="hidden" name="from" value="new" />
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
        </FormGrid>
        <SubmitButton variant="primary">Save</SubmitButton>
      </CheckedForm>
    </Page>
  );
}
