/**
 * The shared date-range / org / store / year-close filter form for the report screens.
 * docs/tasks/110-reporting-views-and-screens.md Contract §5 ("Filterable by org, store,
 * and date range" / "whether the year-close entry is included").
 *
 * T-448 layout: one wrapping row of content-sized fields (FormGrid layout="fields"), each a
 * labelled <Field>, with Apply on the controls' baseline.
 *
 * A plain server-rendered GET `<form>` — submitting it is a normal navigation to
 * `basePath?org=...&store=...&from=...&to=...&yearClose=...`, re-rendering the Server
 * Component page with the new searchParams. No client JavaScript, no "use client",
 * nothing to hydrate — this is presentation, matching this file's Scope note.
 */
import { FilterRow } from '@/components/FilterRow';
import { HelpTip, Input, Select } from '@/components/ui';

export interface FilterOption {
  id: string;
  label: string;
}

export function ReportFilters({
  basePath,
  orgs,
  currentOrgId,
  fromDate,
  toDate,
  includeYearClose,
  yearCloseHelp,
}: {
  basePath: string;
  orgs: FilterOption[];
  currentOrgId: string;
  fromDate: string;
  toDate: string;
  includeYearClose: boolean;
  yearCloseHelp: string;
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
        <span className="text-xs font-medium text-muted">From</span>
        <Input type="date" name="from" defaultValue={fromDate} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium text-muted">To</span>
        <Input type="date" name="to" defaultValue={toDate} />
      </label>
      {/*
        A <select> with explicit include/exclude values, not a checkbox — an unchecked
        checkbox submits NO field at all, which is indistinguishable from "the form
        wasn't submitted" and would make the current state impossible to represent
        faithfully in the URL. An explicit value has no such ambiguity.
      */}
      <label className="flex flex-col gap-1 text-sm">
        <span className="flex items-center text-xs font-medium text-muted">
          Year-close entry
          <HelpTip label="Year-close entry">{yearCloseHelp}</HelpTip>
        </span>
        <Select name="yearClose" defaultValue={includeYearClose ? 'include' : 'exclude'}>
          <option value="include">Included</option>
          <option value="exclude">Excluded</option>
        </Select>
      </label>
    </FilterRow>
  );
}
