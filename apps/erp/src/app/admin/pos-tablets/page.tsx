import { permanentRedirect } from 'next/navigation';
import { requirePageAccess } from '../../../lib/page-access';

export const dynamic = 'force-dynamic';

/**
 * T-655 (Ian, 29 Nov 2026: "merge the two tablets page"): `/admin/pos-tablets` moved. Pair, approval logins and cash registers are on `/settings/pos-tablet`; Tables, Discounts and
 * Charges are on each store's own page. Old links and bookmarks keep working: a permanent redirect that holds no section. It keeps its old capability key
 * (provision_clock_terminal) so nobody learns anything about the page by being redirected; the destination gates again, and every action authorizes at the store.
 */
export default async function PosTabletsMoved() {
  const { refusal } = await requirePageAccess('/admin/pos-tablets');
  if (refusal) return refusal;
  return permanentRedirect('/settings/tablets'); // T-667 S5: was /settings/pos-tablet, itself now a redirect
}
