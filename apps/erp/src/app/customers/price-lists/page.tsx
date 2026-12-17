// T-701 S3: the price lists screen is now the Price setups tab of the one Prices page. This route only forwards.
import { redirectWithFlash } from '@/lib/flash';
import { requireSession } from '../../../lib/session';

export const dynamic = 'force-dynamic';

export default async function PriceListsRedirect() {
  await requireSession('/customers/price-lists');
  return await redirectWithFlash('/prices', { tab: 'setups' });
}
