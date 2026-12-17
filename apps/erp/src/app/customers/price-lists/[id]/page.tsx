// T-701 S3: one price list is now one setup on the Price setups tab (?tab=setups&setup=<id>). This route only forwards.
import { redirectWithFlash } from '@/lib/flash';
import { requireSession } from '../../../../lib/session';

export const dynamic = 'force-dynamic';

export default async function PriceListRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireSession(`/customers/price-lists/${id}`);
  return await redirectWithFlash('/prices', { tab: 'setups', setup: id });
}
