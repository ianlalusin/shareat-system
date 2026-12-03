import { redirectWithFlash } from '@/lib/flash';
import { requirePageAccess } from '@/lib/page-access';
import { isUuid } from '../menu/lib';

export const dynamic = 'force-dynamic';

/**
 * `/kitchen` - T-672 S5: kitchen stations and routing are the Kitchen stations tab of the one Menu page. Old bookmarks, the POS preflight and the soak checks
 * land there, on the same store.
 */
export default async function KitchenPage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const { refusal } = await requirePageAccess('/kitchen');
  if (refusal) return refusal;
  const { store } = await searchParams;
  return await redirectWithFlash('/menu', { tab: 'kitchen', ...(store && isUuid(store) ? { store } : {}) });
}
