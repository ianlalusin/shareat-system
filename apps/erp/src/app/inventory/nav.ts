/**
 * T-674 B2 audit: a list screen's action sends the person back to the store AND the tab they were on.
 * The page puts `store` / `tab` (and `date`) in hidden fields; this reads them and keeps only a value the
 * page itself could have produced (a closed tab set, a uuid, an ISO day). Anything else is dropped, so a
 * forged field cannot steer the redirect (the flash helper checks the shape again).
 */
import type { Nav } from '../../lib/flash';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function inventoryNav(
  fd: FormData,
  tabs: readonly string[],
  opts: { readonly date?: boolean; readonly store?: string } = {},
): Nav {
  const get = (k: string): string => {
    const v = fd.get(k);
    return typeof v === 'string' ? v.trim() : '';
  };
  const nav: Nav = {};
  const store = opts.store ?? (get('storeId') || get('store'));
  if (UUID.test(store)) nav.store = store;
  const tab = get('tab');
  if (tabs.includes(tab) && tab !== 'all') nav.tab = tab;
  if (opts.date) {
    const date = get('checkDate');
    if (ISO_DATE.test(date)) nav.date = date;
  }
  return nav;
}
