import { FilterRow } from '@/components/FilterRow';
import { Input, Select } from '@/components/ui';

export interface FilterOption {
  id: string;
  label: string;
}

/**
 * The AP/AR aging screens' shared filter form — docs/tasks/209-reporting-read-model-and-statements.md
 * (T-209b). Same "as of one date, not a range" shape as `BalanceSheetFilters`, minus its
 * year-close toggle: AR/AP control accounts (1210/2110) are never touched by a year-close entry,
 * so the toggle would be a control with no effect.
 */
export function AgingFilters({
  basePath,
  orgs,
  currentOrgId,
  asOfDate,
}: {
  basePath: string;
  orgs: FilterOption[];
  currentOrgId: string;
  asOfDate: string;
}) {
  return (
    <FilterRow action={basePath} submitLabel="Apply">
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted">Organization</span>
        <Select
          name="org"
          defaultValue={currentOrgId}
        >
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted">As of</span>
        <Input
          type="date"
          name="asOf"
          defaultValue={asOfDate}
        />
      </label>
    </FilterRow>
  );
}
