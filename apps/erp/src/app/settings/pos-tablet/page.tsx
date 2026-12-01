import { permanentRedirect } from 'next/navigation';
import { requirePageAccess } from '../../../lib/page-access';

export const dynamic = 'force-dynamic';

/**
 * T-667 S5: `/settings/pos-tablet` moved to `/settings/tablets` (the one Tablets page). Kept only so old links and bookmarks keep working; it renders nothing.
 * It keeps its gate, so a person without `pair_pos_tablet` still gets the refusal rather than a redirect that hints the page exists.
 */
export default async function PosTabletMoved() {
  const { refusal } = await requirePageAccess('/settings/pos-tablet');
  if (refusal) return refusal;
  return permanentRedirect('/settings/tablets');
}
