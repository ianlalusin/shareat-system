import { makeSitePreflight } from '@/server/site/cors';
import { handleSiteStores } from '@/server/site/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleSiteStores(req);
}

export const OPTIONS = makeSitePreflight('GET, OPTIONS');
