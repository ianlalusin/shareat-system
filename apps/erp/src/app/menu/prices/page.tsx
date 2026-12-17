// T-701 S1: the Menu prices screen is now the Menu tab of the one Prices page. This route only forwards, keeping the store and the search
// so an old bookmark or link lands on the same store and list. (A banner now rides a one-shot cookie, not the address, so there is none to carry.)
import { redirectWithFlash } from '@/lib/flash';
import { requirePageAccess } from '@/lib/page-access';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function MenuPricesRedirect({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { refusal } = await requirePageAccess('/menu/prices');
  if (refusal) return refusal;
  const sp = await searchParams;
  const one = (k: string): string | undefined => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const store = one('store');
  const q = one('q');
  return await redirectWithFlash('/prices', {
    tab: 'menu',
    ...(store && UUID.test(store) ? { store } : {}),
    ...(q && q.trim() ? { q: q.trim().slice(0, 100) } : {}),
  });
}
