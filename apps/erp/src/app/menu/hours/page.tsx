import { redirectWithFlash } from '@/lib/flash';
import { requirePageAccess } from '@/lib/page-access';
import { isUuid } from '../lib';

export const dynamic = 'force-dynamic';

/**
 * `/menu/hours` - T-672 S5: menu hours are the Hours tab of the one Menu page. Old bookmarks and links land there, on the same store. Nothing is deleted
 * that something still links to (the soak checks, the store page and the settings hub all open this address).
 */
export default async function MenuHoursPage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const { refusal } = await requirePageAccess('/menu/hours');
  if (refusal) return refusal;
  const { store } = await searchParams;
  return await redirectWithFlash('/menu', { tab: 'hours', ...(store && isUuid(store) ? { store } : {}) });
}
