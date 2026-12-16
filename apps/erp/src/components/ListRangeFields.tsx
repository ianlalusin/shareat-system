/**
 * T-737 S4: the From / To / lookup fields of a dated server-paged list, for use inside <FilterRow>. Server-renderable.
 * `lookupLabel` omitted = no lookup box (a record with no number people hold).
 */
import { Input } from '@/components/ui';

export function ListRangeFields({ from, to, q, lookupLabel, lookupPlaceholder }: { from: string | undefined; to: string | undefined; q: string; lookupLabel?: string; lookupPlaceholder?: string }) {
  return (
    <>
      <label className="flex flex-col gap-2 text-sm">
        <span className="text-muted">From</span>
        <Input type="date" name="from" defaultValue={from ?? ''} />
      </label>
      <label className="flex flex-col gap-2 text-sm">
        <span className="text-muted">To</span>
        <Input type="date" name="to" defaultValue={to ?? ''} />
      </label>
      {lookupLabel ? (
        <label className="flex flex-col gap-2 text-sm">
          <span className="text-muted">{lookupLabel}</span>
          <Input type="text" name="q" defaultValue={q} maxLength={40} placeholder={lookupPlaceholder ?? ''} autoComplete="off" />
        </label>
      ) : null}
    </>
  );
}
