import { makeSitePreflight } from '@/server/site/cors';
import { handleSiteOrder } from '@/server/site/order-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleSiteOrder(req);
}

export const OPTIONS = makeSitePreflight('POST, OPTIONS');
