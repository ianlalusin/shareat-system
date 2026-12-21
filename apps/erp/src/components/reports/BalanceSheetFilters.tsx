import { SubmitButton } from '@/components/feedback/SubmitButton';
import { DialogActions, Field, FormGrid, Input, Select } from '@/components/ui';

export interface FilterOption {
  id: string;
  label: string;
}

/**
 * The balance sheet's own filter form — docs/tasks/209-reporting-read-model-and-statements.md.
 *
 * Not `ReportFilters`: a balance sheet is a snapshot ("as of one date"), not a date RANGE —
 * `ReportFilters` requires both a From and a To. Same GET-form, no-JS pattern otherwise.
 */
export function BalanceSheetFilters({
  basePath,
  orgs,
  currentOrgId,
  asOfDate,
  includeYearClose,
}: {
  basePath: string;
  orgs: FilterOption[];
  currentOrgId: string;
  asOfDate: string;
  includeYearClose: boolean;
}) {
  return (
    <form method="GET" action={basePath} className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 text-sm">
      <FormGrid>
        <Field label="Organization" size="M">
          <Select name="org" defaultValue={currentOrgId} className="w-full">
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="As of" size="S">
          <Input type="date" name="asOf" defaultValue={asOfDate} className="w-full" />
        </Field>
        <Field label="Year-close entry" size="S" hint="Included by default, because a balance sheet shows balances as of one date.">
          <Select name="yearClose" defaultValue={includeYearClose ? 'include' : 'exclude'} className="w-full">
            <option value="include">Included</option>
            <option value="exclude">Excluded</option>
          </Select>
        </Field>
      </FormGrid>
      <DialogActions>
        <SubmitButton variant="primary">
          Apply
        </SubmitButton>
      </DialogActions>
    </form>
  );
}
