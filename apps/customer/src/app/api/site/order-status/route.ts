import { makeSitePreflight } from '@/server/site/cors';
import { handleSiteOrderStatus } from '@/server/site/order-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleSiteOrderStatus(req);
}

export const OPTIONS = makeSitePreflight('POST, OPTIONS');
