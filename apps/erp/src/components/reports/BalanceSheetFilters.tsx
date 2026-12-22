import { FilterRow } from '@/components/FilterRow';
import { HelpTip, Input, Select } from '@/components/ui';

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
    <FilterRow action={basePath} submitLabel="Apply">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted">Organization</span>
        <Select name="org" defaultValue={currentOrgId}>
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted">As of</span>
        <Input type="date" name="asOf" defaultValue={asOfDate} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="flex items-center text-xs font-medium text-muted">
          Year-close entry
          <HelpTip label="Year-close entry">Included by default, because a balance sheet shows balances as of one date.</HelpTip>
        </span>
        <Select name="yearClose" defaultValue={includeYearClose ? 'include' : 'exclude'}>
          <option value="include">Included</option>
          <option value="exclude">Excluded</option>
        </Select>
      </label>
    </FilterRow>
  );
}
