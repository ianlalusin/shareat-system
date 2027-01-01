/**
 * T-802: the Sales days status card - one line per store (days to verify, the oldest of them, dates with no POS sales), then the
 * general import line. Pure, so it is tested without a page.
 */
import type { StatusCardData, StatusLine } from '@/components/ui/StatusCard';
import { shortDay } from '../../lib/short-day';

export interface StoreStatus {
  readonly id: string;
  readonly name: string;
  /** Imported days still open or submitted. */
  readonly toVerify: number;
  readonly oldest?: { readonly id: string; readonly date: string };
  /** Business dates the last run found no POS sales for and that still have no sales day. */
  readonly noSales: readonly string[];
  /** Anything else the last run said about this store. */
  readonly notes: readonly string[];
}

export interface SalesDayStatusInput {
  readonly stores: readonly StoreStatus[];
  /** True when one store is picked in the top bar. */
  readonly onePicked: boolean;
  readonly importLine: string | null;
  readonly importShort: string | null;
  /** The page's carried query (the picked store). */
  readonly carry: string;
}

const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
const storeCount = (n: number) => `${n} ${n === 1 ? 'store' : 'stores'}`;

function noSalesText(dates: readonly string[]): string {
  return dates.length > 3
    ? `no POS sales on ${days(dates.length)}, ${shortDay(dates[0]!)} to ${shortDay(dates[dates.length - 1]!)}`
    : `no POS sales on ${dates.map(shortDay).join(', ')}`;
}

function storeLine(s: StoreStatus, carry: string): StatusLine | null {
  const rest = [...(s.noSales.length > 0 ? [noSalesText(s.noSales)] : []), ...s.notes];
  const dayHref = s.oldest ? `/sales-days/${s.oldest.id}?${carry}` : undefined;
  if (s.toVerify > 0) {
    return {
      name: s.name,
      text: `${days(s.toVerify)} to verify`,
      href: `/sales-days?status=unverified&store=${s.id}`,
      ...(s.oldest && dayHref ? { more: { text: `oldest ${shortDay(s.oldest.date)}`, href: dayHref } } : {}),
      ...(rest.length > 0 ? { tail: rest.join(', ') } : {}),
    };
  }
  // A typed or POS-receipt day is not in that count; it must still be named.
  if (s.oldest) return { name: s.name, text: `${shortDay(s.oldest.date)} is not verified`, href: dayHref, ...(rest.length > 0 ? { tail: rest.join(', ') } : {}) };
  return rest.length > 0 ? { name: s.name, text: rest.join(', ') } : null;
}

export function salesDayStatus({ stores, onePicked, importLine, importShort, carry }: SalesDayStatusInput): StatusCardData {
  const lines = stores.flatMap((s) => storeLine(s, carry) ?? []);
  const general: StatusLine[] = importLine ? [{ text: importLine }] : [];
  const counted = stores.filter((s) => s.toVerify > 0);
  const total = counted.reduce((n, s) => n + s.toVerify, 0);
  const uncounted = stores.filter((s) => s.oldest).length;
  const short = total > 0 ? `${total} to verify` : uncounted > 0 ? 'To verify' : (importShort ?? 'Status');

  const only = onePicked ? lines[0] : undefined;
  const summary = only
    ? [`${only.name}: ${only.text}`, ...(only.more ? [only.more.text] : []), ...(only.tail ? [only.tail] : [])].join(', ')
    : total > 0
      ? `${days(total)} to verify at ${storeCount(counted.length)}`
      : uncounted > 0
        ? `Days to verify at ${storeCount(uncounted)}`
        : (importLine ?? `Notes for ${storeCount(lines.length)}`);
  return { summary, short, lines: [...lines, ...general] };
}
