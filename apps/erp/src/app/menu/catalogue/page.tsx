import { redirectWithFlash } from '@/lib/flash';
import { requirePageAccess } from '@/lib/page-access';
import { catalogueRedirect, type CatalogueQuery } from './redirect';

export const dynamic = 'force-dynamic';

/**
 * `/menu/catalogue` - T-680 (Ian, 5 Dec 2026: "/menu is live so catalogue is just a duplicate"). The catalogue's work moved onto /menu: the Categories tab holds the
 * categories and every item, "+ Category" and "+ Item" are in the header. Old bookmarks and links land there; the old Type filter picks the matching tab.
 */
export default async function CataloguePage({ searchParams }: { searchParams: Promise<CatalogueQuery> }) {
  const { refusal } = await requirePageAccess('/menu/catalogue');
  if (refusal) return refusal;
  return await redirectWithFlash('/menu', catalogueRedirect(await searchParams));
}
