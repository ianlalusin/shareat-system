import { notFound } from 'next/navigation';
import { requirePageAccess } from '@/lib/page-access';
import { Page } from '@/components/shell/Page';
import { DialogActions, Button, Field, FieldGroup, FormGrid, FormModal, FormSection, Input, Select } from '@/components/ui';

export const metadata = { title: 'Form grid fixture - Shareat System' };
export const dynamic = 'force-dynamic';

/** A live rule line stand-in is not needed: this fixture only measures where the boxes sit. */
function Sample({ actions }: { readonly actions?: boolean }) {
  return (
    <div data-sample="">
      <FormGrid>
        <FormSection title="Invoice document">
          <Field size="M" label="Supplier">
            <Select name="supplier" defaultValue="">
              <option value="" disabled>Choose…</option>
              <option value="a">Metro Wholesale Foods Trading Inc.</option>
            </Select>
          </Field>
          <FieldGroup>
            <Field size="S" label="Store"><Select name="store" defaultValue=""><option value="" disabled>Choose…</option><option value="l">Lipa</option></Select></Field>
            <Field size="S" label="Invoice no."><Input name="invoiceNo" /></Field>
          </FieldGroup>
          <FieldGroup>
            {/* The long label wraps to two lines: every control in this row must still sit on one line. */}
            <Field size="S" label="Invoice date as printed on the supplier's own copy"><Input name="invoiceDate" placeholder="yyyy-mm-dd" /></Field>
            <Field size="S" label="Due date"><Input name="dueDate" placeholder="yyyy-mm-dd" /></Field>
          </FieldGroup>
        </FormSection>
        <FormSection title="Amounts">
          <Field size="S" label="Total amount"><Input name="total" placeholder="0.00" /></Field>
          <FieldGroup>
            <Field size="S" label="Delivery fee"><Input name="delivery" placeholder="0.00" /></Field>
            <Field size="S" label="Other fees"><Input name="other" placeholder="0.00" /></Field>
          </FieldGroup>
        </FormSection>
        <FormSection title="Lines">
          <FieldGroup>
            <Field size="S" tiny label="Qty"><Input name="qty" /></Field>
            <Field size="S" tiny label="Unit"><Select name="unit" defaultValue="kg"><option value="kg">kg</option><option value="g">g</option></Select></Field>
            <Field size="S" tiny label="Pcs"><Input name="pcs" /></Field>
          </FieldGroup>
          <Field size="L" label="Notes"><Input name="notes" /></Field>
        </FormSection>
      </FormGrid>
      {actions ? <DialogActions><Button type="submit" variant="primary">Save</Button></DialogActions> : null}
    </div>
  );
}

/** T-691 S1: the fixture the real-browser layout tests open (apps/erp/browser-tests/t691-form-layout.mjs). Development only. */
export default async function DevFormGridPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  const { refusal } = await requirePageAccess('/dev/form-grid');
  if (refusal) return refusal;
  return (
    <Page density="table" className="space-y-8">
      <section data-fixture="page"><h2 className="font-medium">Page form</h2><Sample /></section>
      <section data-fixture="body-md" style={{ width: '42rem', maxWidth: '100%' }}><h2 className="font-medium">42rem body (md dialog)</h2><Sample /></section>
      <section data-fixture="body-sm" style={{ width: '26rem', maxWidth: '100%' }}><h2 className="font-medium">26rem body (sm dialog)</h2><Sample /></section>
      {/* In its own wrapper: the page's space-y-8 would otherwise put a top margin on the <dialog> element itself. */}
      <div><FormModal trigger="Open dialog" triggerLabel="Open dialog (the fixture dialog)" title="Fixture dialog" size="lg"><Sample actions /></FormModal></div>
    </Page>
  );
}
