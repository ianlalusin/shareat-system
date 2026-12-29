import { makeSitePreflight } from '@/server/site/cors';
import { handleSiteMenuPhoto } from '@/server/site/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleSiteMenuPhoto(req);
}

export const OPTIONS = makeSitePreflight('GET, OPTIONS');
