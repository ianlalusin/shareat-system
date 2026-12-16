import { VOUCHER_ISSUE_RULES } from '@shareat/domain/field-rules';
import { nativeAttrs } from '@shareat/domain/field-rules';
import { CheckedForm } from '@/components/forms';
import { SubmitButton } from '@/components/feedback/SubmitButton';
import { Checkbox, DialogActions, Field, FormGrid, FormModal, Input, Select } from '@/components/ui';
import { issueVouchersAction } from './actions';

/**
 * The Issue window (T-729 S3). Busiest first: why, then the name, the free item, how many, the last day, and the stores. The free item is typed and picked from the list of
 * single menu items (packages and refills are not offered). "All stores" is the default.
 */
export function IssueForm({ items, stores, today }: { items: { id: string; name: string }[]; stores: { id: string; name: string }[]; today: string }) {
  return (
    <FormModal trigger="+ Issue vouchers" title="Issue vouchers" size="md">
      <CheckedForm rules={VOUCHER_ISSUE_RULES} action={issueVouchersAction} className="space-y-4 text-sm">
        <FormGrid>
          <Field label="Why" width="name">
            <Select name="reason" defaultValue="promo">
              <option value="promo">Promo</option>
              <option value="complaint">Complaint</option>
            </Select>
          </Field>
          <Field label="Name or note (up to 120 letters)" width="name" rule={VOUCHER_ISSUE_RULES.name}>
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.name)} autoComplete="off" placeholder="Anniversary promo" />
          </Field>
          <Field label="Free item" width="name" rule={VOUCHER_ISSUE_RULES.itemName} hint="One single menu item. Packages and refills are not on this list.">
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.itemName)} list="voucher-items" autoComplete="off" placeholder="Start typing" />
            <datalist id="voucher-items">
              {items.map((i) => (
                <option key={i.id} value={i.name} />
              ))}
            </datalist>
          </Field>
          <Field label="How many codes" width="short" rule={VOUCHER_ISSUE_RULES.count} hint="1 to 500.">
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.count)} defaultValue="1" />
          </Field>
          <Field label="Last day to use" width="short" rule={VOUCHER_ISSUE_RULES.expiresOn}>
            <Input {...nativeAttrs(VOUCHER_ISSUE_RULES.expiresOn)} type="date" min={today} />
          </Field>
          <Field label="Stores" width="name">
            <Select name="stores" defaultValue="all">
              <option value="all">All stores</option>
              <option value="pick">Only the stores I tick below</option>
            </Select>
          </Field>
        </FormGrid>
        <fieldset className="space-y-2">
          <legend className="text-xs text-muted">Tick stores (only used when you chose “Only the stores I tick”).</legend>
          <div className="flex flex-wrap gap-4">
            {stores.map((s) => (
              <Checkbox key={s.id} name="storeId" value={s.id} label={s.name} />
            ))}
          </div>
        </fieldset>
        <DialogActions>
          <SubmitButton variant="primary" icon={null}>
            Save
          </SubmitButton>
        </DialogActions>
      </CheckedForm>
    </FormModal>
  );
}
