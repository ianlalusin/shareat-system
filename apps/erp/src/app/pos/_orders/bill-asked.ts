/**
 * T-738 S3 - the words the POS uses for a table whose diner asked for the bill. Pure; the tests pin them.
 * "Settling" is the tag on the table list, "Bill requested HH:MM" the banner on that table's payment screen, "Check table" the floor's queue card.
 */
import { formatBusinessDateTime } from '@shareat/core/datetime';

export const SETTLING_TAG = 'Settling';
export const CHECK_TABLE_LABEL = 'Check table';

/** "14:05" in store time, or '' for a missing or unreadable time. */
export function billAskedClock(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? formatBusinessDateTime(d, { hour: '2-digit', minute: '2-digit', hour12: false }).replace(/^24:/, '00:') : '';
}

/** The payment banner's words, or null when this table's diner has not asked. */
export function billAskedBanner(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = billAskedClock(iso);
  return at ? `Bill requested ${at}` : 'Bill requested';
}
